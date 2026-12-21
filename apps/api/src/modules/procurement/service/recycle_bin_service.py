"""Procurement / SCM recycle bin — soft-deleted PO docs and attachments."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import NotFoundException, ValidationException
from modules.crm.models.attachment import CrmAttachment
from modules.crm.service.attachment_service import AttachmentService
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.platform.retention import RECYCLE_BIN_DAYS, recycle_bin_cutoff, restore
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.repository.base import utcnow
from modules.procurement.service.procurement_module_admin import ProcurementModuleAdminService

ScmEntityType = Literal["attachment", "order"]

SCM_ENTITY_TYPES: tuple[ScmEntityType, ...] = ("attachment", "order")

_SCM_ATTACHMENT_ENTITY_TYPES = frozenset(
    {
        "purchase_order",
        "procurement_receipt_batch",
        "vendor",
        "grn",
        "delivery_challan",
    }
)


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


class ProcurementRecycleBinService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._admin = ProcurementModuleAdminService(db)
        self._audit = PlatformAuditFacade(db)

    def list_items(
        self,
        ctx: TenantContext,
        *,
        entity_type: str | None = None,
        q: str | None = None,
        limit: int = 200,
    ) -> list[dict]:
        self._admin.ensure_admin(ctx)
        types: list[str]
        if entity_type:
            if entity_type not in SCM_ENTITY_TYPES:
                raise ValidationException(f"Unsupported recycle-bin entity_type: {entity_type}")
            types = [entity_type]
        else:
            types = list(SCM_ENTITY_TYPES)

        cutoff = recycle_bin_cutoff()
        needle = (q or "").strip().lower()
        cap = max(1, min(int(limit or 200), 500))
        out: list[dict] = []
        now = datetime.now(timezone.utc)

        if "attachment" in types:
            stmt = (
                select(CrmAttachment)
                .where(
                    CrmAttachment.tenant_id == ctx.tenant_id,
                    CrmAttachment.is_deleted.is_(True),
                    CrmAttachment.deleted_at.is_not(None),
                    CrmAttachment.deleted_at >= cutoff,
                    CrmAttachment.entity_type.in_(list(_SCM_ATTACHMENT_ENTITY_TYPES)),
                )
                .order_by(CrmAttachment.deleted_at.desc())
                .limit(cap)
            )
            for row in self._db.scalars(stmt).all():
                item = self._attachment_item(row, now=now)
                if needle and needle not in item["display_name"].lower():
                    continue
                out.append(item)

        if "order" in types:
            stmt = (
                select(ProcOrderHeader)
                .where(
                    ProcOrderHeader.tenant_id == ctx.tenant_id,
                    ProcOrderHeader.is_deleted.is_(True),
                    ProcOrderHeader.deleted_at.is_not(None),
                    ProcOrderHeader.deleted_at >= cutoff,
                )
                .order_by(ProcOrderHeader.deleted_at.desc())
                .limit(cap)
            )
            for row in self._db.scalars(stmt).all():
                item = self._order_item(row, now=now)
                if needle and needle not in item["display_name"].lower():
                    continue
                out.append(item)

        out.sort(key=lambda r: r.get("deleted_at") or "", reverse=True)
        return out[:cap]

    def restore(self, ctx: TenantContext, entity_type: str, row_id: UUID) -> dict:
        self._admin.ensure_admin(ctx)
        if entity_type == "attachment":
            row = self._get_deleted_attachment(ctx, row_id)
            self._ensure_in_window(row)
            restore(row)
            row.updated_at = utcnow()
            row.updated_by = ctx.user_id
            self._db.flush()
            self._audit.log_entity_change(
                tenant_id=ctx.tenant_id,
                entity_name="crm_attachment",
                entity_id=row_id,
                operation="restore",
                performed_by=ctx.user_id,
            )
            return self._attachment_item(row)

        if entity_type == "order":
            row = self._get_deleted_order(ctx, row_id)
            self._ensure_in_window(row)
            restore(row)
            row.updated_at = utcnow()
            row.updated_by = ctx.user_id
            if hasattr(row, "version") and getattr(row, "version", None) is not None:
                row.version = int(row.version or 1) + 1
            self._db.flush()
            self._audit.log_entity_change(
                tenant_id=ctx.tenant_id,
                entity_name="proc_order_header",
                entity_id=row_id,
                operation="restore",
                performed_by=ctx.user_id,
            )
            return self._order_item(row)

        raise ValidationException(f"Unsupported recycle-bin entity_type: {entity_type}")

    def permanent_delete(self, ctx: TenantContext, entity_type: str, row_id: UUID) -> None:
        self._admin.ensure_admin(ctx)
        if entity_type == "attachment":
            row = self._get_deleted_attachment(ctx, row_id)
            stored = (row.file_path or "").strip()
            AttachmentService(self._db)._delete_stored_bytes(stored)
            self._db.delete(row)
            self._db.flush()
            entity_name = "crm_attachment"
        elif entity_type == "order":
            row = self._get_deleted_order(ctx, row_id)
            row.deleted_at = recycle_bin_cutoff() - timedelta(seconds=1)
            row.updated_at = utcnow()
            row.updated_by = ctx.user_id
            self._db.flush()
            entity_name = "proc_order_header"
        else:
            raise ValidationException(f"Unsupported recycle-bin entity_type: {entity_type}")

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name=entity_name,
            entity_id=row_id,
            operation="purge",
            performed_by=ctx.user_id,
        )

    def purge_expired(self, *, limit: int = 500) -> dict[str, int]:
        cutoff = recycle_bin_cutoff()
        cap = max(1, min(int(limit or 500), 2000))
        counts = {"attachment": 0, "order": 0}

        att_rows = list(
            self._db.scalars(
                select(CrmAttachment)
                .where(
                    CrmAttachment.is_deleted.is_(True),
                    CrmAttachment.deleted_at.is_not(None),
                    CrmAttachment.deleted_at < cutoff,
                    CrmAttachment.entity_type.in_(list(_SCM_ATTACHMENT_ENTITY_TYPES)),
                )
                .limit(cap)
            ).all()
        )
        for row in att_rows:
            AttachmentService(self._db)._delete_stored_bytes((row.file_path or "").strip())
            self._db.delete(row)
            counts["attachment"] += 1
        self._db.flush()

        order_ids = list(
            self._db.scalars(
                select(ProcOrderHeader.id)
                .where(
                    ProcOrderHeader.is_deleted.is_(True),
                    ProcOrderHeader.deleted_at.is_not(None),
                    ProcOrderHeader.deleted_at < cutoff,
                )
                .limit(cap)
            ).all()
        )
        counts["order"] = len(order_ids)
        return counts

    def _ensure_in_window(self, row: Any) -> None:
        deleted_at = _as_utc(getattr(row, "deleted_at", None))
        if deleted_at is None or deleted_at < recycle_bin_cutoff():
            raise ValidationException(
                f"Recycle bin restore window is {RECYCLE_BIN_DAYS} days; this item can no longer be restored"
            )

    def _get_deleted_attachment(self, ctx: TenantContext, row_id: UUID) -> CrmAttachment:
        row = self._db.scalar(
            select(CrmAttachment).where(
                CrmAttachment.id == row_id,
                CrmAttachment.tenant_id == ctx.tenant_id,
                CrmAttachment.is_deleted.is_(True),
                CrmAttachment.entity_type.in_(list(_SCM_ATTACHMENT_ENTITY_TYPES)),
            )
        )
        if row is None:
            raise NotFoundException("Recycle bin item not found")
        return row

    def _get_deleted_order(self, ctx: TenantContext, row_id: UUID) -> ProcOrderHeader:
        row = self._db.scalar(
            select(ProcOrderHeader).where(
                ProcOrderHeader.id == row_id,
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(True),
            )
        )
        if row is None:
            raise NotFoundException("Recycle bin item not found")
        return row

    def _attachment_item(self, row: CrmAttachment, *, now: datetime | None = None) -> dict:
        deleted_at = _as_utc(row.deleted_at)
        name = " · ".join(
            part for part in (row.file_name, row.category, row.entity_type) if part
        )
        return {
            "id": row.id,
            "entity_type": "attachment",
            "display_name": name or str(row.id),
            "company_id": row.company_id,
            "deleted_at": deleted_at.isoformat() if deleted_at else None,
            "deleted_by": row.deleted_by,
            "days_remaining": _days_remaining(deleted_at, now=now),
            "meta": {
                "category": row.category,
                "entity_type": row.entity_type,
                "file_name": row.file_name,
            },
        }

    def _order_item(self, row: ProcOrderHeader, *, now: datetime | None = None) -> dict:
        deleted_at = _as_utc(row.deleted_at)
        code = (row.company_po_number or row.document_number or str(row.id)).strip()
        return {
            "id": row.id,
            "entity_type": "order",
            "display_name": code,
            "company_id": row.company_id,
            "deleted_at": deleted_at.isoformat() if deleted_at else None,
            "deleted_by": row.deleted_by,
            "days_remaining": _days_remaining(deleted_at, now=now),
            "meta": {"code": code, "status": row.status},
        }
