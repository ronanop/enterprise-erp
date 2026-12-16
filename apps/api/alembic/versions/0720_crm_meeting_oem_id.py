"""CRM meeting: optional OEM link for global meetings against OEM master.

Revision ID: 0720_crm_meeting_oem_id
Revises: 0719_proc_order_linked_ovfs
Create Date: 2026-12-16
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0720_crm_meeting_oem_id"
down_revision: str | Sequence[str] | None = "0719_proc_order_linked_ovfs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE crm.crm_meeting
        ADD COLUMN IF NOT EXISTS oem_id UUID NULL
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'fk_crm_mtg_oem'
          ) THEN
            ALTER TABLE crm.crm_meeting
              ADD CONSTRAINT fk_crm_mtg_oem
              FOREIGN KEY (oem_id) REFERENCES crm.crm_oem(id) ON DELETE RESTRICT;
          END IF;
        END $$;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_crm_mtg_oem_id ON crm.crm_meeting (oem_id)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS crm.ix_crm_mtg_oem_id")
    op.execute(
        """
        ALTER TABLE crm.crm_meeting
        DROP CONSTRAINT IF EXISTS fk_crm_mtg_oem
        """
    )
    op.execute("ALTER TABLE crm.crm_meeting DROP COLUMN IF EXISTS oem_id")
