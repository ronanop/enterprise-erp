"""Add iConnect+ social avatar columns (separate from attendance selfie)."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0709_hr_employee_social_photo"
down_revision: str | Sequence[str] | None = "0708_hr_att_punch_action_punch"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "hr_employee_profile",
        sa.Column("social_photo_storage_uri", sa.String(length=500), nullable=True),
        schema="hr",
    )
    op.add_column(
        "hr_employee_profile",
        sa.Column("social_photo_content_type", sa.String(length=100), nullable=True),
        schema="hr",
    )
    op.add_column(
        "hr_employee_profile",
        sa.Column(
            "social_photo_updated_at",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
        schema="hr",
    )


def downgrade() -> None:
    op.drop_column("hr_employee_profile", "social_photo_updated_at", schema="hr")
    op.drop_column("hr_employee_profile", "social_photo_content_type", schema="hr")
    op.drop_column("hr_employee_profile", "social_photo_storage_uri", schema="hr")
