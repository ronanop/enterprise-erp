"""Schemas for the Finance payable / receivable obligations views."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

ObligationKind = Literal["payable", "receivable"]
# Due-bucket statuses (settled rows use paid/received via settlement_status + kind).
ObligationStatus = Literal["overdue", "due_soon", "upcoming", "received", "paid"]
SettlementStatus = Literal["pending", "partial", "settled"]
PartyKind = Literal["customer", "vendor"]


class ObligationRowResponse(BaseModel):
    id: str
    kind: ObligationKind
    # Company PO for payables; customer PO for receivables.
    po_number: str
    # GRN number for payables; customer invoice number for receivables.
    document_number: str
    # Vendor invoice number for payables; unused for receivables.
    secondary_reference: str | None = None
    # Our company PO (receivables; also echoed for payables).
    company_po_number: str | None = None
    # Customer invoice date (receivables) or vendor invoice date (payables).
    invoice_date: date | None = None
    party_name: str
    # OVF / opportunity owner shown as Sales employee.
    sales_employee_name: str | None = None
    # Issuing company entity from the PO (CDT / CT / CMT).
    entity_code: str | None = None
    company_entity: str | None = None
    # Vendor id for payables; normalised customer name for receivables.
    party_key: str = ""
    # GRN date for payables; invoice/delivered date for receivables.
    reference_date: date
    # Actual delivery day for receivables (null until Delivery Status marks Delivered).
    delivered_on: date | None = None
    terms_label: str | None = None
    terms_days: int | None = None
    due_date: date | None = None
    # Positive = days remaining; negative = days overdue.
    days_to_due: int | None = None
    status: ObligationStatus
    amount: float | None = None
    # Amount converted to the company base currency (payables); equals amount for receivables.
    amount_base: float | None = None
    currency_code: str
    # Cash paid (payables) / received (receivables) so far, in the document currency.
    settled_amount: float = 0.0
    settled_amount_base: float = 0.0
    # TDS withheld so far (counts toward closing the document with cash).
    tds_amount: float = 0.0
    tds_amount_base: float = 0.0
    # None when the document value is unknown.
    outstanding_amount: float | None = None
    outstanding_amount_base: float | None = None
    settlement_status: SettlementStatus = "pending"
    settlement_count: int = 0
    last_settled_on: date | None = None
    # Proof file names attached to settlements (oldest → newest).
    proof_document_names: list[str] = Field(default_factory=list)
    # Distinct banks used on those settlements (display order preserved).
    bank_codes: list[str] = Field(default_factory=list)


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
    tds_amount: float = 0.0
    tds_amount_base: float = 0.0
    bank_code: str | None = None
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
    tds_amount: float = 0.0
    outstanding_amount: float = 0.0
    overdue_count: int = 0
    overdue_amount: float = 0.0
    unvalued_count: int = 0
    # Distinct sales owners / issuing entities across the party's documents.
    sales_employee_name: str | None = None
    entity_code: str | None = None
    company_entity: str | None = None
    last_settled_on: date | None = None
    next_due_date: date | None = None


class PartyDetailResponse(BaseModel):
    party: PartySummaryResponse
    # Vendor / customer documents (GRNs or deliveries), most urgent first.
    obligations: list[ObligationRowResponse]
    settlements: list[SettlementResponse]


class ObligationImportRequest(BaseModel):
    """Spreadsheet rows keyed by header name (Excel / CSV import)."""

    rows: list[dict[str, str | int | float | bool | None]]
    # Large sheets are sent in batches: ``row_offset`` keeps sheet row numbers stable and
    # ``seen_keys`` carries duplicate-line detection from earlier batches.
    row_offset: int = 0
    seen_keys: list[str] = Field(default_factory=list)


class ObligationImportResult(BaseModel):
    seen_keys: list[str] = Field(default_factory=list)
    imported: int = 0
    created: int = 0
    updated: int = 0
    matched: int = 0
    settlements: int = 0
    skipped: int = 0
    errors: list[str] = Field(default_factory=list)


class ObligationResetResult(BaseModel):
    deleted_deliveries: int = 0
    deleted_settlements: int = 0
    cleared_batches: int = 0
