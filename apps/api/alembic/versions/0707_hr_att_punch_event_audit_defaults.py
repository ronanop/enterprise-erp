"""Add DB defaults for hr_attendance_punch_event audit timestamps.

0705 created created_at/updated_at as NOT NULL without server defaults.
ORM AuditMixin expects server_default=now(), so INSERT omitted the columns
and Postgres stored NULL → NotNullViolation after a successful face match.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0707_hr_att_punch_event_audit_defaults"
down_revision: str | Sequence[str] | None = "0507_inc_incident_ticket"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "hr_attendance_punch_event",
        "created_at",
        schema="hr",
        existing_type=sa.DateTime(timezone=True),
        server_default=sa.text("now()"),
        existing_nullable=False,
    )
    op.alter_column(
        "hr_attendance_punch_event",
        "updated_at",
        schema="hr",
        existing_type=sa.DateTime(timezone=True),
        server_default=sa.text("now()"),
        existing_nullable=False,
    )


def downgrade() -> None:
    op.alter_column(
        "hr_attendance_punch_event",
        "updated_at",
        schema="hr",
        existing_type=sa.DateTime(timezone=True),
        server_default=None,
        existing_nullable=False,
    )
    op.alter_column(
        "hr_attendance_punch_event",
        "created_at",
        schema="hr",
        existing_type=sa.DateTime(timezone=True),
        server_default=None,
        existing_nullable=False,
    )
