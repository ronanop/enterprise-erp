"""Append-only ESS/HR punch events with GPS + platform history."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0705_hr_attendance_punch_event"
down_revision: str | Sequence[str] | None = "0704_hr_ess_face_settings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "hr_attendance_punch_event",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("attendance_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("punch_action", sa.String(length=20), nullable=False),
        sa.Column("punched_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("latitude", sa.Numeric(10, 7), nullable=True),
        sa.Column("longitude", sa.Numeric(10, 7), nullable=True),
        sa.Column("client_platform", sa.String(length=20), nullable=True),
        sa.Column(
            "client_channel",
            sa.String(length=30),
            nullable=False,
            server_default="ess_app",
        ),
        sa.Column(
            "capture_mode",
            sa.String(length=30),
            nullable=False,
            server_default="none",
        ),
        sa.Column("face_match_score", sa.Numeric(6, 4), nullable=True),
        sa.Column(
            "source",
            sa.String(length=30),
            nullable=False,
            server_default="mobile",
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column(
            "is_deleted",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint(
            "punch_action IN ('check_in','check_out')",
            name="ck_hr_att_punch_action",
        ),
        sa.CheckConstraint(
            "client_platform IS NULL OR client_platform IN ('ios','android','web')",
            name="ck_hr_att_punch_platform",
        ),
        sa.CheckConstraint(
            "capture_mode IN ('face_match','none')",
            name="ck_hr_att_punch_capture",
        ),
        sa.CheckConstraint(
            "source IN ('manual','biometric','mobile','web','device')",
            name="ck_hr_att_punch_source",
        ),
        sa.ForeignKeyConstraint(
            ["attendance_id"],
            ["hr.hr_attendance.id"],
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["employee_id"],
            ["master.master_employee.id"],
            ondelete="RESTRICT",
        ),
        schema="hr",
    )
    op.create_index(
        "ix_hr_att_punch_emp_punched",
        "hr_attendance_punch_event",
        ["employee_id", "punched_at"],
        schema="hr",
    )
    op.create_index(
        "ix_hr_att_punch_attendance",
        "hr_attendance_punch_event",
        ["attendance_id"],
        schema="hr",
    )
    op.create_index(
        "ix_hr_att_punch_tenant_company",
        "hr_attendance_punch_event",
        ["tenant_id", "company_id"],
        schema="hr",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_hr_att_punch_tenant_company",
        table_name="hr_attendance_punch_event",
        schema="hr",
    )
    op.drop_index(
        "ix_hr_att_punch_attendance",
        table_name="hr_attendance_punch_event",
        schema="hr",
    )
    op.drop_index(
        "ix_hr_att_punch_emp_punched",
        table_name="hr_attendance_punch_event",
        schema="hr",
    )
    op.drop_table("hr_attendance_punch_event", schema="hr")
