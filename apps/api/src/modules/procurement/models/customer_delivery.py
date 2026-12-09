"""Customer deliveries recorded from the Delivery Status screen.

The Delivery Status workflow keeps its working state in the browser. When a shipment is
marked Delivered, that fact (and the date) is synced here so Finance can raise the
customer receivable without reading browser storage.
"""

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import Date, Numeric, String
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.procurement.models.mixins import ProcTransactionMixin


class ProcCustomerDelivery(Base, *ProcTransactionMixin):
    __tablename__ = "proc_customer_delivery"
    # Active-row uniqueness per challan is a partial index
    # (uk_proc_cust_delivery_tenant_challan, WHERE is_deleted = false).
    __table_args__ = ({"schema": "procurement"},)

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    # Delivery challan / billing record id from the Delivery Status screen.
    challan_id: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    order_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, index=True
    )
    purchase_order_number: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    grn_summary: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    customer_name: Mapped[str] = mapped_column(String(255), nullable=False, default="")
    # Units on this delivery; used to allocate the customer total across deliveries of a PO.
    quantity: Mapped[float | None] = mapped_column(Numeric(18, 4), nullable=True)
    invoice_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    invoice_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Explicit invoice value from Accounts invoice generation (preferred over OVF allocation).
    billed_amount: Mapped[float | None] = mapped_column(Numeric(18, 4), nullable=True)
    # The day the shipment was marked Delivered (optional once invoice exists).
    delivered_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    # 'delivered' | 'invoiced' | 'reverted'.
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="delivered", index=True)
