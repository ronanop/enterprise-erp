"""Allow intermediate biometric punch_action=punch on punch events.

Revises the CRM/HR punch merge head so Coolify stays on a single upgrade path.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0708_hr_att_punch_action_punch"
down_revision: str | Sequence[str] | None = "0707_hr_att_punch_event_audit_defaults"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(
        "ck_hr_att_punch_action",
        "hr_attendance_punch_event",
        schema="hr",
        type_="check",
    )
    op.create_check_constraint(
        "ck_hr_att_punch_action",
        "hr_attendance_punch_event",
        "punch_action IN ('check_in','check_out','punch')",
        schema="hr",
    )


def downgrade() -> None:
    op.execute(
        "UPDATE hr.hr_attendance_punch_event "
        "SET punch_action = 'check_out' WHERE punch_action = 'punch'"
    )
    op.drop_constraint(
        "ck_hr_att_punch_action",
        "hr_attendance_punch_event",
        schema="hr",
        type_="check",
    )
    op.create_check_constraint(
        "ck_hr_att_punch_action",
        "hr_attendance_punch_event",
        "punch_action IN ('check_in','check_out')",
        schema="hr",
    )
