"""Customer deliveries synced from the Delivery Status screen (feeds Finance AR).

Revision ID: 0706_proc_customer_delivery
Revises: 0700_crm_quote_ovf_item_code, 0705_hr_attendance_punch_event
"""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

import sqlalchemy as sa
from alembic import op

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from helpers import table_exists  # noqa: E402

revision: str = "0706_proc_customer_delivery"
down_revision: str | Sequence[str] | None = (
    "0700_crm_quote_ovf_item_code",
    "0705_hr_attendance_punch_event",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "procurement"
_TABLE = "proc_customer_delivery"


def upgrade() -> None:
    bind = op.get_bind()
    if table_exists(bind, _TABLE, schema=_SCHEMA):
        return
    op.create_table(
        _TABLE,
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("tenant_id", sa.UUID(), nullable=False),
        sa.Column("company_id", sa.UUID(), nullable=False),
        sa.Column("branch_id", sa.UUID(), nullable=False),
        sa.Column("challan_id", sa.String(length=80), nullable=False),
        sa.Column("order_header_id", sa.UUID(), nullable=True),
        sa.Column("purchase_order_number", sa.String(length=100), nullable=False),
        sa.Column("grn_summary", sa.String(length=255), nullable=False),
        sa.Column("customer_name", sa.String(length=255), nullable=False),
        sa.Column("quantity", sa.Numeric(18, 4), nullable=True),
        sa.Column("invoice_number", sa.String(length=80), nullable=True),
        sa.Column("invoice_date", sa.Date(), nullable=True),
        sa.Column("delivered_on", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("created_by", sa.UUID(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("updated_by", sa.UUID(), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", sa.UUID(), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["foundation.sec_tenant.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["company_id"], ["organization.org_company.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["branch_id"], ["organization.org_branch.id"], ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id"),
        schema=_SCHEMA,
    )
    for column in ("tenant_id", "challan_id", "order_header_id", "status"):
        op.create_index(
            f"ix_{_TABLE}_{column}", _TABLE, [column], unique=False, schema=_SCHEMA
        )
    op.execute(
        f"""
        CREATE UNIQUE INDEX uk_proc_cust_delivery_tenant_challan
          ON {_SCHEMA}.{_TABLE} (tenant_id, challan_id)
          WHERE is_deleted = false
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if not table_exists(bind, _TABLE, schema=_SCHEMA):
        return
    op.execute(f"DROP INDEX IF EXISTS {_SCHEMA}.uk_proc_cust_delivery_tenant_challan")
    for column in ("status", "order_header_id", "challan_id", "tenant_id"):
        op.drop_index(f"ix_{_TABLE}_{column}", table_name=_TABLE, schema=_SCHEMA)
    op.drop_table(_TABLE, schema=_SCHEMA)
