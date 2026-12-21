"""CRM / SCM recycle bin — list, restore, and expire soft-deleted records.

Windows-style 30-day restore window on top of existing soft-delete columns.
Business rows stay soft-deleted after the window (compliance); attachments also
drop object storage bytes when permanently removed or auto-purged.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException, NotFoundException, ValidationException
from modules.crm.models.attachment import CrmAttachment
from modules.crm.models.lead import CrmLead
from modules.crm.models.opportunity import CrmOpportunity
from modules.crm.models.ovf import CrmOvf
from modules.crm.models.quote import CrmQuote
from modules.crm.repository.base import utcnow
from modules.crm.service.attachment_service import AttachmentService
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.platform.retention import RECYCLE_BIN_DAYS, recycle_bin_cutoff, restore

CrmEntityType = Literal["lead", "opportunity", "quote", "ovf", "attachment"]

CRM_ENTITY_TYPES: tuple[CrmEntityType, ...] = (
    "lead",
    "opportunity",
    "quote",
    "ovf",
    "attachment",
)

# Attachments owned by Sales CRM deal records (not pure SCM PO/GRN docs).
_CRM_ATTACHMENT_ENTITY_TYPES = frozenset(
    {
        "lead",
        "opportunity",
        "quote",
        "ovf",
        "company",
        "contact",
        "kyc",
    }
)

_MODEL_BY_TYPE: dict[str, Any] = {
    "lead": CrmLead,
    "opportunity": CrmOpportunity,
    "quote": CrmQuote,
    "ovf": CrmOvf,
    "attachment": CrmAttachment,
}

_LABEL_ATTR: dict[str, tuple[str, ...]] = {
    "lead": ("lead_code", "company_name", "first_name", "last_name"),
    "opportunity": ("opportunity_code", "opportunity_name", "project_title"),
    "quote": ("quote_no", "subject", "account_name", "project_title"),
    "ovf": ("ovf_no", "customer_name", "account_name", "quote_name"),
    "attachment": ("file_name", "category", "entity_type"),
}


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _days_remaining(deleted_at: datetime | None, *, now: datetime | None = None) -> int:
    when = _as_utc(deleted_at)
    if when is None:
        return 0
    anchor = now or datetime.now(timezone.utc)
    expires = when + timedelta(days=RECYCLE_BIN_DAYS)
    remaining = int((expires - anchor).total_seconds() // 86400)
    return max(0, remaining)


def _display_name(entity_type: str, row: Any) -> str:
    parts: list[str] = []
    for attr in _LABEL_ATTR.get(entity_type, ()):
        value = getattr(row, attr, None)
        if value is None:
            continue
        text = str(value).strip()
        if text:
            parts.append(text)
    if parts:
        return " · ".join(parts[:3])
    return str(getattr(row, "id", ""))


class RecycleBinService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._admin = CrmModuleAdminService(db)
        self._audit = PlatformAuditFacade(db)

    def _ensure_admin(self, ctx: TenantContext) -> None:
        self._admin.ensure_admin(ctx)

    def list_items(
        self,
        ctx: TenantContext,
        *,
        entity_type: str | None = None,
        q: str | None = None,
        limit: int = 200,
    ) -> list[dict]:
        self._ensure_admin(ctx)
        types: list[str]
        if entity_type:
            if entity_type not in CRM_ENTITY_TYPES:
                raise ValidationException(f"Unsupported recycle-bin entity_type: {entity_type}")
            types = [entity_type]
        else:
            types = list(CRM_ENTITY_TYPES)

        cutoff = recycle_bin_cutoff()
        needle = (q or "").strip().lower()
        cap = max(1, min(int(limit or 200), 500))
        out: list[dict] = []
        now = datetime.now(timezone.utc)

        for et in types:
            model = _MODEL_BY_TYPE[et]
            stmt = select(model).where(
                model.tenant_id == ctx.tenant_id,
                model.is_deleted.is_(True),
                model.deleted_at.is_not(None),
                model.deleted_at >= cutoff,
            )
            if et == "attachment":
                stmt = stmt.where(CrmAttachment.entity_type.in_(list(_CRM_ATTACHMENT_ENTITY_TYPES)))
            stmt = stmt.order_by(model.deleted_at.desc()).limit(cap)
            for row in self._db.scalars(stmt).all():
                item = self._to_item(et, row, now=now)
                if needle and needle not in item["display_name"].lower() and needle not in et:
                    continue
                out.append(item)

        out.sort(key=lambda r: r.get("deleted_at") or "", reverse=True)
        return out[:cap]

    def restore(self, ctx: TenantContext, entity_type: str, row_id: UUID) -> dict:
        self._ensure_admin(ctx)
        row = self._get_deleted(ctx, entity_type, row_id)
        deleted_at = _as_utc(getattr(row, "deleted_at", None))
        if deleted_at is None or deleted_at < recycle_bin_cutoff():
            raise ValidationException(
                f"Recycle bin restore window is {RECYCLE_BIN_DAYS} days; this item can no longer be restored"
            )
        restore(row)
        if hasattr(row, "updated_at"):
            row.updated_at = utcnow()
        if hasattr(row, "updated_by"):
            row.updated_by = ctx.user_id
        if hasattr(row, "version") and getattr(row, "version", None) is not None:
            row.version = int(row.version or 1) + 1
        self._db.flush()

        if entity_type == "attachment":
            self._resync_attachment_flags(ctx, row)

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name=f"crm_{entity_type}",
            entity_id=row_id,
            operation="restore",
            performed_by=ctx.user_id,
        )
        return self._to_item(entity_type, row)

    def permanent_delete(self, ctx: TenantContext, entity_type: str, row_id: UUID) -> None:
        """Remove from recycle bin immediately (no restore).

        Attachments: delete stored bytes + hard-delete metadata row.
        Business records: expire out of the 30-day window (soft-deleted row kept).
        """
        self._ensure_admin(ctx)
        row = self._get_deleted(ctx, entity_type, row_id)
        if entity_type == "attachment":
            stored = (getattr(row, "file_path", None) or "").strip()
            AttachmentService(self._db)._delete_stored_bytes(stored)
            self._db.delete(row)
            self._db.flush()
        else:
            # Leave soft-deleted for compliance; drop out of the restore window.
            row.deleted_at = recycle_bin_cutoff() - timedelta(seconds=1)
            if hasattr(row, "updated_at"):
                row.updated_at = utcnow()
            if hasattr(row, "updated_by"):
                row.updated_by = ctx.user_id
            self._db.flush()

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name=f"crm_{entity_type}",
            entity_id=row_id,
            operation="purge",
            performed_by=ctx.user_id,
        )

    def purge_expired(self, *, limit: int = 500) -> dict[str, int]:
        """Celery entry: expire recycle-bin items past the 30-day window."""
        cutoff = recycle_bin_cutoff()
        cap = max(1, min(int(limit or 500), 2000))
        counts = {et: 0 for et in CRM_ENTITY_TYPES}

        # Attachments — free object storage when the restore window ends.
        att_rows = list(
            self._db.scalars(
                select(CrmAttachment)
                .where(
                    CrmAttachment.is_deleted.is_(True),
                    CrmAttachment.deleted_at.is_not(None),
                    CrmAttachment.deleted_at < cutoff,
                    CrmAttachment.entity_type.in_(list(_CRM_ATTACHMENT_ENTITY_TYPES)),
                )
                .limit(cap)
            ).all()
        )
        for row in att_rows:
            stored = (row.file_path or "").strip()
            AttachmentService(self._db)._delete_stored_bytes(stored)
            self._db.delete(row)
            counts["attachment"] += 1
        self._db.flush()

        # Business records — already soft-deleted; nothing further required for
        # bin UX (list filter excludes them). Count for observability.
        for et in ("lead", "opportunity", "quote", "ovf"):
            model = _MODEL_BY_TYPE[et]
            expired = self._db.scalar(
                select(model.id)
                .where(
                    model.is_deleted.is_(True),
                    model.deleted_at.is_not(None),
                    model.deleted_at < cutoff,
                )
                .limit(1)
            )
            if expired is not None:
                # Cheap existence probe — detailed counts optional.
                n = len(
                    list(
                        self._db.scalars(
                            select(model.id)
                            .where(
                                model.is_deleted.is_(True),
                                model.deleted_at.is_not(None),
                                model.deleted_at < cutoff,
                            )
                            .limit(cap)
                        ).all()
                    )
                )
                counts[et] = n

        return counts

    def _get_deleted(self, ctx: TenantContext, entity_type: str, row_id: UUID):
        if entity_type not in CRM_ENTITY_TYPES:
            raise ValidationException(f"Unsupported recycle-bin entity_type: {entity_type}")
        model = _MODEL_BY_TYPE[entity_type]
        row = self._db.scalar(
            select(model).where(
                model.id == row_id,
                model.tenant_id == ctx.tenant_id,
                model.is_deleted.is_(True),
            )
        )
        if row is None:
            raise NotFoundException("Recycle bin item not found")
        if entity_type == "attachment":
            et = getattr(row, "entity_type", None)
            if et not in _CRM_ATTACHMENT_ENTITY_TYPES:
                raise ForbiddenException("Attachment is not in the CRM recycle bin")
        return row

    def _resync_attachment_flags(self, ctx: TenantContext, row: CrmAttachment) -> None:
        svc = AttachmentService(self._db)
        if row.entity_type == "opportunity":
            svc._sync_opportunity_attachment_flags(
                ctx, row.entity_id, category=row.category, deleted=False
            )
        elif row.entity_type == "lead":
            svc._sync_lead_attachment_flags(ctx, row.entity_id)

    def _to_item(self, entity_type: str, row: Any, *, now: datetime | None = None) -> dict:
        deleted_at = _as_utc(getattr(row, "deleted_at", None))
        return {
            "id": row.id,
            "entity_type": entity_type,
            "display_name": _display_name(entity_type, row),
            "company_id": getattr(row, "company_id", None),
            "deleted_at": deleted_at.isoformat() if deleted_at else None,
            "deleted_by": getattr(row, "deleted_by", None),
            "days_remaining": _days_remaining(deleted_at, now=now),
            "meta": {
                "category": getattr(row, "category", None),
                "entity_type": getattr(row, "entity_type", None) if entity_type == "attachment" else None,
                "file_name": getattr(row, "file_name", None),
                "code": getattr(row, "lead_code", None)
                or getattr(row, "opportunity_code", None)
                or getattr(row, "quote_no", None)
                or getattr(row, "ovf_no", None),
            },
        }
