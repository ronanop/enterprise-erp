"""Record customer deliveries so Finance can raise receivables."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.service.procurement_scope_validator import ProcurementScopeValidator

STATUS_DELIVERED = "delivered"
STATUS_REVERTED = "reverted"


class CustomerDeliveryService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = ProcurementScopeValidator(db)

    def upsert(
        self,
        ctx: TenantContext,
        *,
        challan_id: str,
        delivered: bool,
        order_id: UUID | None = None,
        purchase_order_number: str = "",
        grn_summary: str = "",
        customer_name: str = "",
        quantity: Decimal | float | None = None,
        invoice_number: str | None = None,
        invoice_date: date | None = None,
        delivered_on: date | None = None,
    ) -> ProcCustomerDelivery:
        challan_key = (challan_id or "").strip()
        if not challan_key:
            raise ValidationException("challan_id is required")

        order = self._resolve_order(ctx, order_id)
        company_id = order.company_id if order is not None else ctx.company_id
        branch_id = order.branch_id if order is not None else ctx.branch_id
        if company_id is None or branch_id is None:
            raise ValidationException(
                "Delivery must be linked to a purchase order "
                "(or the user needs a company and branch)"
            )

        row = self._db.scalars(
            select(ProcCustomerDelivery).where(
                ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                ProcCustomerDelivery.challan_id == challan_key,
                ProcCustomerDelivery.is_deleted.is_(False),
            )
        ).first()
        if row is None:
            row = ProcCustomerDelivery(
                tenant_id=ctx.tenant_id,
                company_id=company_id,
                branch_id=branch_id,
                challan_id=challan_key,
                created_by=ctx.user_id,
            )
            self._db.add(row)

        row.order_header_id = order.id if order is not None else None
        row.purchase_order_number = (purchase_order_number or "").strip()[:100]
        row.grn_summary = (grn_summary or "").strip()[:255]
        row.customer_name = (customer_name or "").strip()[:255]
        row.quantity = quantity if quantity is None else Decimal(str(quantity))
        row.invoice_number = (invoice_number or "").strip()[:80] or None
        row.invoice_date = invoice_date
        row.status = STATUS_DELIVERED if delivered else STATUS_REVERTED
        if delivered:
            # Keep the original delivered date unless the caller supplies a new one.
            row.delivered_on = delivered_on or row.delivered_on or datetime.now(UTC).date()
        row.updated_by = ctx.user_id
        self._db.flush()
        return row

    def _resolve_order(self, ctx: TenantContext, order_id: UUID | None) -> ProcOrderHeader | None:
        if order_id is None:
            return None
        order = self._db.get(ProcOrderHeader, order_id)
        if order is None or order.is_deleted or order.tenant_id != ctx.tenant_id:
            return None
        self._scope.validate_company_access(ctx, order.company_id)
        self._scope.validate_branch_access(ctx, order.branch_id)
        return order
