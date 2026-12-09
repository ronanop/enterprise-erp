"""Add IUT workflow stage between SCM and Onsite Delivery."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0707_prj_site_iut_stage"
down_revision: str | Sequence[str] | None = "0706_prj_project_program_code"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "prj_site_installation"
SCHEMA = "project"

_STAGES = (
    "'intake','assignment','survey','scm','iut','onsite',"
    "'onsite_delivery','material_handover',"
    "'installation','acceptance','completed'"
)

_PREV_STAGES = (
    "'intake','assignment','survey','scm','onsite',"
    "'onsite_delivery','material_handover',"
    "'installation','acceptance','completed'"
)


def upgrade() -> None:
    op.drop_constraint("ck_prj_site_workflow_stage", TABLE, schema=SCHEMA)
    op.create_check_constraint(
        "ck_prj_site_workflow_stage",
        TABLE,
        f"workflow_stage IN ({_STAGES})",
        schema=SCHEMA,
    )

    op.add_column(
        TABLE,
        sa.Column("iut_assignee_employee_id", sa.UUID(), nullable=True),
        schema=SCHEMA,
    )
    op.create_foreign_key(
        "fk_prj_site_iut_assignee",
        TABLE,
        "master_employee",
        ["iut_assignee_employee_id"],
        ["id"],
        source_schema=SCHEMA,
        referent_schema="master",
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_prj_site_iut_assignee",
        TABLE,
        ["iut_assignee_employee_id"],
        schema=SCHEMA,
    )

    op.add_column(
        TABLE,
        sa.Column("iut_attachment_name", sa.String(length=255), nullable=True),
        schema=SCHEMA,
    )
    op.add_column(
        TABLE,
        sa.Column("iut_progress_status", sa.String(length=40), nullable=True),
        schema=SCHEMA,
    )
    op.add_column(TABLE, sa.Column("iut_remarks", sa.Text(), nullable=True), schema=SCHEMA)
    op.add_column(TABLE, sa.Column("iut_assigned_date", sa.Date(), nullable=True), schema=SCHEMA)
    op.add_column(TABLE, sa.Column("iut_finished_date", sa.Date(), nullable=True), schema=SCHEMA)


def downgrade() -> None:
    op.execute(
        sa.text(
            f"""
            UPDATE {SCHEMA}.{TABLE}
            SET workflow_stage = 'onsite_delivery'
            WHERE workflow_stage = 'iut'
            """
        )
    )
    op.drop_index("ix_prj_site_iut_assignee", table_name=TABLE, schema=SCHEMA)
    op.drop_constraint("fk_prj_site_iut_assignee", TABLE, schema=SCHEMA, type_="foreignkey")
    for col in (
        "iut_finished_date",
        "iut_assigned_date",
        "iut_remarks",
        "iut_progress_status",
        "iut_attachment_name",
        "iut_assignee_employee_id",
    ):
        op.drop_column(TABLE, col, schema=SCHEMA)

    op.drop_constraint("ck_prj_site_workflow_stage", TABLE, schema=SCHEMA)
    op.create_check_constraint(
        "ck_prj_site_workflow_stage",
        TABLE,
        f"workflow_stage IN ({_PREV_STAGES})",
        schema=SCHEMA,
    )
