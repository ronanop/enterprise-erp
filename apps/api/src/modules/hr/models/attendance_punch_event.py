"""Append-only attendance punch events (GPS + platform history)."""

from datetime import datetime
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Numeric,
    String,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.hr.models.mixins import HrTransactionMixin


class HrAttendancePunchEvent(Base, *HrTransactionMixin):
    __tablename__ = "hr_attendance_punch_event"
    __table_args__ = (
        CheckConstraint(
            "punch_action IN ('check_in','check_out','punch')",
            name="ck_hr_att_punch_action",
        ),
        CheckConstraint(
            "client_platform IS NULL OR client_platform IN ('ios','android','web')",
            name="ck_hr_att_punch_platform",
        ),
        CheckConstraint(
            "capture_mode IN ('face_match','none')",
            name="ck_hr_att_punch_capture",
        ),
        CheckConstraint(
            "source IN ('manual','biometric','mobile','web','device')",
            name="ck_hr_att_punch_source",
        ),
        {"schema": "hr"},
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, default=uuid4
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("master.master_employee.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    attendance_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("hr.hr_attendance.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    punch_action: Mapped[str] = mapped_column(String(20), nullable=False)
    punched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    latitude: Mapped[Decimal | None] = mapped_column(Numeric(10, 7), nullable=True)
    longitude: Mapped[Decimal | None] = mapped_column(Numeric(10, 7), nullable=True)
    client_platform: Mapped[str | None] = mapped_column(String(20), nullable=True)
    client_channel: Mapped[str] = mapped_column(
        String(30), nullable=False, default="ess_app"
    )
    capture_mode: Mapped[str] = mapped_column(
        String(30), nullable=False, default="none"
    )
    face_match_score: Mapped[Decimal | None] = mapped_column(
        Numeric(6, 4), nullable=True
    )
    source: Mapped[str] = mapped_column(String(30), nullable=False, default="mobile")
    user_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
