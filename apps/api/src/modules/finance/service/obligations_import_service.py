"""Excel import for Accounts Receivable / Payable opening rows."""

from __future__ import annotations

import hashlib
import re
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from modules.finance.service.finance_scope_validator import FinanceScopeValidator
from modules.finance.service.obligations_service import ObligationsService
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.obligation_settlement import (
    KIND_PAYABLE,
    KIND_RECEIVABLE,
    ProcObligationSettlement,
)
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.models.receipt_batch import ProcOrderReceiptBatch
from modules.procurement.service.customer_delivery_service import (
    STATUS_INVOICED,
    CustomerDeliveryService,
)
from modules.procurement.service.obligation_settlement_service import (
    ObligationSettlementService,
    SettlementProof,
)


# Excel-facing codes stored on import meta / shown on AR-AP: CDT, CDTMH, CTT.
_ENTITY_BY_LABEL = {
    "cache digitech pvt. ltd.": "CDT",
    "cache digitech pvt. ltd": "CDT",
    "cache digitech pvt ltd": "CDT",
    "cache digitech": "CDT",
    "cdt": "CDT",
    "cache technologies": "CTT",
    "cache technology": "CTT",
    "ct": "CTT",
    "ctt": "CTT",
    "cache digitech pvt. ltd. - mumbai": "CDTMH",
    "cache digitech pvt. ltd mumbai": "CDTMH",
    "cache digitech mumbai": "CDTMH",
    "cache digitech maharashtra": "CDTMH",
    "cache digitech maharahstra": "CDTMH",  # common misspelling from sheets
    "cmt": "CDTMH",
    "cdtmh": "CDTMH",
}

# Create-PO / order.entity_code still uses CDT / CT / CMT.
_ENTITY_TO_ORDER_CODE = {
    "CDT": "CDT",
    "CTT": "CT",
    "CT": "CT",
    "CDTMH": "CMT",
    "CMT": "CMT",
}


def _cell(row: dict[str, str], *keys: str) -> str:
    for key in keys:
        value = (row.get(key) or "").strip()
        if value:
            return value
    return ""


def _parse_date(raw: str) -> date | None:
    text = (raw or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    try:
        serial = int(float(text))
        if serial > 20000:
            return date(1899, 12, 30) + timedelta(days=serial)
    except (TypeError, ValueError):
        pass
    return None


def _parse_money(raw: str) -> Decimal | None:
    text = re.sub(r"[₹,\s]", "", (raw or "").strip())
    if not text:
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _parse_days(raw: str) -> int | None:
    text = (raw or "").strip().lower()
    if not text:
        return None
    match = re.search(r"(\d+)", text)
    if not match:
        return None
    days = int(match.group(1))
    return days if 0 <= days <= 365 else None


def _entity_code(raw: str) -> str | None:
    """Return Excel-facing entity code: CDT / CDTMH / CTT."""
    text = (raw or "").strip()
    if not text:
        return None
    code = _ENTITY_BY_LABEL.get(text.lower())
    if code:
        return code
    upper = text.upper().replace(" ", "")
    aliases = {
        "CDT": "CDT",
        "CT": "CTT",
        "CTT": "CTT",
        "CMT": "CDTMH",
        "CDTMH": "CDTMH",
    }
    return aliases.get(upper)


def _order_entity_code(excel_code: str | None) -> str | None:
    if not excel_code:
        return None
    return _ENTITY_TO_ORDER_CODE.get(excel_code.upper(), excel_code.upper())


def _stable_challan(*parts: str) -> str:
    digest = hashlib.sha1(
        "|".join(p.strip().lower() for p in parts if p).encode("utf-8")
    ).hexdigest()[:16]
    return f"import:{digest}"


def _normalize_headers(row: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for key, value in row.items():
        norm = re.sub(r"[^a-z0-9]+", "_", str(key or "").strip().lower()).strip("_")
        out[norm] = "" if value is None else str(value).strip()
    return out


def _short_err(exc: BaseException) -> str:
    """Keep import error list readable (no multi-line SQL dumps)."""
    text = str(exc).strip() or exc.__class__.__name__
    first = text.splitlines()[0].strip()
    if "CheckViolation" in first or "check constraint" in first.lower():
        return "database check failed while saving settlement proof"
    if len(first) > 180:
        return first[:177] + "..."
    return first


class ObligationsImportService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = FinanceScopeValidator(db)
        self._deliveries = CustomerDeliveryService(db)
        self._settlements = ObligationSettlementService(db)
        self._obligations = ObligationsService(db)

    def import_receivables(
        self,
        ctx: TenantContext,
        rows: list[dict],
        *,
        company_id: UUID | None = None,
    ) -> dict:
        if not rows:
            raise ValidationException("No rows to import")
        company_id = company_id or ctx.company_id
        if company_id is None or ctx.branch_id is None:
            raise ValidationException("Company and branch are required to import receivables")
        self._scope.validate_company_access(ctx, company_id)

        created = 0
        updated = 0
        settled = 0
        errors: list[str] = []
        already_settled = {
            row.obligation_id
            for row in self._settlements.list_records(
                ctx, "receivable", company_id=company_id
            )
        }

        for index, raw_row in enumerate(rows, start=2):
            raw = _normalize_headers(raw_row)
            customer = _cell(raw, "customer_name", "customer")
            invoice_number = _cell(raw, "invoice_number")
            company_po = _cell(raw, "company_po_number", "company_po")
            customer_po = _cell(raw, "customer_po_number", "customer_po")
            invoice_date = _parse_date(_cell(raw, "invoice_date"))
            amount = _parse_money(_cell(raw, "invoice_amount", "amount"))
            received = _parse_money(_cell(raw, "received", "amount_received")) or Decimal("0")
            tds = _parse_money(_cell(raw, "tds", "tds_amount")) or Decimal("0")
            terms_days = _parse_days(_cell(raw, "payment_terms", "terms_days"))
            entity = _entity_code(_cell(raw, "company_entity", "entity", "entity_code"))
            sales = _cell(raw, "sales_employee", "ovf_owner")

            if not customer and not invoice_number and not company_po:
                continue
            if not invoice_number:
                errors.append(f"Row {index}: invoice number is required")
                continue
            if invoice_date is None:
                errors.append(f"Row {index}: invoice date is required (YYYY-MM-DD)")
                continue
            if amount is None or amount <= 0:
                errors.append(f"Row {index}: invoice amount must be greater than zero")
                continue

            delivery = None
            try:
                # Keep the AR row even if opening receipt fails — never drop Excel lines.
                with self._db.begin_nested():
                    order = self._find_order(ctx, company_po) if company_po else None
                    challan = _stable_challan(company_po or "", invoice_number, customer)
                    existing = self._db.scalars(
                        select(ProcCustomerDelivery)
                        .where(
                            ProcCustomerDelivery.tenant_id == ctx.tenant_id,
                            ProcCustomerDelivery.challan_id == challan,
                        )
                        .order_by(
                            ProcCustomerDelivery.is_deleted.asc(),
                            ProcCustomerDelivery.updated_at.desc(),
                        )
                    ).first()
                    was_new = existing is None or existing.is_deleted

                    meta_bits: list[str] = ["excel-import"]
                    if sales:
                        meta_bits.append(f"sales={sales}")
                    if terms_days is not None:
                        meta_bits.append(f"terms={terms_days}d")
                    if entity:
                        meta_bits.append(f"entity={entity}")
                    if customer_po:
                        meta_bits.append(f"customer_po={customer_po}")
                    grn_summary = "|".join(meta_bits)[:255]

                    delivery = self._deliveries.upsert(
                        ctx,
                        challan_id=challan,
                        delivered=False,
                        order_id=order.id if order is not None else None,
                        purchase_order_number=(
                            company_po
                            or (order.company_po_number if order is not None else "")
                            or ""
                        )[:100],
                        grn_summary=grn_summary,
                        customer_name=customer
                        or (
                            existing.customer_name
                            if existing is not None
                            else "Imported customer"
                        ),
                        quantity=None,
                        invoice_number=invoice_number,
                        invoice_date=invoice_date,
                        billed_amount=amount,
                        status=STATUS_INVOICED,
                    )
                    delivery.is_deleted = False
                    delivery.status = STATUS_INVOICED
                    delivery.invoice_number = invoice_number
                    delivery.invoice_date = invoice_date
                    delivery.billed_amount = amount
                    self._db.flush()

                    if was_new:
                        created += 1
                    else:
                        updated += 1
            except Exception as exc:  # noqa: BLE001
                errors.append(f"Row {index}: {_short_err(exc)}")
                continue

            if delivery is not None and delivery.id not in already_settled and (
                received > 0 or tds > 0
            ):
                try:
                    with self._db.begin_nested():
                        self._settlements.record(
                            ctx,
                            kind="receivable",
                            obligation_id=delivery.id,
                            amount=received if received > 0 else Decimal("0"),
                            settled_on=invoice_date,
                            reference="Excel import",
                            remarks="Imported opening receipt",
                            proofs=[
                                SettlementProof(
                                    file_name="import-opening-receipt.txt",
                                    content=(
                                        f"Opening receivable import for {invoice_number}\n"
                                        f"Cash={received} TDS={tds}\n"
                                    ).encode("utf-8"),
                                    content_type="text/plain",
                                )
                            ],
                            tds_amount=tds,
                            bank_code="ICICI-428",
                            skip_antivirus=True,
                        )
                    already_settled.add(delivery.id)
                    settled += 1
                except Exception as exc:  # noqa: BLE001
                    errors.append(
                        f"Row {index}: invoice saved, but opening receipt failed ({_short_err(exc)})"
                    )

        self._db.flush()
        return {
            "created": created,
            "updated": updated,
            "settlements": settled,
            "errors": errors,
            "imported": created + updated,
        }

    def import_payables(
        self,
        ctx: TenantContext,
        rows: list[dict],
        *,
        company_id: UUID | None = None,
    ) -> dict:
        if not rows:
            raise ValidationException("No rows to import")
        company_id = company_id or ctx.company_id
        if company_id is None:
            raise ValidationException("Company is required to import payables")
        self._scope.validate_company_access(ctx, company_id)

        matched = 0
        settled = 0
        errors: list[str] = []
        payables = self._obligations._feed.list_grn_payables(ctx, company_id)  # noqa: SLF001
        by_po = {(p.po_number or "").strip().lower(): p for p in payables}
        by_grn = {(p.grn_number or "").strip().lower(): p for p in payables}

        by_invoice = {
            (p.vendor_invoice_number or "").strip().lower(): p
            for p in payables
            if (p.vendor_invoice_number or "").strip()
        }
        already_settled = {
            row.obligation_id
            for row in self._settlements.list_records(
                ctx, "payable", company_id=company_id
            )
        }

        for index, raw_row in enumerate(rows, start=2):
            raw = _normalize_headers(raw_row)
            company_po = _cell(raw, "company_po_number", "company_po", "po_number")
            grn = _cell(raw, "grn_number")
            vendor_invoice = _cell(
                raw,
                "invoice_number",
                "vendor_invoice_number",
                "vendor_invoice",
            )
            vendor_invoice_date = _parse_date(
                _cell(raw, "invoice_date", "vendor_invoice_date")
            )
            invoice_amount = _parse_money(
                _cell(raw, "invoice_amount", "amount", "vendor_invoice_subtotal")
            )
            paid = _parse_money(
                _cell(raw, "paid_amount", "paid", "amount_paid")
            ) or Decimal("0")
            tds = _parse_money(_cell(raw, "tds", "tds_amount")) or Decimal("0")
            terms_days = _parse_days(_cell(raw, "payment_terms", "terms_days"))
            entity = _entity_code(_cell(raw, "company_entity", "entity", "entity_code"))
            # Vendor name / sales employee / pending are accepted for template parity
            # with the AP table; matching is by Company PO, GRN, or Invoice number.
            # Pending is informational (recomputed on screen from invoice − paid − TDS).
            _ = _cell(raw, "vendor_name", "vendor")
            _ = _cell(raw, "sales_employee", "ovf_owner")
            _ = _cell(raw, "pending", "outstanding", "balance")

            if not company_po and not grn and not vendor_invoice:
                continue

            item = by_grn.get(grn.lower()) if grn else None
            if item is None and company_po:
                item = by_po.get(company_po.lower())
            if item is None and vendor_invoice:
                item = by_invoice.get(vendor_invoice.lower())
            if item is None:
                errors.append(
                    f"Row {index}: no matching GRN payable for "
                    f"{company_po or grn or vendor_invoice}"
                )
                continue

            matched += 1
            batch = self._db.get(ProcOrderReceiptBatch, item.receipt_batch_id)
            if batch is not None:
                if vendor_invoice:
                    batch.vendor_invoice_number = vendor_invoice[:80]
                if vendor_invoice_date is not None:
                    batch.vendor_invoice_date = vendor_invoice_date
                if invoice_amount is not None and invoice_amount > 0:
                    batch.vendor_invoice_subtotal = invoice_amount
                batch.updated_by = ctx.user_id

            order = self._db.get(ProcOrderHeader, item.order_id)
            if order is not None and not order.is_deleted:
                if terms_days is not None:
                    order.payment_terms = f"{terms_days} days"
                    order.updated_by = ctx.user_id
                if entity:
                    order.entity_code = _order_entity_code(entity)
                    order.updated_by = ctx.user_id

            if item.receipt_batch_id not in already_settled and (paid > 0 or tds > 0):
                try:
                    with self._db.begin_nested():
                        self._settlements.record(
                            ctx,
                            kind="payable",
                            obligation_id=item.receipt_batch_id,
                            amount=paid if paid > 0 else Decimal("0"),
                            settled_on=vendor_invoice_date or item.grn_date,
                            reference="Excel import",
                            remarks="Imported opening payment",
                            proofs=[
                                SettlementProof(
                                    file_name="import-opening-payment.txt",
                                    content=(
                                        f"Opening payable import for {item.po_number}\n"
                                        f"Cash={paid} TDS={tds}\n"
                                    ).encode("utf-8"),
                                    content_type="text/plain",
                                )
                            ],
                            tds_amount=tds,
                            bank_code="ICICI-428",
                            skip_antivirus=True,
                        )
                    already_settled.add(item.receipt_batch_id)
                    settled += 1
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"Row {index}: could not record payment ({exc})")

        self._db.flush()
        return {
            "matched": matched,
            "settlements": settled,
            "errors": errors,
            "imported": matched,
        }

    def _reset_company_ids(
        self, ctx: TenantContext, company_id: UUID | None
    ) -> list[UUID] | None:
        """None => wipe every company in the tenant (module-wide finance scope)."""
        resolved = self._scope.resolve_list_company_id(ctx, company_id)
        if resolved is not None:
            self._scope.validate_company_access(ctx, resolved)
            return [resolved]
        return None

    def reset_all(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
    ) -> dict:
        """Wipe AR + AP finance overlays for a fresh Excel import."""
        ar = self.reset_receivables(ctx, company_id=company_id)
        ap = self.reset_payables(ctx, company_id=company_id)
        return {
            "deleted_deliveries": ar.get("deleted_deliveries", 0),
            "deleted_settlements": (
                int(ar.get("deleted_settlements", 0)) + int(ap.get("deleted_settlements", 0))
            ),
            "cleared_batches": ap.get("cleared_batches", 0),
        }

    def reset_receivables(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
    ) -> dict:
        """Soft-delete AR deliveries and receivable settlements so Excel can be re-imported."""
        company_ids = self._reset_company_ids(ctx, company_id)

        delivery_filters = [
            ProcCustomerDelivery.tenant_id == ctx.tenant_id,
            ProcCustomerDelivery.is_deleted.is_(False),
        ]
        settlement_filters = [
            ProcObligationSettlement.tenant_id == ctx.tenant_id,
            ProcObligationSettlement.kind == KIND_RECEIVABLE,
            ProcObligationSettlement.is_deleted.is_(False),
        ]
        if company_ids is not None:
            delivery_filters.append(ProcCustomerDelivery.company_id.in_(company_ids))
            settlement_filters.append(ProcObligationSettlement.company_id.in_(company_ids))

        deliveries = list(self._db.scalars(select(ProcCustomerDelivery).where(*delivery_filters)).all())
        for row in deliveries:
            row.is_deleted = True
            row.updated_by = ctx.user_id

        settlements = list(
            self._db.scalars(select(ProcObligationSettlement).where(*settlement_filters)).all()
        )
        for row in settlements:
            row.is_deleted = True
            row.updated_by = ctx.user_id

        self._db.flush()
        return {
            "deleted_deliveries": len(deliveries),
            "deleted_settlements": len(settlements),
        }

    def reset_payables(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
    ) -> dict:
        """Clear AP settlements and imported vendor-invoice fields for a clean re-import."""
        company_ids = self._reset_company_ids(ctx, company_id)

        settlement_filters = [
            ProcObligationSettlement.tenant_id == ctx.tenant_id,
            ProcObligationSettlement.kind == KIND_PAYABLE,
            ProcObligationSettlement.is_deleted.is_(False),
        ]
        batch_filters = [
            ProcOrderReceiptBatch.tenant_id == ctx.tenant_id,
            ProcOrderReceiptBatch.is_deleted.is_(False),
        ]
        if company_ids is not None:
            settlement_filters.append(ProcObligationSettlement.company_id.in_(company_ids))
            batch_filters.append(ProcOrderReceiptBatch.company_id.in_(company_ids))

        settlements = list(
            self._db.scalars(select(ProcObligationSettlement).where(*settlement_filters)).all()
        )
        for row in settlements:
            row.is_deleted = True
            row.updated_by = ctx.user_id

        batches = list(self._db.scalars(select(ProcOrderReceiptBatch).where(*batch_filters)).all())
        cleared_batches = 0
        for batch in batches:
            if (
                batch.vendor_invoice_number
                or batch.vendor_invoice_date is not None
                or batch.vendor_invoice_quantity is not None
                or batch.vendor_invoice_subtotal is not None
            ):
                batch.vendor_invoice_number = None
                batch.vendor_invoice_date = None
                batch.vendor_invoice_quantity = None
                batch.vendor_invoice_subtotal = None
                batch.updated_by = ctx.user_id
                cleared_batches += 1

        self._db.flush()
        return {
            "deleted_settlements": len(settlements),
            "cleared_batches": cleared_batches,
        }

    def _find_order(self, ctx: TenantContext, company_po: str) -> ProcOrderHeader | None:
        key = (company_po or "").strip()
        if not key:
            return None
        return self._db.scalars(
            select(ProcOrderHeader)
            .where(
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.is_deleted.is_(False),
                ProcOrderHeader.company_po_number == key,
            )
            .order_by(ProcOrderHeader.created_at.desc())
        ).first()
