"""Incident ticket ORM — Excel feedback rows + assignment workflow."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, Index, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from modules.incident_tickets.models.mixins import IncRowMixin


class IncIncidentTicket(Base, *IncRowMixin):
    __tablename__ = "inc_incident_ticket"
    __table_args__ = (
        UniqueConstraint("company_id", "ticket_number", name="uk_inc_incident_ticket_number"),
        CheckConstraint(
            "priority IN ('low','medium','high','urgent')",
            name="ck_inc_incident_ticket_priority",
        ),
        CheckConstraint(
            "status IN ('open','in_progress','resolved','closed')",
            name="ck_inc_incident_ticket_status",
        ),
        CheckConstraint(
            "category IN ('login','system','data','ui','module','other')",
            name="ck_inc_incident_ticket_category",
        ),
        Index("ix_inc_incident_ticket_tenant_co_status", "tenant_id", "company_id", "status"),
        Index("ix_inc_incident_ticket_reporter", "reporter_user_id"),
        Index("ix_inc_incident_ticket_assigned_user", "assigned_user_id"),
        {"schema": "incident_tickets"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    ticket_number: Mapped[str] = mapped_column(String(50), nullable=False)

    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    category: Mapped[str] = mapped_column(String(30), nullable=False, default="other", index=True)
    priority: Mapped[str] = mapped_column(String(20), nullable=False, default="medium", index=True)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="open", index=True)

    module_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reporter_user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), nullable=False, index=True
    )
    reporter_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    resolution_notes: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Fixed Excel columns (one row = one ticket)
    source_id: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    start_time: Mapped[str | None] = mapped_column(String(100), nullable=True)
    completion_time: Mapped[str | None] = mapped_column(String(100), nullable=True)
    contact_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    contact_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    department_module: Mapped[str | None] = mapped_column(String(255), nullable=True)
    feedback: Mapped[str | None] = mapped_column(Text, nullable=True)
    feedback_attachment: Mapped[str | None] = mapped_column(Text, nullable=True)
    name_one: Mapped[str | None] = mapped_column(String(200), nullable=True)

    # Assignment + solve / reply-back
    assigned_user_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    assigned_user_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    assigned_user_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    assigned_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    reply_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    solved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    solved_by: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
