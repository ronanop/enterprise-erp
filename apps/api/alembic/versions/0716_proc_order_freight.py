"""Purchase order freight charge (amount + GST rate) for the PO PDF.

Revision ID: 0716_proc_order_freight
Revises: 0715_proc_fin_list_indexes
Create Date: 2026-12-11
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0716_proc_order_freight"
down_revision: str | Sequence[str] | None = "0715_proc_fin_list_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS freight_amount NUMERIC(18,4) NOT NULL DEFAULT 0"
    )
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS freight_tax_rate NUMERIC(7,3) NOT NULL DEFAULT 0"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS freight_tax_rate")
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS freight_amount")
