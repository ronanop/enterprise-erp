"""TDS / bank on settlements; billed amount on customer deliveries.

Revision ID: 0708_settlement_tds_bank_billed_amount
Revises: 0707_proc_obligation_settlement
"""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

import sqlalchemy as sa
from alembic import op

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from helpers import add_column_if_missing  # noqa: E402

revision: str = "0708_settlement_tds_bank_billed_amount"
down_revision: str | Sequence[str] | None = "0707_proc_obligation_settlement"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "procurement"


def upgrade() -> None:
    add_column_if_missing(
        "proc_obligation_settlement",
        sa.Column("tds_amount", sa.Numeric(18, 4), nullable=False, server_default="0"),
        schema=_SCHEMA,
    )
    add_column_if_missing(
        "proc_obligation_settlement",
        sa.Column("bank_code", sa.String(length=40), nullable=True),
        schema=_SCHEMA,
    )
    add_column_if_missing(
        "proc_customer_delivery",
        sa.Column("billed_amount", sa.Numeric(18, 4), nullable=True),
        schema=_SCHEMA,
    )


def downgrade() -> None:
    bind = op.get_bind()
    from helpers import column_exists

    if column_exists(bind, "proc_obligation_settlement", "bank_code", schema=_SCHEMA):
        op.drop_column("proc_obligation_settlement", "bank_code", schema=_SCHEMA)
    if column_exists(bind, "proc_obligation_settlement", "tds_amount", schema=_SCHEMA):
        op.drop_column("proc_obligation_settlement", "tds_amount", schema=_SCHEMA)
    if column_exists(bind, "proc_customer_delivery", "billed_amount", schema=_SCHEMA):
        op.drop_column("proc_customer_delivery", "billed_amount", schema=_SCHEMA)
