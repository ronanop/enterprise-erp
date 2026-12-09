"""Allow attendance_status checked_in (arrived, under half-day hours)."""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0710_hr_att_checked_in_status"
down_revision: str | Sequence[str] | None = "0709_hr_employee_social_photo"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint("ck_hr_att_day_status", "hr_attendance", schema="hr", type_="check")
    op.create_check_constraint(
        "ck_hr_att_day_status",
        "hr_attendance",
        "attendance_status IN ('present','absent','half_day','work_from_home',"
        "'holiday','late','week_off','on_duty','miss_punch','checked_in')",
        schema="hr",
    )


def downgrade() -> None:
    op.execute(
        "UPDATE hr.hr_attendance SET attendance_status = 'absent' "
        "WHERE attendance_status = 'checked_in'"
    )
    op.drop_constraint("ck_hr_att_day_status", "hr_attendance", schema="hr", type_="check")
    op.create_check_constraint(
        "ck_hr_att_day_status",
        "hr_attendance",
        "attendance_status IN ('present','absent','half_day','work_from_home',"
        "'holiday','late','week_off','on_duty','miss_punch')",
        schema="hr",
    )
