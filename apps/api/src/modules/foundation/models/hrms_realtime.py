"""ORM for HRMS webhook idempotency + outbound request links."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from database.mixins import AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin


class HrmsWebhookEvent(Base, AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin):
    """Idempotent log of HRMS → ERP webhook deliveries."""

    __tablename__ = "hrms_webhook_event"
    __table_args__ = (
        UniqueConstraint("tenant_id", "event_id", name="uk_hrms_webhook_event_tenant_event"),
        {"schema": "foundation"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    event_type: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    employee_code: Mapped[str | None] = mapped_column(String(50), nullable=True, index=True)
    payload_json: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    result: Mapped[str | None] = mapped_column(String(40), nullable=True)
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)


class HrmsRequestLink(Base, AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin):
    """Maps ERP request rows to HRMS external ids for status sync."""

    __tablename__ = "hrms_request_link"
    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "resource_type",
            "local_id",
            name="uk_hrms_request_link_local",
        ),
        {"schema": "foundation"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    resource_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    local_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False, index=True)
    external_id: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    document_number: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    employee_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    last_status: Mapped[str | None] = mapped_column(String(40), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
