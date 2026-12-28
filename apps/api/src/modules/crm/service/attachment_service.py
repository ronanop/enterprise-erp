"""CRM attachment metadata service.

Accepts either a ``file_path`` (already-stored reference) or inline
``content_base64``. When S3 object storage is enabled, bytes are written to
the configured bucket and ``file_path`` stores an ``s3://`` URI; otherwise
files land under ``CRM_UPLOAD_ROOT``.
"""

from __future__ import annotations

import base64
import uuid
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from sqlalchemy.orm import Session

from core import object_storage
from core.config import settings
from core.exceptions import NotFoundException, ValidationException
from modules.crm.repository.attachment_repository import AttachmentRepository
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.foundation.domain.value_objects import TenantContext
from shared.upload_safety import (
    DEFAULT_MAX_ATTACHMENTS_PER_ENTITY,
    DEFAULT_MAX_UPLOAD_BYTES,
    OUTLOOK_MAIL_EXPORT_EXTENSIONS,
    OUTLOOK_MAIL_EXPORT_HINT,
    UnsafeUploadError,
    file_extension,
    sanitize_filename,
    validate_upload,
)

# Vendor quotation (attach OEM/vendor quote) must be an Outlook mail export.
# All other CRM attachment categories use the general business-document allow-list.
_OUTLOOK_ONLY_CATEGORIES = frozenset({"oem_quote", "vendor_quote"})

# Opportunity attachment category -> boolean flag kept on the opportunity row.
_OPPORTUNITY_ATTACHMENT_FLAGS = {
    "boq": "boq_attached",
    "sow": "sow_attached",
    "oem_quote": "oem_quote_attached",
    "customer_po": "customer_po_attached",
}


def _upload_root() -> Path:
    return settings.resolved_crm_upload_root


def iter_attachment_upload_items(payload: dict) -> list[dict]:
    """Normalize single-file fields and/or ``files[]`` into upload dicts."""
    items: list[dict] = []
    raw_files = payload.get("files")
    if isinstance(raw_files, list):
        for raw in raw_files:
            if hasattr(raw, "model_dump"):
                row = raw.model_dump()
            elif isinstance(raw, dict):
                row = raw
            else:
                continue
            name = str(row.get("file_name") or "").strip()
            if not name:
                continue
            if not (row.get("content_base64") or row.get("file_path")):
                continue
            items.append(
                {
                    "file_name": name,
                    "content_base64": row.get("content_base64"),
                    "content_type": row.get("content_type"),
                    "file_path": row.get("file_path"),
                }
            )
    if items:
        return items
    name = str(payload.get("file_name") or "").strip()
    if name and (payload.get("content_base64") or payload.get("file_path")):
        return [
            {
                "file_name": name,
                "content_base64": payload.get("content_base64"),
                "content_type": payload.get("content_type"),
                "file_path": payload.get("file_path"),
            }
        ]
    return []


@dataclass(frozen=True)
class AttachmentDownload:
    file_name: str
    content_type: str | None
    path: Path | None = None
    content: bytes | None = None


class AttachmentService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = AttachmentRepository(db)
        self._scope = CrmScopeValidator(db)
        self._visibility = CrmRecordVisibility(db)

    def list_for_entity(self, ctx: TenantContext, entity_type: str, entity_id: UUID):
        if (entity_type or "").strip().lower() == "company":
            # Company-account documents (e.g. NDAs) follow company account visibility.
            self._parent_scope_after_access(ctx, "company", entity_id)
        return self._repo.list_for_entity(ctx, entity_type, entity_id)

    def list_by_category(
        self,
        ctx: TenantContext,
        *,
        category: str | None = None,
        company_id: UUID | None = None,
    ):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        rows = self._repo.list_by_category(ctx, cid, category=category)
        return self._visibility.filter_created_rows(ctx, rows)

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Attachment not found")
        return row

    def resolve_file_path(self, ctx: TenantContext, row_id: UUID) -> tuple[Path, str, str | None]:
        """Legacy local-path resolver. Prefer ``resolve_download`` for S3."""
        download = self.resolve_download(ctx, row_id)
        if download.path is None:
            raise NotFoundException("Attachment file is stored in object storage")
        return download.path, download.file_name, download.content_type

    def resolve_download(self, ctx: TenantContext, row_id: UUID) -> AttachmentDownload:
        return self.download_from_row(self.get(ctx, row_id))

    def download_from_row(self, row) -> AttachmentDownload:
        stored = (row.file_path or "").strip()
        if object_storage.is_object_uri(stored):
            try:
                content = object_storage.get_bytes(stored)
            except Exception as exc:
                raise NotFoundException("Attachment file is missing in object storage") from exc
            return AttachmentDownload(
                file_name=row.file_name,
                content_type=row.content_type,
                content=content,
            )

        path = Path(stored)
        if not path.is_file():
            candidate = _upload_root() / path.name
            if candidate.is_file():
                path = candidate
            else:
                raise NotFoundException("Attachment file is missing on disk")
        return AttachmentDownload(
            file_name=row.file_name,
            content_type=row.content_type,
            path=path,
        )

    def remove_entity_attachments_by_category(
        self,
        ctx: TenantContext,
        entity_type: str,
        entity_id: UUID,
        category: str,
    ) -> int:
        removed = 0
        for row in self.list_for_entity(ctx, entity_type, entity_id):
            if row.category != category:
                continue
            self.delete(ctx, row.id)
            removed += 1
        return removed

    def _resolve_write_scope(
        self,
        ctx: TenantContext,
        *,
        entity_type: str,
        entity_id: UUID,
        company_id: UUID | None,
        branch_id: UUID,
    ) -> tuple[UUID, UUID]:
        """Company/branch for attachment writes.

        CRM sales users often reach a lead/opp/quote via record visibility (creator,
        account owner, grant) without the parent org company in ``scoped_company_ids``.
        Quote/lead create already trusts that visibility path; attachment create must
        not re-fail with ``Company scope mismatch`` after the parent is accessible.
        """
        et = (entity_type or "").strip().lower()
        if et in {"lead", "opportunity", "quote", "ovf", "company"}:
            company_id_from_parent, branch_id_from_parent = self._parent_scope_after_access(
                ctx, et, entity_id
            )
            if company_id_from_parent is not None and branch_id_from_parent is not None:
                return company_id_from_parent, branch_id_from_parent
        return self._scope.resolve_company_id(ctx, company_id), branch_id

    def _load_parent_row(self, ctx: TenantContext, entity_type: str, entity_id: UUID):
        """Tenant-scoped load that does not re-apply org company allowlist.

        Record visibility (creator / account owner / grant) already gates access;
        org-scoped repository ``get`` would hide the same row and break attach.
        """
        from sqlalchemy import select

        if entity_type == "lead":
            from modules.crm.models.lead import CrmLead

            return self._db.scalar(
                select(CrmLead).where(
                    CrmLead.id == entity_id,
                    CrmLead.tenant_id == ctx.tenant_id,
                    CrmLead.is_deleted.is_(False),
                )
            )
        if entity_type == "opportunity":
            from modules.crm.models.opportunity import CrmOpportunity

            return self._db.scalar(
                select(CrmOpportunity).where(
                    CrmOpportunity.id == entity_id,
                    CrmOpportunity.tenant_id == ctx.tenant_id,
                    CrmOpportunity.is_deleted.is_(False),
                )
            )
        if entity_type == "quote":
            from modules.crm.models import CrmQuote

            return self._db.scalar(
                select(CrmQuote).where(
                    CrmQuote.id == entity_id,
                    CrmQuote.tenant_id == ctx.tenant_id,
                    CrmQuote.is_deleted.is_(False),
                )
            )
        if entity_type == "ovf":
            from modules.crm.models import CrmOvf

            return self._db.scalar(
                select(CrmOvf).where(
                    CrmOvf.id == entity_id,
                    CrmOvf.tenant_id == ctx.tenant_id,
                    CrmOvf.is_deleted.is_(False),
                )
            )
        if entity_type == "company":
            from modules.crm.models.company import CrmCompany

            return self._db.scalar(
                select(CrmCompany).where(
                    CrmCompany.id == entity_id,
                    CrmCompany.tenant_id == ctx.tenant_id,
                    CrmCompany.is_deleted.is_(False),
                )
            )
        return None

    def _parent_scope_after_access(
        self, ctx: TenantContext, entity_type: str, entity_id: UUID
    ) -> tuple[UUID | None, UUID | None]:
        row = self._load_parent_row(ctx, entity_type, entity_id)
        if row is None:
            raise NotFoundException(f"{entity_type.capitalize()} not found")
        if entity_type == "lead":
            self._visibility.ensure_lead_access(ctx, row)
        elif entity_type == "opportunity":
            self._visibility.ensure_opportunity_access(ctx, row)
        elif entity_type == "quote":
            self._visibility.ensure_quote_access(ctx, row)
        elif entity_type == "ovf":
            self._visibility.ensure_ovf_access(ctx, row)
        elif entity_type == "company":
            self._visibility.ensure_company_access(ctx, row)
        return row.company_id, row.branch_id

    def create(
        self,
        ctx: TenantContext,
        *,
        entity_type: str,
        entity_id: UUID,
        file_name: str,
        category: str = "other",
        source: str = "upload",
        branch_id: UUID,
        company_id: UUID | None = None,
        file_path: str | None = None,
        content_base64: str | None = None,
        content_type: str | None = None,
        replace_existing_category: bool = False,
        skip_antivirus: bool = False,
    ):
        cid, branch_id = self._resolve_write_scope(
            ctx,
            entity_type=entity_type,
            entity_id=entity_id,
            company_id=company_id,
            branch_id=branch_id,
        )
        size: int | None = None
        stored_path = file_path
        safe_name = sanitize_filename(file_name)
        media_type = content_type

        if content_base64:
            raw = base64.b64decode(content_base64)
            try:
                safe_name, media_type = validate_upload(
                    file_name=safe_name,
                    content_type=content_type,
                    raw=raw,
                    max_bytes=DEFAULT_MAX_UPLOAD_BYTES,
                    allowed_extensions=(
                        OUTLOOK_MAIL_EXPORT_EXTENSIONS
                        if category in _OUTLOOK_ONLY_CATEGORIES
                        else None
                    ),
                    skip_antivirus=skip_antivirus,
                )
            except UnsafeUploadError as exc:
                raise ValidationException(str(exc)) from exc
            existing = [
                row
                for row in self.list_for_entity(ctx, entity_type, entity_id)
                if (row.source or "upload") == "upload"
            ]
            if replace_existing_category:
                for row in list(existing):
                    if row.category == category:
                        self.delete(ctx, row.id)
                existing = [
                    row
                    for row in self.list_for_entity(ctx, entity_type, entity_id)
                    if (row.source or "upload") == "upload"
                ]
            if len(existing) >= DEFAULT_MAX_ATTACHMENTS_PER_ENTITY:
                raise ValidationException(
                    f"Attachment limit of {DEFAULT_MAX_ATTACHMENTS_PER_ENTITY} files per record exceeded"
                )
            size = len(raw)
            stored_name = f"{uuid.uuid4()}_{safe_name}"
            if object_storage.is_enabled():
                key = object_storage.module_key("crm", "attachments", stored_name)
                stored_path = object_storage.put_bytes(
                    key, raw, media_type or "application/octet-stream"
                )
            else:
                upload_root = _upload_root()
                upload_root.mkdir(parents=True, exist_ok=True)
                dest = upload_root / stored_name
                dest.write_bytes(raw)
                stored_path = str(dest)
            source = "upload"
        else:
            # Linked path uploads for vendor quotation still need Outlook export extension.
            if category in _OUTLOOK_ONLY_CATEGORIES:
                if file_extension(safe_name) not in OUTLOOK_MAIL_EXPORT_EXTENSIONS:
                    raise ValidationException(OUTLOOK_MAIL_EXPORT_HINT)
            # Link/cloud references still must not carry active filenames
            # (except Outlook HTML/MHT Save As for vendor/OEM quotations).
            safe_name = sanitize_filename(file_name)
            link_ext = file_extension(safe_name)
            if link_ext in {".html", ".htm", ".xhtml", ".svg", ".js"} and not (
                category in _OUTLOOK_ONLY_CATEGORIES
                and link_ext in OUTLOOK_MAIL_EXPORT_EXTENSIONS
            ):
                raise ValidationException("Active web file types are not allowed as attachments")

        if not stored_path:
            raise NotFoundException("Either file_path or content_base64 must be provided")

        row = self._repo.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            entity_type=entity_type,
            entity_id=entity_id,
            file_name=safe_name,
            file_path=stored_path,
            content_type=media_type,
            size=size,
            category=category,
            source=source,
            uploaded_by=ctx.user_id,
        )
        if entity_type == "opportunity":
            self._sync_opportunity_attachment_flags(ctx, entity_id, category=category, deleted=False)
        elif entity_type == "lead":
            self._sync_lead_attachment_flags(ctx, entity_id)
        self._notify_owner_document_submitted(ctx, entity_type, entity_id, category)
        return row

    def _notify_owner_document_submitted(
        self,
        ctx: TenantContext,
        entity_type: str,
        entity_id: UUID,
        category: str,
    ) -> None:
        try:
            from modules.crm.models.lead import CrmLead
            from modules.crm.models.opportunity import CrmOpportunity
            from modules.crm.service.crm_email_notification_service import (
                CrmEmailNotificationService,
                entity_record_url,
            )

            doc_type = (category or "document").replace("_", " ").title()
            owner_employee_id = None
            record_title = doc_type
            if entity_type == "opportunity":
                opp = self._db.get(CrmOpportunity, entity_id)
                if opp is None or getattr(opp, "is_deleted", False):
                    return
                owner_employee_id = opp.owner_employee_id
                record_title = opp.opportunity_name or doc_type
            elif entity_type == "lead":
                lead = self._db.get(CrmLead, entity_id)
                if lead is None or getattr(lead, "is_deleted", False):
                    return
                owner_employee_id = lead.owner_employee_id
                record_title = (
                    (lead.project_title or "").strip()
                    or f"{lead.first_name} {(lead.last_name or '').strip()}".strip()
                    or lead.lead_code
                )
            else:
                return

            CrmEmailNotificationService(self._db).notify_owner_document_submitted(
                tenant_id=ctx.tenant_id,
                owner_employee_id=owner_employee_id,
                actor_user_id=ctx.user_id,
                document_type=doc_type,
                record_title=record_title,
                record_url=entity_record_url(entity_type, entity_id),
                created_by=ctx.user_id,
                entity_type=entity_type,
                entity_id=entity_id,
            )
        except Exception:  # noqa: BLE001
            pass

    def admin_delete(self, ctx: TenantContext, row_id: UUID) -> None:
        """User-initiated soft delete; CRM module admin only."""
        from modules.crm.service.crm_module_admin import CrmModuleAdminService

        CrmModuleAdminService(self._db).ensure_admin(ctx)
        row = self.get(ctx, row_id)
        entity_type, entity_id = row.entity_type, row.entity_id
        category, file_name = row.category, row.file_name
        self.delete(ctx, row_id)
        if entity_type == "opportunity" and category in _OUTLOOK_ONLY_CATEGORIES:
            self._reopen_vendor_quote_step(ctx, entity_id, file_name)

    def _reopen_vendor_quote_step(
        self, ctx: TenantContext, opportunity_id: UUID, file_name: str
    ) -> None:
        """Send a quote-ready opportunity back to Attach Vendor Quotation once none remain."""
        from sqlalchemy import select

        from modules.crm.models import CrmQuote
        from modules.crm.repository.base import utcnow
        from modules.crm.service.blueprint_service import log_state_history

        if self.opportunity_has_vendor_quote(ctx, opportunity_id):
            return
        opp = self._load_parent_row(ctx, "opportunity", opportunity_id)
        if opp is None or opp.blueprint_state != "quote_ready" or opp.locked:
            return
        has_quote = self._db.scalar(
            select(CrmQuote.id)
            .where(
                CrmQuote.tenant_id == ctx.tenant_id,
                CrmQuote.opportunity_id == opportunity_id,
                CrmQuote.is_deleted.is_(False),
            )
            .limit(1)
        )
        if has_quote is not None:
            return
        opp.blueprint_state = "oem_pending"
        opp.oem_quote_attached = False
        opp.oem_quotation_received = False
        opp.updated_at = utcnow()
        opp.updated_by = ctx.user_id
        opp.version = int(opp.version or 1) + 1
        self._db.flush()
        log_state_history(
            self._db,
            ctx,
            company_id=opp.company_id,
            branch_id=opp.branch_id,
            entity_type="opportunity",
            entity_id=opportunity_id,
            from_state="quote_ready",
            to_state="oem_pending",
            action="delete_oem_quote",
            remark=f"Vendor quotation deleted: {file_name}",
        )

    def delete(self, ctx: TenantContext, row_id: UUID) -> None:
        row = self.get(ctx, row_id)
        entity_type = row.entity_type
        entity_id = row.entity_id
        deleted_category = row.category
        if not self._repo.delete(ctx, row_id):
            raise NotFoundException("Attachment not found")
        # Keep object bytes for recycle-bin restore (purged after 30 days / permanent delete).
        if entity_type == "opportunity":
            self._sync_opportunity_attachment_flags(
                ctx, entity_id, category=deleted_category, deleted=True
            )
        elif entity_type == "lead":
            self._sync_lead_attachment_flags(ctx, entity_id)

    def _delete_stored_bytes(self, stored: str) -> None:
        if not stored:
            return
        try:
            if object_storage.is_object_uri(stored):
                object_storage.delete_object(stored)
                return
            path = Path(stored)
            if path.is_file():
                path.unlink()
                return
            candidate = _upload_root() / path.name
            if candidate.is_file():
                candidate.unlink()
        except OSError:
            pass

    def _live_attachment_count(
        self, ctx: TenantContext, entity_type: str, entity_id: UUID, categories: set[str]
    ) -> int:
        """Tenant-wide count of live attachments (not narrowed by the caller's org scope)."""
        from sqlalchemy import func, select

        from modules.crm.models import CrmAttachment

        stmt = select(func.count(CrmAttachment.id)).where(
            CrmAttachment.tenant_id == ctx.tenant_id,
            CrmAttachment.entity_type == entity_type,
            CrmAttachment.entity_id == entity_id,
            CrmAttachment.category.in_(sorted(categories)),
            CrmAttachment.is_deleted.is_(False),
        )
        return int(self._db.scalar(stmt) or 0)

    def opportunity_has_vendor_quote(self, ctx: TenantContext, opportunity_id: UUID) -> bool:
        """True when an OEM / vendor quotation file exists on the opportunity."""
        return self._live_attachment_count(
            ctx, "opportunity", opportunity_id, {"oem_quote", "vendor_quote"}
        ) > 0

    def _sync_opportunity_attachment_flags(
        self,
        ctx: TenantContext,
        opportunity_id: UUID,
        *,
        category: str,
        deleted: bool,
    ) -> None:
        """Keep the opportunity ``*_attached`` flag of the changed category in step.

        Only the flag for ``category`` is touched, and the evidence is read tenant-wide:
        a user whose org scope does not list the opportunity's company must not be able to
        reset flags (BOQ / SOW / OEM quote / PO) of attachments they cannot see.
        """
        from modules.crm.repository.base import utcnow

        flag = _OPPORTUNITY_ATTACHMENT_FLAGS.get(category)
        if flag is None:
            return
        opp = self._load_parent_row(ctx, "opportunity", opportunity_id)
        if opp is None:
            return
        if deleted:
            if self._live_attachment_count(ctx, "opportunity", opportunity_id, {category}) > 0:
                return
            target = False
        else:
            target = True
        if bool(getattr(opp, flag)) == target:
            return
        setattr(opp, flag, target)
        opp.updated_at = utcnow()
        opp.updated_by = ctx.user_id
        if hasattr(opp, "version"):
            opp.version = int(opp.version or 1) + 1
        self._db.flush()

    def _sync_lead_attachment_flags(self, ctx: TenantContext, lead_id: UUID) -> None:
        from modules.crm.repository.lead_repository import LeadRepository

        rows = self._repo.list_for_entity(ctx, "lead", lead_id)
        categories = {r.category for r in rows}
        LeadRepository(self._db).update(
            ctx,
            lead_id,
            boq_attached="boq" in categories,
            sow_attached="sow" in categories,
        )
