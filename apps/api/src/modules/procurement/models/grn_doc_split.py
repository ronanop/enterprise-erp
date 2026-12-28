"""Vendor invoice / DC quantity splits recorded with a GRN wave."""

from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, ForeignKey, Integer, Numeric, String
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.procurement.models.mixins import ProcTransactionMixin


class ProcGrnDocSplit(Base, *ProcTransactionMixin):
    __tablename__ = "proc_grn_doc_split"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_proc_gds_qty"),
        {"schema": "procurement"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    order_header_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_order_header.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    vendor_dispatch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_vendor_dispatch.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    receipt_batch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_order_receipt_batch.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    order_line_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_order_line.id", ondelete="RESTRICT"),
        nullable=False,
    )
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    quantity: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False)
    invoice_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    dc_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    attachment_refs: Mapped[dict | list | None] = mapped_column(JSONB, nullable=True)
