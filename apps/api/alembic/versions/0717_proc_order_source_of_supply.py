"""Purchase order place of supply (vendor GST state) for IGST vs CGST+SGST on the PDF.

Revision ID: 0717_proc_order_supply_state
Revises: 0716_proc_order_freight
Create Date: 2026-12-11
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0717_proc_order_supply_state"
down_revision: str | Sequence[str] | None = "0716_proc_order_freight"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS source_of_supply VARCHAR(100)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS source_of_supply")
