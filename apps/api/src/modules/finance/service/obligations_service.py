"""Accounts payable / receivable obligations derived from procurement activity.

* Payable   = PO with a posted GRN; due date = GRN date + the PO's payment-terms days.
* Receivable = customer invoice (from Accounts invoice generation) or legacy Delivered row;
  due date = invoice/delivered date + the customer's payment-terms days.

The documents are computed on demand from the procurement feed. Payments and receipts
recorded by Finance (each with a proof document) are merged in, so every row carries how
much has been settled, what is outstanding and whether it is pending / partial / settled.
Cash + TDS together close a document.
"""

from __future__ import annotations

import calendar
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ConflictException, NotFoundException, ValidationException
from modules.finance.obligation_schemas import (
    MonthlyFlow,
    ObligationRowResponse,
    ObligationSideSummary,
    ObligationStatus,
    ObligationSummaryResponse,
    PartyDetailResponse,
    PartyKind,
    PartySummaryResponse,
    SettlementResponse,
    SettlementStatus,
)
from modules.finance.service.finance_scope_validator import FinanceScopeValidator
from modules.foundation.domain.value_objects import TenantContext
from modules.procurement.models.customer_delivery import ProcCustomerDelivery
from modules.procurement.models.order import ProcOrderHeader
from modules.procurement.models.receipt_batch import ProcOrderReceiptBatch
from modules.procurement.service.finance_obligations_feed import (
    DeliveredReceivable,
    FinanceObligationsFeed,
    GrnPayable,
    _parse_import_meta,
)
from modules.procurement.service.obligation_settlement_service import (
    ObligationSettlementService,
    SettlementProof,
    SettlementRecord,
)

# Tolerance for rounding when comparing a settlement with what is outstanding.
_EPSILON = Decimal("0.01")
_MONTHS_SHOWN = 6

_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")

KIND_PAYABLE = "payable"
KIND_RECEIVABLE = "receivable"

# Short codes shown on AR/AP (same as Excel). Internal Create-PO codes CT/CMT map here.
_ENTITY_DISPLAY_CODES = {
    "CDT": "CDT",
    "CT": "CTT",
    "CTT": "CTT",
    "CMT": "CDTMH",
    "CDTMH": "CDTMH",
    "CACHE DIGITECH PVT. LTD.": "CDT",
    "CACHE DIGITECH PVT. LTD": "CDT",
    "CACHE TECHNOLOGIES": "CTT",
    "CACHE TECHNOLOGY": "CTT",
    "CACHE DIGITECH MAHARASHTRA": "CDTMH",
    "CACHE DIGITECH PVT. LTD. - MUMBAI": "CDTMH",
}

# Business "today" follows India Standard Time.
_IST = timezone(timedelta(hours=5, minutes=30))


def _today() -> date:
    return datetime.now(_IST).date()


def _company_entity(entity_code: str | None) -> str | None:
    """Excel-style short code for the Company entity column (CDT / CDTMH / CTT)."""
    code = (entity_code or "").strip().upper()
    if not code:
        return None
    return _ENTITY_DISPLAY_CODES.get(code, _ENTITY_DISPLAY_CODES.get(code.replace("  ", " "), code))


def _month_end(value: date) -> date:
    return date(value.year, value.month, calendar.monthrange(value.year, value.month)[1])


def _open_status(due_date: date | None, today: date) -> ObligationStatus:
    """Four open buckets: overdue / upcoming (this month) / due_soon (later months)."""
    if due_date is None:
        return "upcoming"
    if due_date < today:
        return "overdue"
    if due_date <= _month_end(today):
        return "upcoming"
    return "due_soon"


def _row_status(
    *,
    kind: str,
    settlement_status: SettlementStatus,
    due_date: date | None,
    today: date,
) -> ObligationStatus:
    if settlement_status == "settled":
        return "paid" if kind == KIND_PAYABLE else "received"
    return _open_status(due_date, today)


def _due(reference: date, terms_days: int | None, today: date) -> tuple[date | None, int | None]:
    if terms_days is None:
        return None, None
    due_date = reference + timedelta(days=terms_days)
    return due_date, (due_date - today).days


def customer_key(name: str | None) -> str:
    """URL-safe key. Customers have no master record, so they are grouped by name."""
    return _NON_ALNUM_RE.sub("-", (name or "").lower()).strip("-") or "unknown-customer"


def _month_key(value: date) -> str:
    return f"{value.year:04d}-{value.month:02d}"


@dataclass(frozen=True)
class _Totals:
    amount: Decimal = Decimal("0")
    tds_amount: Decimal = Decimal("0")
    count: int = 0
    last_settled_on: date | None = None
    proof_document_names: tuple[str, ...] = ()
    bank_codes: tuple[str, ...] = ()

    @property
    def applied(self) -> Decimal:
        return self.amount + self.tds_amount


def _totals(records: list[SettlementRecord]) -> dict[UUID, _Totals]:
    out: dict[UUID, _Totals] = {}
    for record in records:
        current = out.get(record.obligation_id, _Totals())
        last = current.last_settled_on
        proof_name = (getattr(record, "document_file_name", None) or "").strip()
        proofs = current.proof_document_names
        if proof_name and proof_name not in proofs:
            proofs = (*proofs, proof_name)
        bank = (getattr(record, "bank_code", None) or "").strip()
        banks = current.bank_codes
        if bank and bank not in banks:
            banks = (*banks, bank)
        out[record.obligation_id] = _Totals(
            amount=current.amount + record.amount,
            tds_amount=current.tds_amount + getattr(record, "tds_amount", Decimal("0")),
            count=current.count + 1,
            last_settled_on=record.settled_on if last is None else max(last, record.settled_on),
            proof_document_names=proofs,
            bank_codes=banks,
        )
    return out


def _settlement_state(
    amount: Decimal | None, totals: _Totals
) -> tuple[SettlementStatus, Decimal | None]:
    """(status, outstanding) for a document value and cash+TDS applied against it."""
    if totals.count == 0:
        return "pending", amount
    if amount is None:
        # Value unknown: any recorded payment / receipt closes the document.
        return "settled", None
    outstanding = max(amount - totals.applied, Decimal("0"))
    if outstanding <= _EPSILON:
        return "settled", Decimal("0")
    return "partial", outstanding


def _f(value: Decimal | None) -> float | None:
    return None if value is None else float(round(value, 2))


class ObligationsService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = FinanceScopeValidator(db)
        self._feed = FinanceObligationsFeed(db)
        self._settlements = ObligationSettlementService(db)

    # -- documents ----------------------------------------------------------
    def list_payables(
        self, ctx: TenantContext, company_id: UUID | None = None, *, as_of: date | None = None
    ) -> list[ObligationRowResponse]:
        return self._payables(ctx, company_id, as_of or _today())[0]

    def list_receivables(
        self, ctx: TenantContext, company_id: UUID | None = None, *, as_of: date | None = None
    ) -> list[ObligationRowResponse]:
        return self._receivables(ctx, company_id, as_of or _today())[0]

    def list_all(
        self, ctx: TenantContext, company_id: UUID | None = None, *, as_of: date | None = None
    ) -> list[ObligationRowResponse]:
        return self._sorted(
            [
                *self.list_payables(ctx, company_id, as_of=as_of),
                *self.list_receivables(ctx, company_id, as_of=as_of),
            ]
        )

    def _payables(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        today: date,
        *,
        only_ids: list[UUID] | None = None,
        through: date | None = None,
    ) -> tuple[list[ObligationRowResponse], list[SettlementRecord]]:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        # UI list: only GRNs with vendor-invoice / payment overlays (so Reset can empty AP).
        # Settlement-by-id: include the batch even if overlays were cleared.
        items = self._feed.list_grn_payables(
            ctx,
            cid,
            receipt_batch_ids=only_ids,
            require_finance_document=only_ids is None,
        )
        as_of = through or today
        items = [
            item
            for item in items
            if (item.vendor_invoice_date or item.grn_date) <= as_of
        ]
        records = self._settlements.list_records(
            ctx, KIND_PAYABLE, company_id=cid, obligation_ids=only_ids
        )
        records = [row for row in records if row.settled_on <= as_of]
        totals = _totals(records)
        rows = [self._payable_row(item, today, totals.get(item.receipt_batch_id)) for item in items]
        return self._sorted(rows), records

    def _receivables(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        today: date,
        *,
        only_ids: list[UUID] | None = None,
        through: date | None = None,
    ) -> tuple[list[ObligationRowResponse], list[SettlementRecord]]:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        items = self._feed.list_delivered_receivables(ctx, cid, delivery_ids=only_ids)
        as_of = through or today
        items = [item for item in items if item.reference_date <= as_of]
        records = self._settlements.list_records(
            ctx, KIND_RECEIVABLE, company_id=cid, obligation_ids=only_ids
        )
        records = [row for row in records if row.settled_on <= as_of]
        totals = _totals(records)
        rows = [self._receivable_row(item, today, totals.get(item.delivery_id)) for item in items]
        return self._sorted(rows), records

    # -- summary / dashboard ------------------------------------------------
    @staticmethod
    def _resolve_dashboard_range(
        from_date: date | None, to_date: date | None
    ) -> tuple[date | None, date]:
        """Return (period_start|None, as_of). None start = all cash up to as_of."""
        if from_date is None and to_date is None:
            return None, _today()
        if from_date is None:
            return to_date, to_date  # type: ignore[return-value]
        if to_date is None:
            return from_date, _today()
        if from_date > to_date:
            return to_date, from_date
        return from_date, to_date

    @staticmethod
    def _period_cash(records: list[SettlementRecord], start: date | None, end: date) -> float:
        total = Decimal("0")
        for record in records:
            if start is not None and record.settled_on < start:
                continue
            if record.settled_on > end:
                continue
            total += record.amount * record.exchange_rate
        return float(round(total, 2))

    def summary(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        as_of: date | None = None,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> ObligationSummaryResponse:
        # Legacy `as_of` maps to the end of the dashboard window.
        period_start, today = self._resolve_dashboard_range(
            from_date, to_date or as_of
        )
        payable_rows, payable_records = self._payables(
            ctx, company_id, today, through=today
        )
        receivable_rows, receivable_records = self._receivables(
            ctx, company_id, today, through=today
        )
        payables = self._summarize(payable_rows)
        receivables = self._summarize(receivable_rows)
        # KPI Received / Paid = cash settled inside the selected window.
        payables.settled_amount = self._period_cash(payable_records, period_start, today)
        receivables.settled_amount = self._period_cash(
            receivable_records, period_start, today
        )
        return ObligationSummaryResponse(
            as_of=today,
            payables=payables,
            receivables=receivables,
            net_position=round(receivables.outstanding_amount - payables.outstanding_amount, 2),
            monthly=self._monthly(
                today,
                payable_records,
                receivable_records,
                from_date=period_start,
            ),
        )

    @staticmethod
    def _monthly(
        today: date,
        payable_records: list[SettlementRecord],
        receivable_records: list[SettlementRecord],
        *,
        from_date: date | None = None,
    ) -> list[MonthlyFlow]:
        months: list[str] = []
        if from_date is not None:
            year, month = from_date.year, from_date.month
            end_year, end_month = today.year, today.month
            while (year, month) <= (end_year, end_month) and len(months) < 36:
                months.append(f"{year:04d}-{month:02d}")
                month += 1
                if month == 13:
                    year, month = year + 1, 1
        else:
            year, month = today.year, today.month
            for _ in range(_MONTHS_SHOWN):
                months.append(f"{year:04d}-{month:02d}")
                month -= 1
                if month == 0:
                    year, month = year - 1, 12
            months.reverse()
        paid: dict[str, float] = defaultdict(float)
        received: dict[str, float] = defaultdict(float)
        for record in payable_records:
            if from_date is not None and record.settled_on < from_date:
                continue
            if record.settled_on > today:
                continue
            paid[_month_key(record.settled_on)] += float(record.amount * record.exchange_rate)
        for record in receivable_records:
            if from_date is not None and record.settled_on < from_date:
                continue
            if record.settled_on > today:
                continue
            received[_month_key(record.settled_on)] += float(
                record.amount * record.exchange_rate
            )
        return [
            MonthlyFlow(month=m, paid=round(paid[m], 2), received=round(received[m], 2))
            for m in months
        ]

    # -- settlements --------------------------------------------------------
    def list_settlements(
        self,
        ctx: TenantContext,
        kind: str,
        company_id: UUID | None = None,
        *,
        party_key: str | None = None,
    ) -> list[SettlementResponse]:
        today = _today()
        if kind == KIND_PAYABLE:
            rows, records = self._payables(ctx, company_id, today)
        else:
            rows, records = self._receivables(ctx, company_id, today)
        return self._settlement_responses(rows, records, party_key)

    @staticmethod
    def _settlement_responses(
        rows: list[ObligationRowResponse],
        records: list[SettlementRecord],
        party_key: str | None = None,
    ) -> list[SettlementResponse]:
        by_id = {row.id: row for row in rows}
        out: list[SettlementResponse] = []
        for record in records:
            row = by_id.get(str(record.obligation_id))
            if row is None or (party_key is not None and row.party_key != party_key):
                continue
            tds = getattr(record, "tds_amount", Decimal("0")) or Decimal("0")
            out.append(
                SettlementResponse(
                    id=str(record.id),
                    kind=record.kind,  # type: ignore[arg-type]
                    obligation_id=str(record.obligation_id),
                    po_number=row.po_number,
                    document_number=row.document_number,
                    party_name=row.party_name,
                    party_key=row.party_key,
                    amount=float(round(record.amount, 2)),
                    amount_base=float(round(record.amount * record.exchange_rate, 2)),
                    tds_amount=float(round(tds, 2)),
                    tds_amount_base=float(round(tds * record.exchange_rate, 2)),
                    bank_code=getattr(record, "bank_code", None),
                    currency_code=record.currency_code,
                    settled_on=record.settled_on,
                    reference=record.reference,
                    remarks=record.remarks,
                    document_name=record.document_file_name,
                    created_at=record.created_at,
                )
            )
        return out

    def resolve_document(self, ctx: TenantContext, kind: str, settlement_id: UUID) -> tuple:
        """(path|None, file_name, content_type, content|None) of a settlement's proof document."""
        return self._settlements.resolve_document(ctx, settlement_id, kind)

    def record_settlement(
        self,
        ctx: TenantContext,
        kind: str,
        obligation_id: UUID,
        *,
        amount: Decimal | None,
        settled_on: date,
        reference: str | None,
        remarks: str | None,
        file_name: str | None = None,
        content: bytes | None = None,
        content_type: str | None = None,
        proofs: list[SettlementProof] | None = None,
        tds_amount: Decimal | None = None,
        bank_code: str | None = None,
        company_id: UUID | None = None,
    ) -> ObligationRowResponse:
        """Mark (part of) a payable as paid / a receivable as received, with proof.

        Cash amount + TDS together reduce the outstanding balance.
        """
        today = _today()
        only = [obligation_id]
        # Resolve by primary key first. The list feed can omit rows (e.g. after Reset
        # data, or import rows missing a date), which previously surfaced as a vague
        # "Receivable not found" even when the user still had a stale row open.
        row = self._obligation_for_settlement(ctx, kind, obligation_id, today, company_id)
        if row.settlement_status == "settled":
            raise ConflictException(
                "This document is already fully paid"
                if kind == KIND_PAYABLE
                else "This document is already fully received"
            )
        if settled_on > today:
            raise ValidationException("The date cannot be in the future")

        outstanding = (
            Decimal(str(row.outstanding_amount)) if row.outstanding_amount is not None else None
        )
        tds = Decimal(str(tds_amount or 0))
        if tds < 0:
            raise ValidationException("TDS cannot be negative")
        if amount is None:
            # Default cash to whatever is left after TDS.
            if outstanding is None:
                raise ValidationException("Amount is required for a document without a value")
            amount = max(outstanding - tds, Decimal("0"))
        if amount < 0:
            raise ValidationException("Amount cannot be negative")
        if amount <= 0 and tds <= 0:
            raise ValidationException("Enter a payment amount and/or TDS greater than zero")
        applied = amount + tds
        if outstanding is not None and applied > outstanding + _EPSILON:
            raise ValidationException(
                f"Cash + TDS exceeds the outstanding balance ({outstanding:,.2f} {row.currency_code})"
            )

        self._settlements.record(
            ctx,
            kind=kind,
            obligation_id=obligation_id,
            amount=amount,
            settled_on=settled_on,
            reference=reference,
            remarks=remarks,
            file_name=file_name,
            content=content,
            content_type=content_type,
            proofs=proofs,
            tds_amount=tds,
            bank_code=bank_code,
        )
        return self._obligation_for_settlement(ctx, kind, obligation_id, today, company_id)

    # -- parties ------------------------------------------------------------
    def list_parties(
        self,
        ctx: TenantContext,
        party_kind: PartyKind,
        company_id: UUID | None = None,
        *,
        as_of: date | None = None,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> list[PartySummaryResponse]:
        period_start, today = self._resolve_dashboard_range(from_date, to_date or as_of)
        if party_kind == "customer":
            rows, records = self._receivables(ctx, company_id, today, through=today)
        else:
            rows, records = self._payables(ctx, company_id, today, through=today)
        parties = self._parties(party_kind, rows)
        if period_start is None:
            return parties
        # Recompute period cash (Received / Paid) for the selected window.
        by_party: dict[str, float] = defaultdict(float)
        row_by_id = {r.id: r for r in rows}
        for record in records:
            if record.settled_on < period_start or record.settled_on > today:
                continue
            row = row_by_id.get(str(record.obligation_id))
            if row is None:
                continue
            by_party[row.party_key] += float(record.amount * record.exchange_rate)
        return [
            party.model_copy(update={"settled_amount": round(by_party.get(party.key, 0.0), 2)})
            for party in parties
        ]

    def party_detail(
        self,
        ctx: TenantContext,
        party_kind: PartyKind,
        key: str,
        company_id: UUID | None = None,
        *,
        as_of: date | None = None,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> PartyDetailResponse:
        period_start, today = self._resolve_dashboard_range(from_date, to_date or as_of)
        if party_kind == "customer":
            rows, records = self._receivables(ctx, company_id, today, through=today)
            key = customer_key(key)
        else:
            rows, records = self._payables(ctx, company_id, today, through=today)
        mine = [r for r in rows if r.party_key == key]
        if not mine:
            raise NotFoundException(
                "Customer not found" if party_kind == "customer" else "Vendor not found"
            )
        parties = self._parties(party_kind, mine)
        summary = parties[0]
        if period_start is not None:
            period_cash = 0.0
            mine_ids = {r.id for r in mine}
            for record in records:
                if str(record.obligation_id) not in mine_ids:
                    continue
                if record.settled_on < period_start or record.settled_on > today:
                    continue
                period_cash += float(record.amount * record.exchange_rate)
            summary = summary.model_copy(update={"settled_amount": round(period_cash, 2)})
        period_records = records
        if period_start is not None:
            period_records = [
                r
                for r in records
                if period_start <= r.settled_on <= today
            ]
        return PartyDetailResponse(
            party=summary,
            obligations=mine,
            settlements=self._settlement_responses(rows, period_records, key),
        )

    @staticmethod
    def _party_distinct(values: list[str | None]) -> str | None:
        seen: list[str] = []
        for raw in values:
            text = (raw or "").strip()
            if text and text not in seen:
                seen.append(text)
        return " · ".join(seen) if seen else None

    @staticmethod
    def _parties(
        party_kind: PartyKind, rows: list[ObligationRowResponse]
    ) -> list[PartySummaryResponse]:
        grouped: dict[str, list[ObligationRowResponse]] = defaultdict(list)
        for row in rows:
            grouped[row.party_key].append(row)
        parties: list[PartySummaryResponse] = []
        for key, items in grouped.items():
            side = ObligationsService._summarize(items)
            open_items = [r for r in items if r.settlement_status != "settled"]
            due_dates = [r.due_date for r in open_items if r.due_date is not None]
            settled_dates = [r.last_settled_on for r in items if r.last_settled_on is not None]
            tds_total = round(sum(float(r.tds_amount or 0) for r in items), 2)
            parties.append(
                PartySummaryResponse(
                    key=key,
                    kind=party_kind,
                    name=items[0].party_name,
                    document_count=len(items),
                    open_count=len(open_items),
                    total_amount=side.total_amount,
                    settled_amount=side.settled_amount,
                    tds_amount=tds_total,
                    outstanding_amount=side.outstanding_amount,
                    overdue_count=side.overdue_count,
                    overdue_amount=side.overdue_amount,
                    unvalued_count=side.unvalued_count,
                    sales_employee_name=ObligationsService._party_distinct(
                        [r.sales_employee_name for r in items]
                    ),
                    entity_code=ObligationsService._party_distinct(
                        [r.entity_code for r in items]
                    ),
                    company_entity=ObligationsService._party_distinct(
                        [r.company_entity or r.entity_code for r in items]
                    ),
                    last_settled_on=max(settled_dates) if settled_dates else None,
                    next_due_date=min(due_dates) if due_dates else None,
                )
            )
        # Largest outstanding balance first, then by name.
        return sorted(parties, key=lambda p: (-p.outstanding_amount, p.name.lower()))

    def _obligation_for_settlement(
        self,
        ctx: TenantContext,
        kind: str,
        obligation_id: UUID,
        today: date,
        company_id: UUID | None,
    ) -> ObligationRowResponse:
        """Load one AP/AR row by id for settlement, with clear reset/stale errors."""
        only = [obligation_id]
        rows = (
            self._payables(ctx, company_id, today, only_ids=only)[0]
            if kind == KIND_PAYABLE
            else self._receivables(ctx, company_id, today, only_ids=only)[0]
        )
        row = next((r for r in rows if r.id == str(obligation_id)), None)
        if row is not None:
            return row

        if kind == KIND_PAYABLE:
            batch = self._db.get(ProcOrderReceiptBatch, obligation_id)
            if batch is not None and batch.tenant_id == ctx.tenant_id and batch.is_deleted:
                raise NotFoundException(
                    "This payable was cleared. Refresh the page, then import again if needed."
                )
            raise NotFoundException("Payable not found. Refresh the page and try again.")

        delivery = self._db.get(ProcCustomerDelivery, obligation_id)
        if delivery is None or delivery.tenant_id != ctx.tenant_id:
            raise NotFoundException(
                "Receivable not found. Refresh the page — it may have been cleared by Reset data."
            )
        if delivery.is_deleted:
            raise NotFoundException(
                "This receivable was cleared by Reset data. Refresh the page, then import again."
            )
        if delivery.status not in ("delivered", "invoiced"):
            raise NotFoundException("Receivable not found. Refresh the page and try again.")
        self._scope.validate_company_access(ctx, delivery.company_id)
        reference = delivery.invoice_date or delivery.delivered_on or today
        amount = (
            Decimal(str(delivery.billed_amount))
            if delivery.billed_amount is not None
            else None
        )
        records = self._settlements.list_records(
            ctx, KIND_RECEIVABLE, obligation_ids=only
        )
        totals = _totals(records).get(obligation_id)
        # purchase_order_number on import is our company PO; customer PO lives in grn_summary.
        import_meta = _parse_import_meta(delivery.grn_summary or "")
        order = (
            self._db.get(ProcOrderHeader, delivery.order_header_id)
            if delivery.order_header_id is not None
            else None
        )
        company_po = (
            (order.company_po_number or "").strip()
            if order is not None and not getattr(order, "is_deleted", False)
            else (delivery.purchase_order_number or "").strip()
        )
        customer_po = str(import_meta.get("customer_po") or "").strip()
        item = DeliveredReceivable(
            delivery_id=delivery.id,
            challan_id=delivery.challan_id,
            order_id=delivery.order_header_id,
            company_id=delivery.company_id,
            customer_po_number=customer_po,
            company_po_number=company_po,
            grn_summary=delivery.grn_summary or "",
            customer_name=delivery.customer_name or "Unknown customer",
            sales_employee_name=None,
            entity_code=None,
            invoice_number=delivery.invoice_number,
            invoice_date=delivery.invoice_date,
            reference_date=reference,
            delivered_on=delivery.delivered_on,
            payment_term_days=None,
            amount=amount,
            currency_code="INR",
        )
        return self._receivable_row(item, today, totals)

    # -- row builders -------------------------------------------------------
    @staticmethod
    def _payable_row(
        item: GrnPayable, today: date, totals: _Totals | None = None
    ) -> ObligationRowResponse:
        totals = totals or _Totals()
        # Payment terms not set => treat as 0 days (due on the GRN / invoice date).
        terms_days = item.payment_term_days if item.payment_term_days is not None else 0
        due_date, days_to_due = _due(item.grn_date, terms_days, today)
        state, outstanding = _settlement_state(item.amount, totals)
        rate = item.exchange_rate
        amount_base = item.amount * rate
        return ObligationRowResponse(
            id=str(item.receipt_batch_id),
            kind="payable",
            po_number=item.po_number or "",
            document_number=item.grn_number,
            secondary_reference=item.vendor_invoice_number,
            company_po_number=(item.po_number or "").strip() or None,
            invoice_date=item.vendor_invoice_date,
            party_name=item.vendor_name,
            sales_employee_name=item.sales_employee_name,
            entity_code=item.entity_code,
            company_entity=_company_entity(item.entity_code),
            party_key=str(item.vendor_id),
            reference_date=item.grn_date,
            delivered_on=None,
            terms_label=(
                item.payment_terms
                if item.payment_term_days is not None and item.payment_terms
                else f"{terms_days} days"
            ),
            terms_days=terms_days,
            due_date=due_date,
            days_to_due=days_to_due,
            status=_row_status(
                kind="payable", settlement_status=state, due_date=due_date, today=today
            ),
            amount=float(item.amount),
            amount_base=float(round(amount_base, 2)),
            currency_code=item.currency_code,
            settled_amount=_f(totals.amount) or 0.0,
            settled_amount_base=_f(totals.amount * rate) or 0.0,
            tds_amount=_f(totals.tds_amount) or 0.0,
            tds_amount_base=_f(totals.tds_amount * rate) or 0.0,
            outstanding_amount=_f(outstanding),
            outstanding_amount_base=_f(outstanding * rate if outstanding is not None else None),
            settlement_status=state,
            settlement_count=totals.count,
            last_settled_on=totals.last_settled_on,
            proof_document_names=list(totals.proof_document_names),
            bank_codes=list(totals.bank_codes),
        )

    @staticmethod
    def _receivable_row(
        item: DeliveredReceivable, today: date, totals: _Totals | None = None
    ) -> ObligationRowResponse:
        totals = totals or _Totals()
        # Payment terms not set => treat as 0 days (due on the invoice date). Rows with
        # no invoice / delivery date at all keep a blank due date instead of an invented one.
        terms_days = item.payment_term_days if item.payment_term_days is not None else 0
        if item.invoice_date is None and item.delivered_on is None:
            due_date, days_to_due = None, None
        else:
            due_date, days_to_due = _due(item.reference_date, terms_days, today)
        amount = item.amount if isinstance(item.amount, Decimal) else None
        state, outstanding = _settlement_state(amount, totals)
        return ObligationRowResponse(
            id=str(item.delivery_id),
            kind="receivable",
            po_number=item.customer_po_number or item.company_po_number,
            document_number=(item.invoice_number or "").strip() or "-",
            secondary_reference=None,
            company_po_number=item.company_po_number or None,
            invoice_date=item.invoice_date,
            party_name=item.customer_name or "Unknown customer",
            sales_employee_name=item.sales_employee_name,
            entity_code=item.entity_code,
            company_entity=_company_entity(item.entity_code),
            party_key=customer_key(item.customer_name),
            reference_date=item.reference_date,
            delivered_on=item.delivered_on,
            terms_label=f"{terms_days} days",
            terms_days=terms_days,
            due_date=due_date,
            days_to_due=days_to_due,
            status=_row_status(
                kind="receivable", settlement_status=state, due_date=due_date, today=today
            ),
            amount=_f(amount),
            amount_base=_f(amount),
            currency_code=item.currency_code,
            settled_amount=_f(totals.amount) or 0.0,
            settled_amount_base=_f(totals.amount) or 0.0,
            tds_amount=_f(totals.tds_amount) or 0.0,
            tds_amount_base=_f(totals.tds_amount) or 0.0,
            outstanding_amount=_f(outstanding),
            outstanding_amount_base=_f(outstanding),
            settlement_status=state,
            settlement_count=totals.count,
            last_settled_on=totals.last_settled_on,
            proof_document_names=list(totals.proof_document_names),
            bank_codes=list(totals.bank_codes),
        )

    # -- helpers ------------------------------------------------------------
    @staticmethod
    def _sorted(rows: list[ObligationRowResponse]) -> list[ObligationRowResponse]:
        """Open items first: most urgent due date, rows without terms, then settled."""
        return sorted(
            rows,
            key=lambda r: (
                r.settlement_status == "settled",
                r.due_date is None,
                r.due_date or date.max,
                -r.reference_date.toordinal(),
            ),
        )

    @staticmethod
    def _summarize(rows: list[ObligationRowResponse]) -> ObligationSideSummary:
        out = ObligationSideSummary(count=len(rows))
        for row in rows:
            total = row.amount_base
            outstanding = row.outstanding_amount_base
            is_open = row.settlement_status != "settled"
            if row.settlement_status == "settled":
                out.settled_count += 1
            if total is None:
                out.unvalued_count += 1
            else:
                out.total_amount += total
            out.settled_amount += row.settled_amount_base
            if outstanding is not None:
                out.outstanding_amount += outstanding
            if not is_open:
                continue

            if row.status == "overdue":
                out.overdue_count += 1
                out.overdue_amount += outstanding or 0.0
                late = -(row.days_to_due or 0)
                if late <= 30:
                    out.overdue_0_30_amount += outstanding or 0.0
                elif late <= 60:
                    out.overdue_31_60_amount += outstanding or 0.0
                else:
                    out.overdue_60_plus_amount += outstanding or 0.0
            else:
                if row.status == "due_soon":
                    out.due_soon_count += 1
                    out.due_soon_amount += outstanding or 0.0
                out.not_due_amount += outstanding or 0.0

        for field in (
            "total_amount",
            "settled_amount",
            "outstanding_amount",
            "overdue_amount",
            "due_soon_amount",
            "no_terms_amount",
            "not_due_amount",
            "overdue_0_30_amount",
            "overdue_31_60_amount",
            "overdue_60_plus_amount",
        ):
            setattr(out, field, round(getattr(out, field), 2))
        return out
