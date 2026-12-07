"""Procurement's payable / receivable feed, published for the Finance module.

* Payables  - every purchase order that has at least one posted GRN. The GRN date and the
  PO's payment terms are enough for Finance to work out the vendor payment due date.
* Receivables - every customer delivery marked Delivered on the Delivery Status screen,
  together with the customer's payment terms from the originating OVF.

Both are plain frozen dataclasses so Finance never touches procurement tables directly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.published import VendorRead
from modules.procurement.adapters.crm_adapter import ProcurementCrmAdapter
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.order import ProcOrderHeader, ProcOrderLine
from modules.procurement.models.receipt_batch import (
    ProcOrderReceiptBatch,
    ProcOrderReceiptBatchLine,
)

# Orders that cannot have goods received against them.
_NON_RECEIVING_STATUSES = ("draft", "submitted", "cancelled")

_OVF_SOURCE_MODULE = "crm"
_OVF_SOURCE_DOC = "ovf"

# Business dates follow India Standard Time (the product's operating timezone).
_IST = timezone(timedelta(hours=5, minutes=30))

_DAYS_RE = re.compile(r"(\d+)")
_DAY_COUNT_RE = re.compile(r"\b(days?|net)\b", re.IGNORECASE)
_IMMEDIATE_RE = re.compile(r"\b(advance|immediate|cod|cash|prepaid|on delivery)\b", re.IGNORECASE)


@dataclass(frozen=True, kw_only=True)
class GrnPayable:
    """A PO receipt (GRN) the company has to pay the vendor for."""

    receipt_batch_id: UUID
    order_id: UUID
    company_id: UUID
    po_number: str
    grn_number: str
    grn_date: date
    vendor_id: UUID
    vendor_name: str
    vendor_invoice_number: str | None
    payment_terms: str | None
    # None when neither the PO nor its OVF states payment terms.
    payment_term_days: int | None
    amount: Decimal
    currency_code: str
    exchange_rate: Decimal


@dataclass(frozen=True, kw_only=True)
class DeliveredReceivable:
    """A delivered shipment the customer still has to pay for."""

    delivery_id: UUID
    challan_id: str
    order_id: UUID | None
    company_id: UUID
    po_number: str
    grn_summary: str
    customer_name: str
    invoice_number: str | None
    invoice_date: date | None
    delivered_on: date
    # None when the customer's terms are not set on the OVF (0 = unset in CRM).
    payment_term_days: int | None
    # None when the customer value cannot be read for this user.
    amount: Decimal | None
    currency_code: str


def parse_vendor_terms_days(payment_terms: str | None) -> int | None:
    """Day count from free-text terms ("Net 45", "60 days"); 0 for advance/COD; else None."""
    text = (payment_terms or "").strip()
    if not text:
        return None
    # "100% Advance" / "COD" are immediate even though the text contains a number.
    if _IMMEDIATE_RE.search(text) and not _DAY_COUNT_RE.search(text):
        return 0
    match = _DAYS_RE.search(text)
    if match:
        days = int(match.group(1))
        return days if 0 <= days <= 365 else None
    if _IMMEDIATE_RE.search(text):
        return 0
    return None


def _as_ist_date(value: datetime | None) -> date | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(_IST).date()


def _dec(value: object) -> Decimal:
    return Decimal(str(value or 0))


class FinanceObligationsFeed:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._crm = ProcurementCrmAdapter(db)

    # -- payables -----------------------------------------------------------
    def list_grn_payables(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        receipt_batch_ids: list[UUID] | None = None,
    ) -> list[GrnPayable]:
        stmt = (
            select(ProcOrderReceiptBatch, ProcOrderHeader)
            .join(ProcOrderHeader, ProcOrderHeader.id == ProcOrderReceiptBatch.order_header_id)
            .where(
                ProcOrderReceiptBatch.tenant_id == ctx.tenant_id,
                ProcOrderReceiptBatch.is_deleted.is_(False),
                ProcOrderReceiptBatch.reversal_status != "reversed",
                ProcOrderHeader.is_deleted.is_(False),
                ProcOrderHeader.status.not_in(_NON_RECEIVING_STATUSES),
            )
            .order_by(ProcOrderReceiptBatch.receipt_at.desc())
        )
        if company_id is not None:
            stmt = stmt.where(ProcOrderHeader.company_id == company_id)
        if receipt_batch_ids is not None:
            stmt = stmt.where(ProcOrderReceiptBatch.id.in_(receipt_batch_ids))
        pairs = list(self._db.execute(stmt).all())
        if not pairs:
            return []

        batch_ids = [batch.id for batch, _ in pairs]
        amounts = self._batch_amounts(batch_ids)
        vendor_names = self._vendor_names({order.vendor_id for _, order in pairs})
        ovf_meta = self._ovf_meta(
            ctx,
            [
                order.source_document_id
                for _, order in pairs
                if order.source_module == _OVF_SOURCE_MODULE
                and order.source_document_type == _OVF_SOURCE_DOC
                and order.source_document_id is not None
            ],
        )

        payables: list[GrnPayable] = []
        for batch, order in pairs:
            grn_date = _as_ist_date(batch.receipt_at)
            if grn_date is None:
                continue
            term_days = parse_vendor_terms_days(order.payment_terms)
            if term_days is None and order.source_document_id is not None:
                ovf_days = int(
                    (ovf_meta.get(order.source_document_id) or {}).get("vendor_payment_days") or 0
                )
                term_days = ovf_days if ovf_days > 0 else None
            payables.append(
                GrnPayable(
                    receipt_batch_id=batch.id,
                    order_id=order.id,
                    company_id=order.company_id,
                    po_number=order.company_po_number or order.document_number,
                    grn_number=batch.grn_number,
                    grn_date=grn_date,
                    vendor_id=order.vendor_id,
                    vendor_name=vendor_names.get(order.vendor_id, "Unknown vendor"),
                    vendor_invoice_number=batch.vendor_invoice_number,
                    payment_terms=(order.payment_terms or "").strip() or None,
                    payment_term_days=term_days,
                    amount=amounts.get(batch.id, Decimal("0")),
                    currency_code=order.currency_code,
                    exchange_rate=_dec(order.exchange_rate) or Decimal("1"),
                )
            )
        return payables

    def _batch_amounts(self, batch_ids: list[UUID]) -> dict[UUID, Decimal]:
        """Value of each GRN: received qty x the PO line's all-in (tax, discount) unit price."""
        stmt = (
            select(ProcOrderReceiptBatchLine, ProcOrderLine)
            .join(ProcOrderLine, ProcOrderLine.id == ProcOrderReceiptBatchLine.order_line_id)
            .where(
                ProcOrderReceiptBatchLine.receipt_batch_id.in_(batch_ids),
                ProcOrderReceiptBatchLine.is_deleted.is_(False),
            )
        )
        totals: dict[UUID, Decimal] = {}
        for batch_line, order_line in self._db.execute(stmt).all():
            ordered_qty = _dec(order_line.quantity)
            if ordered_qty <= 0:
                continue
            unit_total = _dec(order_line.line_total) / ordered_qty
            value = _dec(batch_line.quantity) * unit_total
            totals[batch_line.receipt_batch_id] = (
                totals.get(batch_line.receipt_batch_id, Decimal("0")) + value
            )
        return {key: value.quantize(Decimal("0.01")) for key, value in totals.items()}

    def _vendor_names(self, vendor_ids: set[UUID]) -> dict[UUID, str]:
        if not vendor_ids:
            return {}
        rows = self._db.execute(
            select(VendorRead.id, VendorRead.vendor_name).where(VendorRead.id.in_(vendor_ids))
        ).all()
        return {vendor_id: name for vendor_id, name in rows}

    # -- receivables --------------------------------------------------------
    def list_delivered_receivables(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        delivery_ids: list[UUID] | None = None,
    ) -> list[DeliveredReceivable]:
        stmt = (
            select(ProcCustomerDelivery)
            .where(
                ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                ProcCustomerDelivery.is_deleted.is_(False),
                ProcCustomerDelivery.status == "delivered",
                ProcCustomerDelivery.delivered_on.is_not(None),
            )
            .order_by(ProcCustomerDelivery.delivered_on.desc())
        )
        if company_id is not None:
            stmt = stmt.where(ProcCustomerDelivery.company_id == company_id)
        if delivery_ids is not None:
            stmt = stmt.where(ProcCustomerDelivery.id.in_(delivery_ids))
        deliveries = list(self._db.scalars(stmt).all())
        if not deliveries:
            return []

        order_ids = {d.order_header_id for d in deliveries if d.order_header_id is not None}
        orders: dict[UUID, ProcOrderHeader] = {}
        po_qty: dict[UUID, Decimal] = {}
        if order_ids:
            for order in self._db.scalars(
                select(ProcOrderHeader).where(ProcOrderHeader.id.in_(order_ids))
            ).all():
                orders[order.id] = order
            for order_id, qty in self._db.execute(
                select(ProcOrderLine.order_header_id, ProcOrderLine.quantity).where(
                    ProcOrderLine.order_header_id.in_(order_ids),
                    ProcOrderLine.is_deleted.is_(False),
                )
            ).all():
                po_qty[order_id] = po_qty.get(order_id, Decimal("0")) + _dec(qty)

        ovf_ids = [
            order.source_document_id
            for order in orders.values()
            if order.source_module == _OVF_SOURCE_MODULE
            and order.source_document_type == _OVF_SOURCE_DOC
            and order.source_document_id is not None
        ]
        ovf_meta = self._ovf_meta(ctx, ovf_ids)
        ovf_totals: dict[UUID, Decimal | None] = {}
        deliveries_per_order: dict[UUID, int] = {}
        for delivery in deliveries:
            if delivery.order_header_id is not None:
                deliveries_per_order[delivery.order_header_id] = (
                    deliveries_per_order.get(delivery.order_header_id, 0) + 1
                )

        receivables: list[DeliveredReceivable] = []
        for delivery in deliveries:
            order = orders.get(delivery.order_header_id) if delivery.order_header_id else None
            ovf_id = order.source_document_id if order is not None else None
            meta = (ovf_meta.get(ovf_id) if ovf_id else None) or {}
            terms = int(meta.get("customer_payment_days") or 0)

            amount: Decimal | None = None
            if ovf_id is not None:
                if ovf_id not in ovf_totals:
                    ovf_totals[ovf_id] = self._customer_total(ctx, ovf_id)
                total = ovf_totals[ovf_id]
                if total is not None:
                    amount = self._allocate(
                        total,
                        delivered_qty=_dec(delivery.quantity) if delivery.quantity else None,
                        po_total_qty=(
                            po_qty.get(delivery.order_header_id)
                            if delivery.order_header_id is not None
                            else None
                        ),
                        sole_delivery=deliveries_per_order.get(delivery.order_header_id, 0) == 1,
                    )

            receivables.append(
                DeliveredReceivable(
                    delivery_id=delivery.id,
                    challan_id=delivery.challan_id,
                    order_id=delivery.order_header_id,
                    company_id=delivery.company_id,
                    po_number=(
                        (order.company_po_number or order.document_number)
                        if order is not None
                        else delivery.purchase_order_number
                    ),
                    grn_summary=delivery.grn_summary,
                    customer_name=str(meta.get("customer_name") or delivery.customer_name or ""),
                    invoice_number=delivery.invoice_number,
                    invoice_date=delivery.invoice_date,
                    delivered_on=delivery.delivered_on,
                    payment_term_days=terms if terms > 0 else None,
                    amount=amount,
                    currency_code="INR",
                )
            )
        return receivables

    @staticmethod
    def _allocate(
        total: Decimal,
        *,
        delivered_qty: Decimal | None,
        po_total_qty: Decimal | None,
        sole_delivery: bool,
    ) -> Decimal | None:
        """Share of the customer total this delivery represents (never above the total)."""
        if delivered_qty and po_total_qty and po_total_qty > 0:
            fraction = min(Decimal("1"), delivered_qty / po_total_qty)
            return (total * fraction).quantize(Decimal("0.01"))
        if sole_delivery:
            return total.quantize(Decimal("0.01"))
        return None

    def _customer_total(self, ctx: TenantContext, ovf_id: UUID) -> Decimal | None:
        """Customer value incl. tax; None when the user cannot read the OVF commercials."""
        try:
            summary = self._crm.get_commercial_export(ctx, ovf_id)
        except Exception:  # noqa: BLE001 - visibility / missing-handoff must not break the list
            return None
        value = _dec(summary.get("customer_total_with_tax")) or _dec(summary.get("customer_total"))
        return value if value > 0 else None

    def _ovf_meta(self, ctx: TenantContext, ovf_ids: list[UUID | None]) -> dict[UUID, dict]:
        ids = [ovf_id for ovf_id in dict.fromkeys(ovf_ids) if ovf_id is not None]
        if not ids:
            return {}
        return dict(self._crm.get_ovf_display_meta(ctx, ids))
