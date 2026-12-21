"""CRM OVF: SCM reject state + clone lineage.

Revision ID: 0721_crm_ovf_scm_reject_clone
Revises: 0720_crm_meeting_oem_id
Create Date: 2026-12-17

- blueprint_state gains rejected_scm (immutable history after SCM reject)
- scm_reject_* audit columns + cloned_from_ovf_id for CRM clone/resubmit
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0721_crm_ovf_scm_reject_clone"
down_revision: str | Sequence[str] | None = "0720_crm_meeting_oem_id"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "crm_ovf",
        sa.Column("scm_rejected_at", sa.DateTime(timezone=True), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("scm_rejected_by", sa.Uuid(), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("scm_reject_reason", sa.Text(), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("cloned_from_ovf_id", sa.Uuid(), nullable=True),
        schema="crm",
    )
    op.create_foreign_key(
        "fk_crm_ovf_cloned_from_ovf_id",
        "crm_ovf",
        "crm_ovf",
        ["cloned_from_ovf_id"],
        ["id"],
        source_schema="crm",
        referent_schema="crm",
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_crm_ovf_cloned_from_ovf_id",
        "crm_ovf",
        ["cloned_from_ovf_id"],
        unique=False,
        schema="crm",
    )

    op.drop_constraint("ck_crm_ovf_blueprint_state", "crm_ovf", schema="crm", type_="check")
    op.create_check_constraint(
        "ck_crm_ovf_blueprint_state",
        "crm_ovf",
        "blueprint_state IN ("
        "'draft','approval','approved','shared_scm','deal_won','rejected_scm')",
        schema="crm",
    )


def downgrade() -> None:
    op.execute(
        """
        UPDATE crm.crm_ovf
        SET blueprint_state = 'shared_scm'
        WHERE blueprint_state = 'rejected_scm'
        """
    )
    op.drop_constraint("ck_crm_ovf_blueprint_state", "crm_ovf", schema="crm", type_="check")
    op.create_check_constraint(
        "ck_crm_ovf_blueprint_state",
        "crm_ovf",
        "blueprint_state IN ('draft','approval','approved','shared_scm','deal_won')",
        schema="crm",
    )
    op.drop_index("ix_crm_ovf_cloned_from_ovf_id", table_name="crm_ovf", schema="crm")
    op.drop_constraint("fk_crm_ovf_cloned_from_ovf_id", "crm_ovf", schema="crm", type_="foreignkey")
    op.drop_column("crm_ovf", "cloned_from_ovf_id", schema="crm")
    op.drop_column("crm_ovf", "scm_reject_reason", schema="crm")
    op.drop_column("crm_ovf", "scm_rejected_by", schema="crm")
    op.drop_column("crm_ovf", "scm_rejected_at", schema="crm")
