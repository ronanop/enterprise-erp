"""Add Excel Project Code (program_code) on projects and PO queue handoffs."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0706_prj_project_program_code"
down_revision: str | Sequence[str] | None = "0508_crm_company_access"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "prj_project",
        sa.Column("program_code", sa.String(length=80), nullable=True),
        schema="project",
    )
    op.create_index(
        "ix_prj_project_program_code",
        "prj_project",
        ["company_id", "program_code"],
        unique=False,
        schema="project",
    )
    op.add_column(
        "prj_po_queue_handoff",
        sa.Column("program_code", sa.String(length=80), nullable=True),
        schema="project",
    )
    op.create_index(
        "ix_prj_po_queue_handoff_program_code",
        "prj_po_queue_handoff",
        ["program_code"],
        unique=False,
        schema="project",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_prj_po_queue_handoff_program_code",
        table_name="prj_po_queue_handoff",
        schema="project",
    )
    op.drop_column("prj_po_queue_handoff", "program_code", schema="project")
    op.drop_index(
        "ix_prj_project_program_code",
        table_name="prj_project",
        schema="project",
    )
    op.drop_column("prj_project", "program_code", schema="project")
