"""Index CRM OVFs shared to SCM for the Procurement SCM queue.

Revision ID: 0718_crm_ovf_scm_queue_index
Revises: 0717_proc_order_source_of_supply
Create Date: 2026-12-11

Guarded CREATE INDEX IF NOT EXISTS so re-runs are safe.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0718_crm_ovf_scm_queue_index"
down_revision: str | Sequence[str] | None = "0717_proc_order_source_of_supply"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
          IF to_regclass('crm.crm_ovf') IS NOT NULL THEN
            CREATE INDEX IF NOT EXISTS ix_crm_ovf_shared_scm_queue
              ON crm.crm_ovf (company_id, updated_at DESC)
              WHERE is_deleted IS FALSE
                AND shared_to_scm IS TRUE
                AND blueprint_state IN ('shared_scm', 'deal_won');
          END IF;
        END $$;
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS crm.ix_crm_ovf_shared_scm_queue")
