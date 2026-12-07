"""Accounts payable / receivable obligations derived from procurement activity.

* Payable   = PO with a posted GRN; due date = GRN date + the PO's payment-terms days.
* Receivable = customer delivery marked Delivered; due date = delivered date + the
  customer's payment-terms days.

The documents are computed on demand from the procurement feed. Payments and receipts
recorded by Finance (each with a proof document) are merged in, so every row carries how
much has been settled, what is outstanding and whether it is pending / partial / settled.
"""

from __future__ import annotations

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
from modules.procurement.service.finance_obligations_feed import (
    DeliveredReceivable,
    FinanceObligationsFeed,
    GrnPayable,
)
from modules.procurement.service.obligation_settlement_service import (
    ObligationSettlementService,
    SettlementRecord,
)

# A due date inside this many days is flagged "due soon".
DUE_SOON_DAYS = 7
# Tolerance for rounding when comparing a settlement with what is outstanding.
_EPSILON = Decimal("0.01")
_MONTHS_SHOWN = 6

_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")

KIND_PAYABLE = "payable"
KIND_RECEIVABLE = "receivable"

# Business "today" follows India Standard Time.
_IST = timezone(timedelta(hours=5, minutes=30))


def _today() -> date:
    return datetime.now(_IST).date()


def _status(days_to_due: int | None) -> ObligationStatus:
    if days_to_due is None:
        return "no_terms"
    if days_to_due < 0:
        return "overdue"
    if days_to_due <= DUE_SOON_DAYS:
        return "due_soon"
    return "upcoming"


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
    count: int = 0
    last_settled_on: date | None = None


def _totals(records: list[SettlementRecord]) -> dict[UUID, _Totals]:
    out: dict[UUID, _Totals] = {}
    for record in records:
        current = out.get(record.obligation_id, _Totals())
        last = current.last_settled_on
        out[record.obligation_id] = _Totals(
            amount=current.amount + record.amount,
            count=current.count + 1,
            last_settled_on=record.settled_on if last is None else max(last, record.settled_on),
        )
    return out


def _settlement_state(
    amount: Decimal | None, totals: _Totals
) -> tuple[SettlementStatus, Decimal | None]:
    """(status, outstanding) for a document value and what has been settled against it."""
    if totals.count == 0:
        return "pending", amount
    if amount is None:
        # Value unknown: any recorded payment / receipt closes the document.
        return "settled", None
    outstanding = max(amount - totals.amount, Decimal("0"))
    if outstanding <= _EPSILON:
        return "settled", Decimal("0")
    return "partial", outstanding


def _f(value: Decimal | None) -> float | None:
    return None if value is None else float(round(value, 2))


class ObligationsService:
    def __init__(self, db: Session) -> None:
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
    ) -> tuple[list[ObligationRowResponse], list[SettlementRecord]]:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        items = self._feed.list_grn_payables(ctx, cid, receipt_batch_ids=only_ids)
        records = self._settlements.list_records(
            ctx, KIND_PAYABLE, company_id=cid, obligation_ids=only_ids
        )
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
    ) -> tuple[list[ObligationRowResponse], list[SettlementRecord]]:
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        items = self._feed.list_delivered_receivables(ctx, cid, delivery_ids=only_ids)
        records = self._settlements.list_records(
            ctx, KIND_RECEIVABLE, company_id=cid, obligation_ids=only_ids
        )
        totals = _totals(records)
        rows = [self._receivable_row(item, today, totals.get(item.delivery_id)) for item in items]
        return self._sorted(rows), records

    # -- summary / dashboard ------------------------------------------------
    def summary(
        self, ctx: TenantContext, company_id: UUID | None = None, *, as_of: date | None = None
    ) -> ObligationSummaryResponse:
        today = as_of or _today()
        payable_rows, payable_records = self._payables(ctx, company_id, today)
        receivable_rows, receivable_records = self._receivables(ctx, company_id, today)
        payables = self._summarize(payable_rows)
        receivables = self._summarize(receivable_rows)
        return ObligationSummaryResponse(
            as_of=today,
            payables=payables,
            receivables=receivables,
            net_position=round(receivables.outstanding_amount - payables.outstanding_amount, 2),
            monthly=self._monthly(today, payable_records, receivable_records),
        )

    @staticmethod
    def _monthly(
        today: date,
        payable_records: list[SettlementRecord],
        receivable_records: list[SettlementRecord],
    ) -> list[MonthlyFlow]:
        months: list[str] = []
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
            paid[_month_key(record.settled_on)] += float(record.amount * record.exchange_rate)
        for record in receivable_records:
            received[_month_key(record.settled_on)] += float(record.amount * record.exchange_rate)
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
        file_name: str,
        content: bytes,
        content_type: str | None,
        company_id: UUID | None = None,
    ) -> ObligationRowResponse:
        """Mark (part of) a payable as paid / a receivable as received, with proof."""
        today = _today()
        only = [obligation_id]
        rows = (
            self._payables(ctx, company_id, today, only_ids=only)[0]
            if kind == KIND_PAYABLE
            else self._receivables(ctx, company_id, today, only_ids=only)[0]
        )
        row = next((r for r in rows if r.id == str(obligation_id)), None)
        if row is None:
            raise NotFoundException(
                "Payable not found" if kind == KIND_PAYABLE else "Receivable not found"
            )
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
        if amount is None:
            # Default to settling what is outstanding in full.
            if outstanding is None:
                raise ValidationException("Amount is required for a document without a value")
            amount = outstanding
        if amount <= 0:
            raise ValidationException("Amount must be greater than zero")
        if outstanding is not None and amount > outstanding + _EPSILON:
            raise ValidationException(
                f"Amount exceeds the outstanding balance ({outstanding:,.2f} {row.currency_code})"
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
        )
        refreshed = (
            self._payables(ctx, company_id, today, only_ids=only)[0]
            if kind == KIND_PAYABLE
            else self._receivables(ctx, company_id, today, only_ids=only)[0]
        )
        return next(r for r in refreshed if r.id == str(obligation_id))

    # -- parties ------------------------------------------------------------
    def list_parties(
        self,
        ctx: TenantContext,
        party_kind: PartyKind,
        company_id: UUID | None = None,
        *,
        as_of: date | None = None,
    ) -> list[PartySummaryResponse]:
        today = as_of or _today()
        rows = (
            self.list_receivables(ctx, company_id, as_of=today)
            if party_kind == "customer"
            else self.list_payables(ctx, company_id, as_of=today)
        )
        return self._parties(party_kind, rows)

    def party_detail(
        self,
        ctx: TenantContext,
        party_kind: PartyKind,
        key: str,
        company_id: UUID | None = None,
        *,
        as_of: date | None = None,
    ) -> PartyDetailResponse:
        today = as_of or _today()
        if party_kind == "customer":
            rows, records = self._receivables(ctx, company_id, today)
            key = customer_key(key)
        else:
            rows, records = self._payables(ctx, company_id, today)
        mine = [r for r in rows if r.party_key == key]
        if not mine:
            raise NotFoundException(
                "Customer not found" if party_kind == "customer" else "Vendor not found"
            )
        summary = self._parties(party_kind, mine)[0]
        return PartyDetailResponse(
            party=summary,
            obligations=mine,
            settlements=self._settlement_responses(rows, records, key),
        )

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
            parties.append(
                PartySummaryResponse(
                    key=key,
                    kind=party_kind,
                    name=items[0].party_name,
                    document_count=len(items),
                    open_count=len(open_items),
                    total_amount=side.total_amount,
                    settled_amount=side.settled_amount,
                    outstanding_amount=side.outstanding_amount,
                    overdue_count=side.overdue_count,
                    overdue_amount=side.overdue_amount,
                    unvalued_count=side.unvalued_count,
                    last_settled_on=max(settled_dates) if settled_dates else None,
                    next_due_date=min(due_dates) if due_dates else None,
                )
            )
        # Largest outstanding balance first, then by name.
        return sorted(parties, key=lambda p: (-p.outstanding_amount, p.name.lower()))

    # -- row builders -------------------------------------------------------
    @staticmethod
    def _payable_row(
        item: GrnPayable, today: date, totals: _Totals | None = None
    ) -> ObligationRowResponse:
        totals = totals or _Totals()
        due_date, days_to_due = _due(item.grn_date, item.payment_term_days, today)
        state, outstanding = _settlement_state(item.amount, totals)
        rate = item.exchange_rate
        amount_base = item.amount * rate
        return ObligationRowResponse(
            id=str(item.receipt_batch_id),
            kind="payable",
            po_number=item.po_number,
            document_number=item.grn_number,
            secondary_reference=item.vendor_invoice_number,
            party_name=item.vendor_name,
            party_key=str(item.vendor_id),
            reference_date=item.grn_date,
            terms_label=item.payment_terms,
            terms_days=item.payment_term_days,
            due_date=due_date,
            days_to_due=days_to_due,
            status="settled" if state == "settled" else _status(days_to_due),
            amount=float(item.amount),
            amount_base=float(round(amount_base, 2)),
            currency_code=item.currency_code,
            settled_amount=_f(totals.amount) or 0.0,
            settled_amount_base=_f(totals.amount * rate) or 0.0,
            outstanding_amount=_f(outstanding),
            outstanding_amount_base=_f(outstanding * rate if outstanding is not None else None),
            settlement_status=state,
            settlement_count=totals.count,
            last_settled_on=totals.last_settled_on,
        )

    @staticmethod
    def _receivable_row(
        item: DeliveredReceivable, today: date, totals: _Totals | None = None
    ) -> ObligationRowResponse:
        totals = totals or _Totals()
        due_date, days_to_due = _due(item.delivered_on, item.payment_term_days, today)
        amount = item.amount if isinstance(item.amount, Decimal) else None
        state, outstanding = _settlement_state(amount, totals)
        return ObligationRowResponse(
            id=str(item.delivery_id),
            kind="receivable",
            po_number=item.po_number,
            document_number=item.invoice_number or item.grn_summary or item.challan_id,
            secondary_reference=item.grn_summary or None,
            party_name=item.customer_name or "Unknown customer",
            party_key=customer_key(item.customer_name),
            reference_date=item.delivered_on,
            terms_label=(
                f"{item.payment_term_days} days" if item.payment_term_days is not None else None
            ),
            terms_days=item.payment_term_days,
            due_date=due_date,
            days_to_due=days_to_due,
            status="settled" if state == "settled" else _status(days_to_due),
            amount=_f(amount),
            amount_base=_f(amount),
            currency_code=item.currency_code,
            settled_amount=_f(totals.amount) or 0.0,
            settled_amount_base=_f(totals.amount) or 0.0,
            outstanding_amount=_f(outstanding),
            outstanding_amount_base=_f(outstanding),
            settlement_status=state,
            settlement_count=totals.count,
            last_settled_on=totals.last_settled_on,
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

            if row.status == "no_terms":
                out.no_terms_count += 1
                out.no_terms_amount += outstanding or 0.0
            elif row.status == "overdue":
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
