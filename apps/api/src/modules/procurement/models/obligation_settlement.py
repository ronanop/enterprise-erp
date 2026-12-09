"""Payments made to vendors and receipts from customers, recorded by Finance.

One row per payment / receipt against a payable (GRN) or receivable (customer delivery).
Procurement owns the table so the Delivery Status screen can show paid / received without
reading Finance tables; Finance records into it through the published obligations feed.
"""

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import Date, Numeric, String, Text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.procurement.models.mixins import ProcTransactionMixin

KIND_PAYABLE = "payable"
KIND_RECEIVABLE = "receivable"


class ProcObligationSettlement(Base, *ProcTransactionMixin):
    __tablename__ = "proc_obligation_settlement"
    __table_args__ = ({"schema": "procurement"},)

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    # 'payable' (obligation_id = receipt batch) | 'receivable' (obligation_id = customer delivery)
    kind: Mapped[str] = mapped_column(String(12), nullable=False, index=True)
    obligation_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False, index=True)
    order_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, index=True
    )
    # Delivery Status challan the receivable came from (receivables only).
    challan_id: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    # Cash paid / received, in the obligation's own currency.
    amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False)
    # TDS withheld; counts toward settling the document together with amount.
    tds_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    # Paying / receiving bank (e.g. ICICI428).
    bank_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    currency_code: Mapped[str] = mapped_column(String(3), nullable=False, default="INR")
    exchange_rate: Mapped[float] = mapped_column(Numeric(18, 8), nullable=False, default=1)
    settled_on: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    reference: Mapped[str | None] = mapped_column(String(120), nullable=True)
    remarks: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Primary proof of payment / receipt (CRM attachment). Extra files share entity_id.
    document_attachment_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    document_file_name: Mapped[str] = mapped_column(String(255), nullable=False)
