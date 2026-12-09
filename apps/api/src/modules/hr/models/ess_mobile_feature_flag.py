"""ESS mobile feature flags — Employee App admin toggles."""

from uuid import UUID, uuid4

from sqlalchemy import Boolean, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from database.base import Base
from database.mixins import AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin


class HrEssMobileFeatureFlag(Base, AuditMixin, SoftDeleteMixin, TenantMixin, VersionMixin):
    __tablename__ = "hr_ess_mobile_feature_flag"
    __table_args__ = (
        UniqueConstraint(
            "tenant_id",
            "flag_key",
            name="uk_hr_ess_mobile_feature_flag",
        ),
        {"schema": "hr"},
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    company_id: Mapped[UUID | None] = mapped_column(
        PG_UUID(as_uuid=True), nullable=True, index=True
    )
    flag_key: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
