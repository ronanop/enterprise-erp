"""Schemas for the Finance payable / receivable obligations views."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

ObligationKind = Literal["payable", "receivable"]
ObligationStatus = Literal["overdue", "due_soon", "upcoming", "no_terms", "settled"]
SettlementStatus = Literal["pending", "partial", "settled"]
PartyKind = Literal["customer", "vendor"]


class ObligationRowResponse(BaseModel):
    id: str
    kind: ObligationKind
    po_number: str
    # GRN number for payables; customer invoice (or challan GRN) for receivables.
    document_number: str
    # Vendor invoice number for payables; delivery challan GRN summary for receivables.
    secondary_reference: str | None = None
    party_name: str
    # Vendor id for payables; normalised customer name for receivables.
    party_key: str = ""
    # GRN date for payables; the day the shipment was marked Delivered for receivables.
    reference_date: date
    terms_label: str | None = None
    terms_days: int | None = None
    due_date: date | None = None
    # Negative = days overdue.
    days_to_due: int | None = None
    status: ObligationStatus
    amount: float | None = None
    # Amount converted to the company base currency (payables); equals amount for receivables.
    amount_base: float | None = None
    currency_code: str
    # Paid (payables) / received (receivables) so far, in the document currency.
    settled_amount: float = 0.0
    settled_amount_base: float = 0.0
    # None when the document value is unknown.
    outstanding_amount: float | None = None
    outstanding_amount_base: float | None = None
    settlement_status: SettlementStatus = "pending"
    settlement_count: int = 0
    last_settled_on: date | None = None


class ObligationSideSummary(BaseModel):
    count: int = 0
    # Gross value of all documents (paid or not).
    total_amount: float = 0.0
    # Paid / received to date.
    settled_amount: float = 0.0
    settled_count: int = 0
    # total_amount - settled_amount (never below zero per document).
    outstanding_amount: float = 0.0
    # The counts and amounts below only cover documents that are not fully settled.
    overdue_count: int = 0
    overdue_amount: float = 0.0
    due_soon_count: int = 0
    due_soon_amount: float = 0.0
    no_terms_count: int = 0
    no_terms_amount: float = 0.0
    # Outstanding by how late it is.
    not_due_amount: float = 0.0
    overdue_0_30_amount: float = 0.0
    overdue_31_60_amount: float = 0.0
    overdue_60_plus_amount: float = 0.0
    # Rows whose value could not be determined (excluded from the amounts above).
    unvalued_count: int = 0


class MonthlyFlow(BaseModel):
    month: str  # YYYY-MM
    paid: float = 0.0
    received: float = 0.0


class ObligationSummaryResponse(BaseModel):
    as_of: date
    payables: ObligationSideSummary
    receivables: ObligationSideSummary
    # Outstanding receivables minus outstanding payables, on the valued rows.
    net_position: float
    # Paid / received per month for the last six months (base currency).
    monthly: list[MonthlyFlow] = []


class SettlementResponse(BaseModel):
    id: str
    kind: ObligationKind
    obligation_id: str
    po_number: str
    document_number: str
    party_name: str
    party_key: str
    amount: float
    amount_base: float
    currency_code: str
    settled_on: date
    reference: str | None = None
    remarks: str | None = None
    document_name: str
    created_at: datetime | None = None


class PartySummaryResponse(BaseModel):
    key: str
    kind: PartyKind
    name: str
    document_count: int = 0
    open_count: int = 0
    # Everything billed to / by the party, paid / received so far, and what is left.
    total_amount: float = 0.0
    settled_amount: float = 0.0
    outstanding_amount: float = 0.0
    overdue_count: int = 0
    overdue_amount: float = 0.0
    unvalued_count: int = 0
    last_settled_on: date | None = None
    next_due_date: date | None = None


class PartyDetailResponse(BaseModel):
    party: PartySummaryResponse
    # Vendor / customer documents (GRNs or deliveries), most urgent first.
    obligations: list[ObligationRowResponse]
    settlements: list[SettlementResponse]
