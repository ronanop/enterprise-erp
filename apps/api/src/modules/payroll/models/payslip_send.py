"""Payslip email send queue ORM."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.payroll.models.mixins import PayTransactionMixin


class PayPayslipSendBatch(Base, *PayTransactionMixin):
    __tablename__ = "pay_payslip_send_batch"
    __table_args__ = (
        CheckConstraint(
            "entity_scope IN ('one','all')",
            name="ck_pay_payslip_send_batch_scope",
        ),
        CheckConstraint(
            "status IN ('queued','running','completed','failed')",
            name="ck_pay_payslip_send_batch_status",
        ),
        {"schema": "payroll"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    month_key: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    entity_scope: Mapped[str] = mapped_column(String(10), nullable=False, default="one")
    target_company_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("organization.org_company.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    resend: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="queued", index=True)
    total_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    queued_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sent_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    skipped_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(nullable=True)


class PayPayslipSendItem(Base, *PayTransactionMixin):
    __tablename__ = "pay_payslip_send_item"
    __table_args__ = (
        UniqueConstraint("batch_id", "payslip_id", name="uk_pay_payslip_send_item_batch_slip"),
        CheckConstraint(
            "status IN ('queued','sending','sent','failed','skipped')",
            name="ck_pay_payslip_send_item_status",
        ),
        {"schema": "payroll"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    batch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("payroll.pay_payslip_send_batch.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    payslip_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("payroll.pay_payslip.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_employee.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    month_key: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    employee_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    employee_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    entity_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    recipient_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="queued", index=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    notification_event_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(nullable=True)
