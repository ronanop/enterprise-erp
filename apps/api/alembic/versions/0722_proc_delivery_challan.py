"""Shared delivery challan / billing queue (tenant-wide Billing/DC list).

Revision ID: 0722_proc_delivery_challan
Revises: 0721_crm_ovf_scm_reject_clone
Create Date: 2026-12-18
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0722_proc_delivery_challan"
down_revision: str | Sequence[str] | None = "0721_crm_ovf_scm_reject_clone"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "proc_delivery_challan",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("tenant_id", sa.UUID(), nullable=False),
        sa.Column("company_id", sa.UUID(), nullable=False),
        sa.Column("branch_id", sa.UUID(), nullable=False),
        sa.Column("order_header_id", sa.UUID(), nullable=True),
        sa.Column("batch_key", sa.String(length=180), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False, server_default="delivery_challan"),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="pending"),
        sa.Column("source", sa.String(length=32), nullable=False, server_default="po_grn_stock"),
        sa.Column("challan_number", sa.String(length=80), nullable=True),
        sa.Column("challan_date", sa.Date(), nullable=True),
        sa.Column("purchase_order_number", sa.String(length=100), nullable=False, server_default=""),
        sa.Column("vendor_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("customer_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("items_summary", sa.String(length=500), nullable=False, server_default=""),
        sa.Column("grn_number", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("stock_unit_ids", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("payload", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("consumed_at", sa.Text(), nullable=True),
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
        schema="procurement",
    )
    op.create_index(
        "ix_proc_delivery_challan_tenant_id",
        "proc_delivery_challan",
        ["tenant_id"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_delivery_challan_order_header_id",
        "proc_delivery_challan",
        ["order_header_id"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_delivery_challan_batch_key",
        "proc_delivery_challan",
        ["batch_key"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_delivery_challan_kind",
        "proc_delivery_challan",
        ["kind"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_delivery_challan_status",
        "proc_delivery_challan",
        ["status"],
        unique=False,
        schema="procurement",
    )
    op.execute(
        """
        CREATE UNIQUE INDEX uk_proc_dc_tenant_batch_kind
        ON procurement.proc_delivery_challan (tenant_id, batch_key, kind)
        WHERE is_deleted = false
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS procurement.uk_proc_dc_tenant_batch_kind")
    op.drop_index(
        "ix_proc_delivery_challan_status",
        table_name="proc_delivery_challan",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_delivery_challan_kind",
        table_name="proc_delivery_challan",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_delivery_challan_batch_key",
        table_name="proc_delivery_challan",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_delivery_challan_order_header_id",
        table_name="proc_delivery_challan",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_delivery_challan_tenant_id",
        table_name="proc_delivery_challan",
        schema="procurement",
    )
    op.drop_table("proc_delivery_challan", schema="procurement")
