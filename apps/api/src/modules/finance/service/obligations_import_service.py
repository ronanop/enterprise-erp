"""Excel import for Accounts Receivable / Payable opening rows."""

from __future__ import annotations

import hashlib
import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from modules.finance.service.finance_scope_validator import FinanceScopeValidator
from modules.finance.service.obligations_service import ObligationsService
from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.models.party import MasterVendor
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
from modules.procurement.service.finance_obligations_feed import GrnPayable
from modules.procurement.service.obligation_settlement_service import (
    ObligationSettlementService,
    SettlementProof,
)

# Tag synthetic PO/GRN rows created from Finance Excel import (reset soft-deletes these).
_IMPORT_SOURCE_MODULE = "finance"
_IMPORT_SOURCE_DOC = "excel_import"


# Excel-facing codes stored on import meta / shown on AR-AP: CDT, CDTMH, CTT.
_ENTITY_BY_LABEL = {
    "cache digitech pvt. ltd.": "CDT",
    "cache digitech pvt. ltd": "CDT",
    "cache digitech pvt ltd": "CDT",
    "cache digitech private limited": "CDT",
    "cache digitech pvt. limited": "CDT",
    "cache digitech": "CDT",
    "cdt": "CDT",
    "cdpl": "CDT",
    "cache technologies": "CTT",
    "cache technology": "CTT",
    "cache technologies & infotech": "CTT",
    "cache technologies and infotech": "CTT",
    "ct": "CTT",
    "ctt": "CTT",
    "cache digitech pvt. ltd. - mumbai": "CDTMH",
    "cache digitech pvt. ltd mumbai": "CDTMH",
    "cache digitech pvt ltd mumbai": "CDTMH",
    "cache digitech private limited - mumbai": "CDTMH",
    "cache digitech private limited mumbai": "CDTMH",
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
    """Return Excel-facing entity code: CDT / CDTMH / CTT.

    Blank Excel → None (stays blank). Non-blank labels are mapped; Mumbai / Maharashtra
    checked before Digitech so combined names do not collapse into CDT.
    """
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
        "CDPL": "CDT",
    }
    if upper in aliases:
        return aliases[upper]
    lower = text.lower()
    # Order matters: Mumbai/MH before Digitech.
    if (
        lower in ("cmt", "cdtmh")
        or "mumbai" in lower
        or "maharashtra" in lower
        or "maharahstra" in lower
    ):
        return "CDTMH"
    if lower in ("ct", "ctt") or "technolog" in lower or "infotech" in lower:
        return "CTT"
    if "digitech" in lower or "cdt" in lower:
        return "CDT"
    # Excel had a value we do not recognise — keep a short upper token so the
    # column is not blank (still Excel-sourced, not invented).
    return upper[:20] if upper else None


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
        row_offset: int = 0,
        seen_keys: list[str] | None = None,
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
        seen_challans: set[str] = set(seen_keys or [])
        already_settled = {
            row.obligation_id
            for row in self._settlements.list_records(
                ctx, "receivable", company_id=company_id
            )
        }

        for index, raw_row in enumerate(rows, start=2 + row_offset):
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
            entity = _entity_code(
                _cell(
                    raw,
                    "company_entity",
                    "entity",
                    "entity_code",
                    "entity_name",
                    "company_entity_code",
                )
            )
            sales = _cell(raw, "sales_employee", "ovf_owner")

            # Skip only fully empty spreadsheet rows. Never drop a line because the
            # invoice number / date / amount is blank or the name reads "Cancelled" —
            # blanks stay blank and render as "-" in Finance.
            if not any(
                [
                    customer,
                    invoice_number,
                    company_po,
                    customer_po,
                    sales,
                    entity,
                    amount is not None,
                    invoice_date is not None,
                    received > 0,
                    tds > 0,
                ]
            ):
                continue
            if amount is not None and amount <= 0:
                amount = None

            delivery = None
            try:
                # Keep the AR row even if opening receipt fails — never drop Excel lines.
                with self._db.begin_nested():
                    order = self._find_order(ctx, company_po) if company_po else None
                    challan = _stable_challan(company_po or "", invoice_number, customer)
                    # Blank-key rows and duplicate lines in the same sheet each stay their
                    # own AR row (keyed by sheet row) instead of collapsing together.
                    if not (company_po or invoice_number or customer) or challan in seen_challans:
                        challan = _stable_challan(
                            company_po or "", invoice_number, customer, f"row{index}"
                        )
                    seen_challans.add(challan)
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
                        # Excel-only: never invent company PO / customer from other fields.
                        purchase_order_number=(company_po or "")[:100],
                        grn_summary=grn_summary,
                        customer_name=customer
                        or (existing.customer_name if existing is not None else ""),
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
                            settled_on=invoice_date or date.today(),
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
            "seen_keys": sorted(seen_challans),
        }

    def import_payables(
        self,
        ctx: TenantContext,
        rows: list[dict],
        *,
        company_id: UUID | None = None,
        row_offset: int = 0,
    ) -> dict:
        if not rows:
            raise ValidationException("No rows to import")
        company_id = company_id or ctx.company_id
        if company_id is None:
            raise ValidationException("Company is required to import payables")
        if ctx.branch_id is None:
            raise ValidationException("Branch is required to import payables")
        self._scope.validate_company_access(ctx, company_id)

        created = 0
        settled = 0
        skipped = 0
        errors: list[str] = []
        # Never merge Excel lines (same PO / invoice / GRN). Each sheet row is its own
        # opening payable, keyed by row_index so re-import updates that same line only.
        already_settled = {
            row.obligation_id
            for row in self._settlements.list_records(
                ctx, "payable", company_id=company_id
            )
        }

        for index, raw_row in enumerate(rows, start=2 + row_offset):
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
            entity = _entity_code(
                _cell(
                    raw,
                    "company_entity",
                    "entity",
                    "entity_code",
                    "entity_name",
                    "company_entity_code",
                )
            )
            vendor_name = _cell(raw, "vendor_name", "vendor")
            # Sales employee / pending are accepted for template parity with the AP
            # table. Pending is informational (recomputed on screen from invoice − paid − TDS).
            sales = _cell(raw, "sales_employee", "ovf_owner")
            _ = _cell(raw, "pending", "outstanding", "balance")

            # Skip only totally empty spreadsheet rows (not "missing keys" rows).
            if not any(
                [
                    company_po,
                    grn,
                    vendor_invoice,
                    vendor_name,
                    sales,
                    entity,
                    invoice_amount is not None,
                    paid > 0,
                    tds > 0,
                ]
            ):
                skipped += 1
                continue

            # Never drop an Excel line for a blank / zero amount: keep the row with 0
            # (shown as "-" in the UI) so the sheet and Finance row counts match.
            if invoice_amount is None or invoice_amount < 0:
                invoice_amount = Decimal("0")

            try:
                with self._db.begin_nested():
                    item = self._ensure_opening_payable(
                        ctx,
                        company_id=company_id,
                        company_po=company_po,
                        grn=grn,
                        vendor_invoice=vendor_invoice,
                        vendor_invoice_date=vendor_invoice_date,
                        invoice_amount=invoice_amount,
                        vendor_name=vendor_name,
                        terms_days=terms_days,
                        entity=entity,
                        row_index=index,
                        sales=sales,
                    )
                created += 1
            except Exception as exc:  # noqa: BLE001
                errors.append(
                    f"Row {index}: could not create opening payable for "
                    f"{company_po or grn or vendor_invoice or vendor_name} ({_short_err(exc)})"
                )
                continue

            batch = self._db.get(ProcOrderReceiptBatch, item.receipt_batch_id)
            if batch is not None:
                # Excel blanks clear overlays — do not keep prior invented values.
                batch.vendor_invoice_number = vendor_invoice[:80] if vendor_invoice else None
                batch.vendor_invoice_date = vendor_invoice_date
                batch.vendor_invoice_subtotal = invoice_amount
                batch.updated_by = ctx.user_id

            order = self._db.get(ProcOrderHeader, item.order_id)
            if order is not None and not order.is_deleted:
                order.payment_terms = (
                    f"{terms_days} days" if terms_days is not None else None
                )
                order.entity_code = _order_entity_code(entity)
                order.company_po_number = company_po[:50] if company_po else None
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
                                        f"Opening payable import for row {index}\n"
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
                    errors.append(
                        f"Row {index}: payable created, but opening payment failed "
                        f"({_short_err(exc)})"
                    )

        self._db.flush()
        return {
            "matched": 0,
            "created": created,
            "settlements": settled,
            "skipped": skipped,
            "errors": errors,
            "imported": created,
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
        import_order_filters = [
            ProcOrderHeader.tenant_id == ctx.tenant_id,
            ProcOrderHeader.is_deleted.is_(False),
            ProcOrderHeader.source_module == _IMPORT_SOURCE_MODULE,
            ProcOrderHeader.source_document_type == _IMPORT_SOURCE_DOC,
        ]
        if company_ids is not None:
            settlement_filters.append(ProcObligationSettlement.company_id.in_(company_ids))
            batch_filters.append(ProcOrderReceiptBatch.company_id.in_(company_ids))
            import_order_filters.append(ProcOrderHeader.company_id.in_(company_ids))

        settlements = list(
            self._db.scalars(select(ProcObligationSettlement).where(*settlement_filters)).all()
        )
        for row in settlements:
            row.is_deleted = True
            row.updated_by = ctx.user_id

        import_orders = list(
            self._db.scalars(select(ProcOrderHeader).where(*import_order_filters)).all()
        )
        import_order_ids = {order.id for order in import_orders}
        for order in import_orders:
            order.is_deleted = True
            order.updated_by = ctx.user_id

        batches = list(self._db.scalars(select(ProcOrderReceiptBatch).where(*batch_filters)).all())
        cleared_batches = 0
        for batch in batches:
            if batch.order_header_id in import_order_ids:
                batch.is_deleted = True
                batch.updated_by = ctx.user_id
                cleared_batches += 1
                continue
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
            "deleted_import_orders": len(import_orders),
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

    def _ensure_opening_payable(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        company_po: str,
        grn: str,
        vendor_invoice: str,
        vendor_invoice_date: date | None,
        invoice_amount: Decimal,
        vendor_name: str,
        terms_days: int | None,
        entity: str | None,
        row_index: int,
        sales: str = "",
    ) -> GrnPayable:
        """Create a synthetic received PO + GRN so opening Excel AP rows appear in Finance.

        Excel blanks stay blank on the finance row. Only technical keys required by the DB
        (document_number / grn_number) use an opaque IMP-* digest — never copied into
        company PO, invoice, vendor, or entity columns.

        ``row_index`` (Excel sheet row number) keeps duplicate PO/invoice lines as
        separate payables instead of collapsing them onto one GRN.
        """
        assert ctx.branch_id is not None
        po_only = (company_po or "").strip()[:50] or None
        invoice_only = (vendor_invoice or "").strip()[:80] or None
        grn_only = (grn or "").strip()[:80] or None
        digest = hashlib.sha1(
            f"{company_id}|row:{row_index}|{po_only or ''}|{invoice_only or ''}|{grn_only or ''}|{invoice_amount}".encode(
                "utf-8"
            )
        ).hexdigest()[:12]
        document_number = f"IMP-{digest}"[:50]
        # Excel sales employee rides on the synthetic order (read back by the AP feed).
        sales_clean = (sales or "").strip()
        sales_meta = f"excel-import|sales={sales_clean}"[:1000] if sales_clean else None
        # Opaque GRN when Excel has none — not shown as company PO / invoice.
        grn_key = grn_only or f"IMP/{digest}"
        anchor_date = vendor_invoice_date or date.today()
        receipt_at = datetime(
            anchor_date.year,
            anchor_date.month,
            anchor_date.day,
            12,
            0,
            0,
            tzinfo=timezone.utc,
        )

        # Include soft-deleted rows: uk_proc_oh_company_number ignores is_deleted, so a
        # prior reset must be revived instead of inserting a duplicate document number.
        existing = self._db.scalars(
            select(ProcOrderHeader)
            .where(
                ProcOrderHeader.tenant_id == ctx.tenant_id,
                ProcOrderHeader.company_id == company_id,
                ProcOrderHeader.source_module == _IMPORT_SOURCE_MODULE,
                ProcOrderHeader.source_document_type == _IMPORT_SOURCE_DOC,
                ProcOrderHeader.document_number == document_number,
            )
            .order_by(
                ProcOrderHeader.is_deleted.asc(),
                ProcOrderHeader.created_at.desc(),
            )
        ).first()

        vendor = self._resolve_vendor(
            ctx, company_id=company_id, vendor_name=vendor_name
        )

        if existing is not None:
            order = existing
            if order.is_deleted:
                order.is_deleted = False
                order.status = "received"
            order.vendor_response_remark = sales_meta
            order.subtotal_amount = float(invoice_amount)
            order.total_amount = float(invoice_amount)
            order.received_amount = float(invoice_amount)
            order.invoiced_amount = float(invoice_amount)
            order.company_po_number = po_only
            order.entity_code = _order_entity_code(entity)
            order.payment_terms = (
                f"{terms_days} days" if terms_days is not None else None
            )
            order.vendor_id = vendor.id
            order.updated_by = ctx.user_id
            batch = self._db.scalars(
                select(ProcOrderReceiptBatch)
                .where(ProcOrderReceiptBatch.order_header_id == order.id)
                .order_by(
                    ProcOrderReceiptBatch.is_deleted.asc(),
                    ProcOrderReceiptBatch.sequence.desc(),
                )
            ).first()
            if batch is not None and batch.is_deleted:
                batch.is_deleted = False
                batch.reversal_status = "posted"
            if batch is None:
                batch = self._new_import_batch(
                    ctx,
                    company_id=company_id,
                    order=order,
                    grn_number=grn_key,
                    receipt_at=receipt_at,
                    vendor_invoice=invoice_only,
                    vendor_invoice_date=vendor_invoice_date,
                    invoice_amount=invoice_amount,
                )
                self._db.add(batch)
                self._db.flush()
            else:
                batch.grn_number = grn_key
                batch.receipt_at = receipt_at
                batch.vendor_invoice_number = invoice_only
                batch.vendor_invoice_date = vendor_invoice_date
                batch.vendor_invoice_subtotal = invoice_amount
                batch.updated_by = ctx.user_id
                self._db.flush()
        else:
            order = ProcOrderHeader(
                id=uuid4(),
                document_number=document_number,
                document_date=anchor_date,
                vendor_id=vendor.id,
                currency_code="INR",
                exchange_rate=1,
                subtotal_amount=float(invoice_amount),
                discount_amount=0,
                tax_amount=0,
                total_amount=float(invoice_amount),
                received_amount=float(invoice_amount),
                invoiced_amount=float(invoice_amount),
                status="received",
                company_po_number=po_only,
                entity_code=_order_entity_code(entity),
                payment_terms=(f"{terms_days} days" if terms_days is not None else None),
                vendor_response_remark=sales_meta,
                source_module=_IMPORT_SOURCE_MODULE,
                source_document_type=_IMPORT_SOURCE_DOC,
                order_kind="product",
                negotiation_status="not_required",
                vendor_response_status="accepted",
                grn_sequence=1,
                current_grn_number=grn_key,
                tenant_id=ctx.tenant_id,
                company_id=company_id,
                branch_id=ctx.branch_id,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
            self._db.add(order)
            self._db.flush()
            batch = self._new_import_batch(
                ctx,
                company_id=company_id,
                order=order,
                grn_number=grn_key,
                receipt_at=receipt_at,
                vendor_invoice=invoice_only,
                vendor_invoice_date=vendor_invoice_date,
                invoice_amount=invoice_amount,
            )
            self._db.add(batch)
            self._db.flush()
            order.current_receipt_batch_id = batch.id
            order.current_receipt_batch_at = receipt_at

        display_vendor = (vendor_name or "").strip() or (vendor.vendor_name or "").strip()
        return GrnPayable(
            receipt_batch_id=batch.id,
            order_id=order.id,
            company_id=company_id,
            po_number=po_only or "",
            grn_number=batch.grn_number,
            grn_date=anchor_date,
            vendor_id=vendor.id,
            vendor_name=display_vendor,
            vendor_invoice_number=batch.vendor_invoice_number,
            vendor_invoice_date=batch.vendor_invoice_date,
            payment_terms=order.payment_terms,
            payment_term_days=terms_days,
            sales_employee_name=None,
            entity_code=order.entity_code,
            amount=invoice_amount,
            currency_code=order.currency_code or "INR",
            exchange_rate=Decimal("1"),
        )

    def _new_import_batch(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        order: ProcOrderHeader,
        grn_number: str,
        receipt_at: datetime,
        vendor_invoice: str | None,
        vendor_invoice_date: date | None,
        invoice_amount: Decimal,
    ) -> ProcOrderReceiptBatch:
        assert ctx.branch_id is not None
        return ProcOrderReceiptBatch(
            id=uuid4(),
            order_header_id=order.id,
            sequence=1,
            grn_number=grn_number,
            receipt_at=receipt_at,
            vendor_invoice_number=(vendor_invoice[:80] if vendor_invoice else None),
            vendor_invoice_date=vendor_invoice_date,
            vendor_invoice_subtotal=invoice_amount,
            reversal_status="posted",
            tenant_id=ctx.tenant_id,
            company_id=company_id,
            branch_id=ctx.branch_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )

    def _resolve_vendor(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        vendor_name: str,
    ) -> MasterVendor:
        assert ctx.branch_id is not None
        # Blank Excel vendor → blank name (no "Imported vendor" label).
        name = (vendor_name or "").strip()
        existing = self._db.scalars(
            select(MasterVendor)
            .where(
                MasterVendor.tenant_id == ctx.tenant_id,
                MasterVendor.company_id == company_id,
                MasterVendor.is_deleted.is_(False),
                func.lower(MasterVendor.vendor_name) == name.lower(),
            )
            .order_by(MasterVendor.created_at.desc())
        ).first()
        if existing is not None:
            return existing

        digest = hashlib.sha1(
            f"{company_id}|{(name or '').lower()}".encode("utf-8")
        ).hexdigest()[:8]
        code = f"IMP-{digest}"[:50]
        # uk_master_vendor_company_code ignores is_deleted — revive instead of re-inserting.
        by_code = self._db.scalars(
            select(MasterVendor).where(
                MasterVendor.company_id == company_id,
                MasterVendor.vendor_code == code,
            )
        ).first()
        if by_code is not None:
            if by_code.is_deleted:
                by_code.is_deleted = False
                by_code.status = "active"
                by_code.vendor_name = (name or "")[:255]
                by_code.updated_by = ctx.user_id
                self._db.flush()
            return by_code

        vendor = MasterVendor(
            id=uuid4(),
            vendor_code=code,
            vendor_name=(name or "")[:255],
            vendor_type="domestic",
            status="active",
            tenant_id=ctx.tenant_id,
            company_id=company_id,
            branch_id=ctx.branch_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
        )
        self._db.add(vendor)
        self._db.flush()
        return vendor
