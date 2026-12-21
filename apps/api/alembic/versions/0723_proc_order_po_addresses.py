"""Persist company billing/shipping address chosen on Create PO.

Revision ID: 0723_proc_order_po_addresses
Revises: 0722_proc_delivery_challan
Create Date: 2026-12-21
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0723_proc_order_po_addresses"
down_revision: str | Sequence[str] | None = "0722_proc_delivery_challan"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS billing_address TEXT"
    )
    op.execute(
        "ALTER TABLE procurement.proc_order_header "
        "ADD COLUMN IF NOT EXISTS shipping_address TEXT"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS shipping_address")
    op.execute("ALTER TABLE procurement.proc_order_header DROP COLUMN IF EXISTS billing_address")
