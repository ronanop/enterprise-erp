"""Tenant-wide delivery challan / billing queue (shared Billing/DC list)."""

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import Date, String, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.procurement.models.mixins import ProcTransactionMixin


class ProcDeliveryChallan(Base, *ProcTransactionMixin):
    __tablename__ = "proc_delivery_challan"
    __table_args__ = ({"schema": "procurement"},)

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    order_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, index=True
    )
    batch_key: Mapped[str] = mapped_column(String(180), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, default="delivery_challan", index=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="po_grn_stock")
    challan_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    challan_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    purchase_order_number: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    vendor_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    customer_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    items_summary: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    grn_number: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    stock_unit_ids: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    payload: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    consumed_at: Mapped[str | None] = mapped_column(Text, nullable=True)
