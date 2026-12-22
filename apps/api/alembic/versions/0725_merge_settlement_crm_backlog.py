"""Merge Alembic heads: settlement TDS + CRM accounts backlog."""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0725_merge_settlement_crm_backlog"
down_revision: str | Sequence[str] | None = (
    "0709_settlement_amount_allow_tds_only",
    "0724_crm_accounts_backlog",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
