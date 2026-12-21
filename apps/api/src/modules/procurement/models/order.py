"""Procurement purchase order ORM models."""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from database.base import Base
from modules.procurement.models.mixins import ProcTransactionMixin


class ProcOrderHeader(Base, *ProcTransactionMixin):
    __tablename__ = "proc_order_header"
    __table_args__ = (
        UniqueConstraint("company_id", "document_number", name="uk_proc_oh_company_number"),
        CheckConstraint(
            "status IN "
            "('draft','submitted','approved','sent','partially_received','received','closed','cancelled')",
            name="ck_proc_oh_status",
        ),
        CheckConstraint(
            "negotiation_status IN ('not_required','pending','approved','rejected')",
            name="ck_proc_oh_negotiation_status",
        ),
        CheckConstraint(
            "delivery_milestone IS NULL OR delivery_milestone IN ("
            "'order_placed','ready_at_factory','dispatched_from_factory','received_in_india',"
            "'received_at_warehouse','dispatched_to_site','reached_site','installed')",
            name="ck_proc_oh_delivery_milestone",
        ),
        CheckConstraint(
            "scm_approval_stage IS NULL OR scm_approval_stage IN ('accept_po', 'management')",
            name="ck_proc_oh_scm_approval_stage",
        ),
        CheckConstraint(
            "order_kind IN ('product', 'vendor_service', 'internal_service')",
            name="ck_proc_oh_order_kind",
        ),
        CheckConstraint(
            "fulfillment_stage IS NULL OR fulfillment_stage IN ("
            "'awaiting_vendor_send','awaiting_vendor_response','vendor_rejected',"
            "'vendor_accepted','customer_notified','vendor_dispatch_recorded',"
            "'grn_in_stock','customer_delivery_ready','customer_dispatched','delivered')",
            name="ck_proc_oh_fulfillment_stage",
        ),
        CheckConstraint(
            "vendor_response_status IN ('pending', 'accepted', 'rejected')",
            name="ck_proc_oh_vendor_response_status",
        ),
        {"schema": "procurement"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    document_number: Mapped[str] = mapped_column(String(50), nullable=False)
    document_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    vendor_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_vendor.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    requisition_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_requisition_header.id", ondelete="RESTRICT"),
        nullable=True,
    )
    rfq_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_rfq_header.id", ondelete="RESTRICT"),
        nullable=True,
    )
    vendor_quotation_header_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_vendor_quotation_header.id", ondelete="RESTRICT"),
        nullable=True,
    )
    # Logical FK to proc_vendor_contract - DB constraint added in migration 0069
    # (contracts are created after orders per ERD migration order).
    contract_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        nullable=True,
        index=True,
    )
    payment_terms: Mapped[str | None] = mapped_column(String(100), nullable=True)
    expected_delivery_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    currency_code: Mapped[str] = mapped_column(String(3), nullable=False)
    exchange_rate: Mapped[float] = mapped_column(Numeric(18, 8), nullable=False, default=1)
    subtotal_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    discount_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    tax_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    total_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    received_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    invoiced_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="draft", index=True)
    workflow_status: Mapped[str | None] = mapped_column(String(30), nullable=True)
    # Two-stage SCM issue path: accept_po → management → issued (null).
    scm_approval_stage: Mapped[str | None] = mapped_column(String(32), nullable=True)
    workflow_instance_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("foundation.wf_instance.id", ondelete="RESTRICT"),
        nullable=True,
    )
    source_module: Mapped[str | None] = mapped_column(String(50), nullable=True)
    source_document_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    source_document_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    # Extra OVFs whose lines were merged into this PO (SCM "combine Create PO").
    linked_ovf_ids: Mapped[list[UUID] | None] = mapped_column(
        ARRAY(PG_UUID(as_uuid=True)), nullable=True
    )
    # product (default OVF/inventory) | vendor_service | internal_service (Cache Service).
    order_kind: Mapped[str] = mapped_column(
        String(32), nullable=False, default="product", server_default="product", index=True
    )
    # Entity-based company PO number, e.g. PO/CDT/001 (assigned on finalize).
    company_po_number: Mapped[str | None] = mapped_column(String(50), nullable=True, index=True)
    entity_code: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # Groups receipt saves so GRN PDF shows only the latest receipt batch.
    current_receipt_batch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True
    )
    current_receipt_batch_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Sequential GRN docs per PO: PO/CDT/002/001, /002, …
    grn_sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    current_grn_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # Finance / sales approver for POs created outside CRM OVF (shown on PO lists & PDF).
    approved_by_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Manual CACHE order reference printed on PO PDF (optional).
    order_ref_cache: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Freight charge printed on the PO PDF. Kept out of subtotal/tax/total so negotiation
    # baselines and savings are unaffected. ``freight_tax_rate`` 0 = freight not taxed.
    freight_amount: Mapped[float] = mapped_column(
        Numeric(18, 4), nullable=False, default=0, server_default="0"
    )
    freight_tax_rate: Mapped[float] = mapped_column(
        Numeric(7, 3), nullable=False, default=0, server_default="0"
    )
    # Vendor GST state chosen on Create PO (place of supply) - drives IGST vs CGST+SGST on the PDF.
    source_of_supply: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Company bill-to / ship-to printed on the PO PDF (Create PO dropdown, not CRM site).
    billing_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    shipping_address: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Post-negotiation gate: supply chain negotiates off the OVF vendor price
    # (baseline_amount) and Management approves the final price before the PO
    # can be issued to the distributor.
    baseline_amount: Mapped[float] = mapped_column(
        Numeric(18, 4), nullable=False, default=0, server_default="0"
    )
    negotiated_savings_amount: Mapped[float] = mapped_column(
        Numeric(18, 4), nullable=False, default=0, server_default="0"
    )
    negotiation_status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="not_required", server_default="not_required"
    )
    negotiation_remark: Mapped[str | None] = mapped_column(Text, nullable=True)
    negotiation_submitted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    negotiation_submitted_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    negotiation_decided_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    negotiation_decided_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    negotiation_decided_by_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Delivery notification bookkeeping. ``expected_delivery_date`` is the ETD;
    # these record what the customer and the distributor have already been told.
    customer_ack_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    etd_reminder_last_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    etd_confirmed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    etd_customer_notified_for: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Shipment tracking: AWB / docket, the current milestone and its dated trail.
    awb_number: Mapped[str | None] = mapped_column(String(100), nullable=True)
    delivery_milestone: Mapped[str | None] = mapped_column(String(40), nullable=True)
    delivery_milestone_history: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    actual_delivery_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    # Post-issue fulfillment wizard (CRM POs): vendor send → response → customer mail →
    # vendor dispatch → GRN → customer delivery / POD.
    fulfillment_stage: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    vendor_response_status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="pending", server_default="pending"
    )
    vendor_response_remark: Mapped[str | None] = mapped_column(Text, nullable=True)
    vendor_responded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    customer_promised_delivery_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    po_sent_to_vendor_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    customer_order_processed_sent_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    customer_dispatch_shared_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    customer_pod_uploaded_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    customer_delivery_meta: Mapped[dict | None] = mapped_column(JSONB, nullable=True)

    lines: Mapped[list["ProcOrderLine"]] = relationship(
        back_populates="order_header",
        cascade="all, delete-orphan",
    )


class ProcOrderLine(Base, *ProcTransactionMixin):
    __tablename__ = "proc_order_line"
    __table_args__ = (
        UniqueConstraint("order_header_id", "line_number", name="uk_proc_ol_header_line"),
        CheckConstraint("quantity > 0", name="ck_proc_ol_qty"),
        CheckConstraint("unit_cost > 0", name="ck_proc_ol_unit_cost"),
        CheckConstraint(
            "status IN ('open','partially_received','received','closed','cancelled')",
            name="ck_proc_ol_status",
        ),
        {"schema": "procurement"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    order_header_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("procurement.proc_order_header.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    line_number: Mapped[int] = mapped_column(SmallInteger, nullable=False)
    product_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_product.id", ondelete="RESTRICT"),
        nullable=False,
    )
    product_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    product_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Item description entered on Create PO (kept separate from the product name).
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    quantity: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False)
    uom_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_uom.id", ondelete="RESTRICT"),
        nullable=False,
    )
    unit_cost: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False)
    # INR lines roll into PO totals/GST. USD is informational on the PO only.
    rate_currency: Mapped[str] = mapped_column(String(3), nullable=False, default="INR")
    discount_percent: Mapped[float] = mapped_column(Numeric(8, 4), nullable=False, default=0)
    discount_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    tax_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_tax.id", ondelete="RESTRICT"),
        nullable=True,
    )
    tax_rate: Mapped[float] = mapped_column(Numeric(8, 4), nullable=False, default=0)
    tax_amount: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    line_total: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    quantity_received: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    quantity_invoiced: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    quantity_returned: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="open")
    # Qty recorded in the most recent receipt save for this line (GRN PDF uses this).
    last_receipt_qty: Mapped[float] = mapped_column(Numeric(18, 4), nullable=False, default=0)
    last_receipt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_receipt_batch_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True
    )
    # One entry per unit in last_receipt_qty (use "NA" when not tracked).
    last_receipt_serial_numbers: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # Whether the last receipt for this line is flagged for vendor invoice billing.
    last_receipt_billing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_receipt_billing_quantity: Mapped[float] = mapped_column(
        Numeric(18, 4), nullable=False, default=0
    )
    last_receipt_delivery_challan_quantity: Mapped[float] = mapped_column(
        Numeric(18, 4), nullable=False, default=0
    )

    order_header: Mapped[ProcOrderHeader] = relationship(back_populates="lines")
