"""Tenant-level ESS face security / accuracy settings (admin-editable)."""

from uuid import UUID, uuid4

from sqlalchemy import UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from database.mixins import AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin


class HrEssFaceSettings(Base, AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin):
    __tablename__ = "hr_ess_face_settings"
    __table_args__ = (
        UniqueConstraint("tenant_id", name="uk_hr_ess_face_settings_tenant"),
        {"schema": "hr"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    settings_json: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
