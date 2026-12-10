"""Procurement's payable / receivable feed, published for the Finance module.

* Payables  - every purchase order that has at least one posted GRN. The GRN date and the
  PO's payment terms are enough for Finance to work out the vendor payment due date.
* Receivables - customer invoices raised from Accounts invoice generation (and legacy
  Delivered rows), together with the customer's payment terms from the originating OVF.

Both are plain frozen dataclasses so Finance never touches procurement tables directly.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.published import VendorRead
from modules.procurement.adapters.crm_adapter import ProcurementCrmAdapter
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.invoice_generation_task import ProcInvoiceGenerationTask
from modules.procurement.models.obligation_settlement import (
    KIND_PAYABLE,
    ProcObligationSettlement,
)
from modules.procurement.models.order import ProcOrderHeader, ProcOrderLine
from modules.procurement.models.receipt_batch import (
    ProcOrderReceiptBatch,
    ProcOrderReceiptBatchLine,
)
from modules.procurement.service.customer_delivery_service import (
    INVOICE_BATCH_CHALLAN_PREFIX,
    CustomerDeliveryService,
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
_IMPORT_TERMS_RE = re.compile(r"\bterms=(\d{1,3})d\b", re.IGNORECASE)
_IMPORT_SALES_RE = re.compile(r"\bsales=([^|]+)", re.IGNORECASE)
_IMPORT_ENTITY_RE = re.compile(r"\bentity=([^|]+)", re.IGNORECASE)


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
    vendor_invoice_date: date | None
    payment_terms: str | None
    # None when neither the PO nor its OVF states payment terms.
    payment_term_days: int | None
    # OVF / opportunity owner (sales employee), when the PO came from CRM.
    sales_employee_name: str | None
    # PO issuing entity code (CDT / CT / CMT).
    entity_code: str | None
    amount: Decimal
    currency_code: str
    exchange_rate: Decimal


@dataclass(frozen=True, kw_only=True)
class DeliveredReceivable:
    """An invoiced (or delivered) shipment the customer still has to pay for."""

    delivery_id: UUID
    challan_id: str
    order_id: UUID | None
    company_id: UUID
    # Customer's own PO number (from the OVF), not the company PO.
    customer_po_number: str
    # Our PO number issued to the vendor (e.g. CDT PO/26-27/001).
    company_po_number: str
    grn_summary: str
    customer_name: str
    # OVF / opportunity owner shown as Sales employee.
    sales_employee_name: str | None
    # PO issuing entity code (CDT / CT / CMT).
    entity_code: str | None
    invoice_number: str | None
    invoice_date: date | None
    # Reference date for due-date math: invoice date when present, else delivered_on.
    reference_date: date
    delivered_on: date | None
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


def _parse_import_meta(summary: str | None) -> dict[str, str | int]:
    """Parse Excel-import markers stored on ``grn_summary`` (``terms=30d|sales=…|entity=CDT``)."""
    text = (summary or "").strip()
    if not text:
        return {}
    out: dict[str, str | int] = {}
    terms = _IMPORT_TERMS_RE.search(text)
    if terms:
        out["terms_days"] = int(terms.group(1))
    sales = _IMPORT_SALES_RE.search(text)
    if sales:
        out["sales"] = sales.group(1).strip().rstrip("|").strip()
    entity = _IMPORT_ENTITY_RE.search(text)
    if entity:
        # Keep Excel-facing tokens (CDT / CDTMH / CTT) or Create-PO codes (CT / CMT).
        out["entity"] = entity.group(1).strip().rstrip("|").strip().upper()
    cust = re.search(r"\bcustomer_po=([^|]+)", text, re.IGNORECASE)
    if cust:
        out["customer_po"] = cust.group(1).strip().rstrip("|").strip()
    return out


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
        require_finance_document: bool = False,
    ) -> list[GrnPayable]:
        """List GRN payables for Finance.

        When ``require_finance_document`` is true (Accounts Payable table), only GRNs
        that have a vendor invoice and/or a recorded payment are returned. That lets
        Finance Reset data clear the AP table for a fresh Excel import without deleting
        procurement GRNs. Import still calls this with the flag off so it can match
        every open GRN.
        """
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
        if require_finance_document and receipt_batch_ids is None:
            settled_ids = select(ProcObligationSettlement.obligation_id).where(
                ProcObligationSettlement.tenant_id == ctx.tenant_id,
                ProcObligationSettlement.kind == KIND_PAYABLE,
                ProcObligationSettlement.is_deleted.is_(False),
            )
            stmt = stmt.where(
                or_(
                    and_(
                        ProcOrderReceiptBatch.vendor_invoice_number.is_not(None),
                        ProcOrderReceiptBatch.vendor_invoice_number != "",
                    ),
                    ProcOrderReceiptBatch.vendor_invoice_date.is_not(None),
                    ProcOrderReceiptBatch.vendor_invoice_subtotal.is_not(None),
                    ProcOrderReceiptBatch.id.in_(settled_ids),
                )
            )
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
            meta = (
                ovf_meta.get(order.source_document_id)
                if order.source_document_id is not None
                else None
            ) or {}
            payables.append(
                GrnPayable(
                    receipt_batch_id=batch.id,
                    order_id=order.id,
                    company_id=order.company_id,
                    # Excel / PO blanks stay blank — never fall back to document_number.
                    po_number=(order.company_po_number or "").strip(),
                    grn_number=batch.grn_number,
                    grn_date=grn_date,
                    vendor_id=order.vendor_id,
                    vendor_name=vendor_names.get(order.vendor_id, ""),
                    vendor_invoice_number=batch.vendor_invoice_number,
                    vendor_invoice_date=getattr(batch, "vendor_invoice_date", None),
                    payment_terms=(order.payment_terms or "").strip() or None,
                    payment_term_days=term_days,
                    sales_employee_name=(
                        str(meta.get("owner_name") or "").strip()
                        or (
                            str(
                                _parse_import_meta(order.vendor_response_remark).get("sales")
                                or ""
                            ).strip()
                            if order.source_module == "finance"
                            and order.source_document_type == "excel_import"
                            else ""
                        )
                        or None
                    ),
                    # Only explicit entity on the PO / Excel — never infer from PO number.
                    entity_code=((order.entity_code or "").strip().upper() or None),
                    amount=(
                        _dec(batch.vendor_invoice_subtotal)
                        if batch.vendor_invoice_subtotal is not None
                        and _dec(batch.vendor_invoice_subtotal) > 0
                        else amounts.get(batch.id, Decimal("0"))
                    ),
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
        # Ensure completed Invoice Generation tasks have AR rows with billed_amount.
        if delivery_ids is None:
            CustomerDeliveryService(self._db).ensure_from_completed_invoices(
                ctx, company_id=company_id
            )

        stmt = (
            select(ProcCustomerDelivery)
            .where(
                ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                ProcCustomerDelivery.is_deleted.is_(False),
                ProcCustomerDelivery.status.in_(("delivered", "invoiced")),
            )
            .order_by(
                ProcCustomerDelivery.invoice_date.desc().nullslast(),
                ProcCustomerDelivery.delivered_on.desc().nullslast(),
            )
        )
        if company_id is not None:
            stmt = stmt.where(ProcCustomerDelivery.company_id == company_id)
        if delivery_ids is not None:
            stmt = stmt.where(ProcCustomerDelivery.id.in_(delivery_ids))
        deliveries = list(self._db.scalars(stmt).all())
        if not deliveries:
            return []

        # Delivery Status rows carry delivered_on; Invoice Generation rows usually do not.
        # Capture dates before we collapse duplicates onto the invoice-batch AR row.
        delivered_on_by_invoice: dict[tuple[UUID | None, str], date] = {}
        delivered_on_by_order: dict[UUID, date] = {}
        delivered_on_by_po: dict[str, date] = {}
        for d in deliveries:
            if d.delivered_on is None:
                continue
            inv = (d.invoice_number or "").strip().lower()
            if inv:
                delivered_on_by_invoice[(d.order_header_id, inv)] = d.delivered_on
            if d.order_header_id is not None:
                delivered_on_by_order[d.order_header_id] = d.delivered_on
            po = (d.purchase_order_number or "").strip().lower()
            if po:
                delivered_on_by_po[po] = d.delivered_on

        # Prefer the Invoice Generation row when Delivery Status also synced the same invoice.
        invoice_keys = {
            (
                d.order_header_id,
                (d.invoice_number or "").strip().lower(),
            )
            for d in deliveries
            if d.challan_id.startswith(INVOICE_BATCH_CHALLAN_PREFIX)
            and (d.invoice_number or "").strip()
        }
        if invoice_keys:
            deliveries = [
                d
                for d in deliveries
                if d.challan_id.startswith(INVOICE_BATCH_CHALLAN_PREFIX)
                or (
                    d.order_header_id,
                    (d.invoice_number or "").strip().lower(),
                )
                not in invoice_keys
            ]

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

        invoice_amounts = self._completed_invoice_amounts(ctx, order_ids)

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
            import_meta = _parse_import_meta(delivery.grn_summary)
            terms = int(meta.get("customer_payment_days") or 0)
            if terms <= 0:
                terms = int(import_meta.get("terms_days") or 0)

            inv_number = (delivery.invoice_number or "").strip().lower()
            company_po_raw = (delivery.purchase_order_number or "").strip()
            delivered_on = delivery.delivered_on
            if delivered_on is None:
                delivered_on = (
                    delivered_on_by_invoice.get((delivery.order_header_id, inv_number))
                    or (
                        delivered_on_by_order.get(delivery.order_header_id)
                        if delivery.order_header_id is not None
                        else None
                    )
                    or delivered_on_by_po.get(company_po_raw.lower())
                )
                if delivered_on is not None:
                    # Heal the invoice-batch AR row so Delivered on survives refresh.
                    delivery.delivered_on = delivered_on
                    delivery.updated_by = ctx.user_id

            reference = delivery.invoice_date or delivered_on
            if reference is None:
                # Excel rows with a blank invoice date must still list (shown as "-");
                # the record date is only an internal sort / as-of anchor.
                created_at = getattr(delivery, "created_at", None)
                reference = _as_ist_date(created_at) if created_at is not None else None
            if reference is None:
                continue

            amount: Decimal | None = None
            billed = getattr(delivery, "billed_amount", None)
            if billed is not None and _dec(billed) > 0:
                amount = _dec(billed).quantize(Decimal("0.01"))
            else:
                # Fall back to the amount Accounts entered on Invoice Generation.
                inv_key = (
                    delivery.order_header_id,
                    (delivery.invoice_number or "").strip().lower(),
                )
                task_amount = invoice_amounts.get(inv_key)
                if task_amount is None and (delivery.invoice_number or "").strip():
                    task_amount = invoice_amounts.get(
                        (None, (delivery.invoice_number or "").strip().lower())
                    )
                if task_amount is not None and task_amount > 0:
                    amount = task_amount.quantize(Decimal("0.01"))
                    if delivery.billed_amount is None:
                        delivery.billed_amount = amount
                        delivery.updated_by = ctx.user_id
                elif ovf_id is not None:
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
                            sole_delivery=deliveries_per_order.get(delivery.order_header_id, 0)
                            == 1,
                        )

            # Company PO blanks stay blank — never fall back to document_number.
            company_po = (
                (order.company_po_number or "").strip()
                if order is not None
                else company_po_raw
            )
            if not company_po:
                company_po = company_po_raw
            # Customer PO and company PO are separate — do not copy one into the other.
            customer_po = (
                str(meta.get("po_number") or "").strip()
                or str(import_meta.get("customer_po") or "").strip()
            )
            sales_name = (
                str(meta.get("owner_name") or "").strip()
                or str(import_meta.get("sales") or "").strip()
                or None
            )
            # Only explicit entity from PO / Excel meta — never infer from PO number.
            entity = (
                ((order.entity_code or "").strip().upper() if order is not None else None)
                or str(import_meta.get("entity") or "").strip().upper()
                or None
            )
            receivables.append(
                DeliveredReceivable(
                    delivery_id=delivery.id,
                    challan_id=delivery.challan_id,
                    order_id=delivery.order_header_id,
                    company_id=delivery.company_id,
                    customer_po_number=customer_po,
                    company_po_number=company_po,
                    grn_summary=delivery.grn_summary,
                    customer_name=str(meta.get("customer_name") or delivery.customer_name or ""),
                    sales_employee_name=sales_name,
                    entity_code=entity or None,
                    invoice_number=delivery.invoice_number,
                    invoice_date=delivery.invoice_date,
                    reference_date=reference,
                    delivered_on=delivered_on,
                    payment_term_days=terms if terms > 0 else None,
                    amount=amount,
                    currency_code="INR",
                )
            )
        self._db.flush()
        return receivables

    def _completed_invoice_amounts(
        self,
        ctx: TenantContext,
        order_ids: set[UUID],
    ) -> dict[tuple[UUID | None, str], Decimal]:
        """Map (order_id, invoice_number) → invoice amount from completed generation tasks."""
        stmt = select(ProcInvoiceGenerationTask).where(
            ProcInvoiceGenerationTask.tenant_id == ctx.tenant_id,
            ProcInvoiceGenerationTask.is_deleted.is_(False),
            ProcInvoiceGenerationTask.status == "completed",
            ProcInvoiceGenerationTask.invoice_number.is_not(None),
            ProcInvoiceGenerationTask.invoice_amount.is_not(None),
        )
        if order_ids:
            stmt = stmt.where(ProcInvoiceGenerationTask.order_header_id.in_(order_ids))
        out: dict[tuple[UUID | None, str], Decimal] = {}
        for task in self._db.scalars(stmt).all():
            number = (task.invoice_number or "").strip().lower()
            amount = _dec(task.invoice_amount)
            if not number or amount <= 0:
                continue
            out[(task.order_header_id, number)] = amount
            # Secondary key when delivery lost its order link.
            out.setdefault((None, number), amount)
        return out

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
