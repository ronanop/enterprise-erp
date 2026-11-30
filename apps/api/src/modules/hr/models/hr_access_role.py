"""Named HR access roles (sidebar + view/edit/delete area grants)."""

from uuid import UUID, uuid4

from sqlalchemy import Boolean, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from database.mixins import AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin


class HrAccessRole(Base, AuditMixin, TenantMixin, SoftDeleteMixin, VersionMixin):
    __tablename__ = "hr_access_role"
    __table_args__ = (
        UniqueConstraint("tenant_id", "role_code", name="uk_hr_access_role_code"),
        {"schema": "hr"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    role_code: Mapped[str] = mapped_column(String(80), nullable=False)
    role_name: Mapped[str] = mapped_column(String(150), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # { area_id: { view, edit, delete } }
    area_actions: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    nav_keys: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    # Linked foundation.sec_role that holds the resolved permission grants.
    sec_role_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
