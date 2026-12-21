"""Persist delivery challan / billing queue rows for a shared Billing/DC list."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException, NotFoundException, ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.delivery_challan import ProcDeliveryChallan
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.service.scm_handoff_service import ScmHandoffService


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_uuid(value: object) -> UUID | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _parse_date(value: object) -> date | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        return None


class ProcDeliveryChallanService:
    def __init__(self, db: Session) -> None:
        self._db = db

    def _to_row(self, row: ProcDeliveryChallan) -> dict[str, Any]:
        created = row.created_at.isoformat() if row.created_at else None
        return {
            "id": row.id,
            "order_id": row.order_header_id,
            "batch_key": row.batch_key,
            "kind": row.kind,
            "status": row.status,
            "source": row.source,
            "challan_number": row.challan_number,
            "challan_date": row.challan_date.isoformat() if row.challan_date else None,
            "purchase_order_number": row.purchase_order_number,
            "vendor_name": row.vendor_name,
            "customer_name": row.customer_name,
            "items_summary": row.items_summary,
            "grn_number": row.grn_number,
            "stock_unit_ids": list(row.stock_unit_ids or []),
            "payload": row.payload if isinstance(row.payload, dict) else None,
            "created_at": created,
        }

    def list_rows(
        self,
        ctx: TenantContext,
        *,
        kind: str | None = None,
        company_id: UUID | None = None,
    ) -> list[dict[str, Any]]:
        stmt = select(ProcDeliveryChallan).where(
            ProcDeliveryChallan.tenant_id == ctx.tenant_id,
            ProcDeliveryChallan.is_deleted.is_(False),
        )
        if kind in {"delivery_challan", "billing"}:
            stmt = stmt.where(ProcDeliveryChallan.kind == kind)
        if company_id is not None:
            stmt = stmt.where(ProcDeliveryChallan.company_id == company_id)
        elif ctx.company_id is not None and not ctx.all_companies:
            stmt = stmt.where(ProcDeliveryChallan.company_id == ctx.company_id)
        rows = self._db.scalars(
            stmt.order_by(ProcDeliveryChallan.created_at.desc())
        ).all()
        return [self._to_row(row) for row in rows]

    def upsert(
        self,
        ctx: TenantContext,
        *,
        batch_key: str,
        kind: str,
        status: str = "pending",
        source: str = "po_grn_stock",
        order_id: UUID | None = None,
        challan_number: str | None = None,
        challan_date: str | None = None,
        purchase_order_number: str = "",
        vendor_name: str = "",
        customer_name: str = "",
        items_summary: str = "",
        grn_number: str = "",
        stock_unit_ids: list[str] | None = None,
        payload: dict[str, Any] | None = None,
        consume_units: bool = False,
        company_id: UUID | None = None,
        record_id: UUID | None = None,
    ) -> dict[str, Any]:
        key = (batch_key or "").strip()[:180]
        if not key:
            raise ValidationException("batch_key is required")
        kind_clean = kind if kind in {"delivery_challan", "billing"} else "delivery_challan"
        status_clean = status if status in {"pending", "saved"} else "pending"
        source_clean = (source or "po_grn_stock").strip()[:32] or "po_grn_stock"

        order: ProcOrderHeader | None = None
        if order_id is not None:
            order = self._db.get(ProcOrderHeader, order_id)
            if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
                raise NotFoundException("Purchase order not found")

        cid = company_id or (order.company_id if order else None) or ctx.company_id
        bid = (order.branch_id if order else None) or ctx.branch_id
        if cid is None or bid is None:
            raise ConflictException("Company and branch context are required to save a delivery challan")

        existing = self._db.scalars(
            select(ProcDeliveryChallan).where(
                ProcDeliveryChallan.tenant_id == ctx.tenant_id,
                ProcDeliveryChallan.batch_key == key,
                ProcDeliveryChallan.kind == kind_clean,
                ProcDeliveryChallan.is_deleted.is_(False),
            )
        ).first()
        if existing is None and record_id is not None:
            found = self._db.get(ProcDeliveryChallan, record_id)
            if (
                found
                and not found.is_deleted
                and found.tenant_id == ctx.tenant_id
            ):
                existing = found

        unit_ids = [
            str(uid).strip()
            for uid in (stock_unit_ids or [])
            if str(uid or "").strip()
        ]
        now = _utcnow()
        if existing is None:
            existing = ProcDeliveryChallan(
                id=record_id or uuid4(),
                tenant_id=ctx.tenant_id,
                company_id=cid,
                branch_id=bid,
                order_header_id=order_id,
                batch_key=key,
                kind=kind_clean,
                status=status_clean,
                source=source_clean,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
            self._db.add(existing)

        existing.order_header_id = order_id or existing.order_header_id
        existing.kind = kind_clean
        existing.status = status_clean
        existing.source = source_clean
        existing.challan_number = (challan_number or "").strip()[:80] or existing.challan_number
        parsed_date = _parse_date(challan_date)
        if parsed_date is not None:
            existing.challan_date = parsed_date
        existing.purchase_order_number = (purchase_order_number or "")[:100]
        existing.vendor_name = (vendor_name or "")[:255]
        existing.customer_name = (customer_name or "")[:255]
        existing.items_summary = (items_summary or "")[:500]
        existing.grn_number = (grn_number or "")[:255]
        if unit_ids:
            existing.stock_unit_ids = unit_ids
        if payload is not None:
            existing.payload = payload
        existing.updated_by = ctx.user_id
        existing.updated_at = now
        existing.version = int(existing.version or 1) + 1

        if consume_units and not existing.consumed_at:
            consume_ids = [_parse_uuid(uid) for uid in (existing.stock_unit_ids or [])]
            consume_ids = [uid for uid in consume_ids if uid is not None]
            if consume_ids:
                try:
                    ScmHandoffService(self._db).consume_inventory_stock_units_for_document(
                        ctx,
                        consume_ids,
                        company_id=cid,
                    )
                except ConflictException:
                    # Units may already be deducted from an older Continue-before-save flow.
                    pass
            existing.consumed_at = now.isoformat()

        self._db.flush()
        return self._to_row(existing)
