"""Purchase order can link additional OVFs when SCM combines several into one PO.

Revision ID: 0719_proc_order_linked_ovfs
Revises: 0718_crm_ovf_scm_queue_index
Create Date: 2026-12-12
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0719_proc_order_linked_ovfs"
down_revision: str | Sequence[str] | None = "0718_crm_ovf_scm_queue_index"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS linked_ovf_ids UUID[] NULL"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_proc_oh_linked_ovf_ids "
        "ON procurement.proc_order_header USING GIN (linked_ovf_ids) "
        "WHERE is_deleted IS FALSE AND linked_ovf_ids IS NOT NULL"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS procurement.ix_proc_oh_linked_ovf_ids")
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS linked_ovf_ids")
