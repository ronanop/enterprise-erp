"""Allow TDS-only settlements (amount can be 0 when TDS > 0).

Revision ID: 0709_settlement_amount_allow_tds_only
Revises: 0708_settlement_tds_bank_billed_amount
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0709_settlement_amount_allow_tds_only"
down_revision: str | Sequence[str] | None = "0708_settlement_tds_bank_billed_amount"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "procurement"
_TABLE = "proc_obligation_settlement"
_CONSTRAINT = "ck_proc_obl_settlement_amount"


def upgrade() -> None:
    # Excel import / settlement UI can record TDS-only rows (cash amount = 0).
    op.execute(
        f'ALTER TABLE {_SCHEMA}.{_TABLE} DROP CONSTRAINT IF EXISTS {_CONSTRAINT}'
    )
    op.create_check_constraint(
        _CONSTRAINT,
        _TABLE,
        "amount >= 0 AND tds_amount >= 0 AND (amount > 0 OR tds_amount > 0)",
        schema=_SCHEMA,
    )


def downgrade() -> None:
    op.execute(
        f'ALTER TABLE {_SCHEMA}.{_TABLE} DROP CONSTRAINT IF EXISTS {_CONSTRAINT}'
    )
    op.create_check_constraint(
        _CONSTRAINT,
        _TABLE,
        "amount > 0",
        schema=_SCHEMA,
    )
