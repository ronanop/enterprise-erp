"""Invoice generation jobs keyed per GRN item split.

Revision ID: 0727_proc_igt_grn_doc_split
Revises: 0726_proc_grn_doc_split
Create Date: 2026-12-23
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0727_proc_igt_grn_doc_split"
down_revision: str | Sequence[str] | None = "0726_proc_grn_doc_split"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "proc_invoice_generation_task",
        sa.Column("grn_doc_split_id", postgresql.UUID(as_uuid=True), nullable=True),
        schema="procurement",
    )
    op.create_foreign_key(
        "fk_proc_igt_grn_doc_split",
        "proc_invoice_generation_task",
        "proc_grn_doc_split",
        ["grn_doc_split_id"],
        ["id"],
        source_schema="procurement",
        referent_schema="procurement",
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_proc_igt_grn_doc_split_id",
        "proc_invoice_generation_task",
        ["grn_doc_split_id"],
        schema="procurement",
    )
    op.execute("DROP INDEX IF EXISTS procurement.uk_proc_igt_tenant_batch_assignee")
    op.execute(
        """
        CREATE UNIQUE INDEX uk_proc_igt_tenant_batch_split_assignee
          ON procurement.proc_invoice_generation_task
            (
              tenant_id,
              receipt_batch_id,
              assigned_user_id,
              COALESCE(
                grn_doc_split_id,
                '00000000-0000-0000-0000-000000000000'::uuid
              )
            )
          WHERE is_deleted = false
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS procurement.uk_proc_igt_tenant_batch_split_assignee")
    op.execute(
        """
        CREATE UNIQUE INDEX uk_proc_igt_tenant_batch_assignee
          ON procurement.proc_invoice_generation_task
            (tenant_id, receipt_batch_id, assigned_user_id)
          WHERE is_deleted = false
        """
    )
    op.drop_index(
        "ix_proc_igt_grn_doc_split_id",
        table_name="proc_invoice_generation_task",
        schema="procurement",
    )
    op.drop_constraint(
        "fk_proc_igt_grn_doc_split",
        "proc_invoice_generation_task",
        schema="procurement",
        type_="foreignkey",
    )
    op.drop_column(
        "proc_invoice_generation_task",
        "grn_doc_split_id",
        schema="procurement",
    )
