"""Line-level vendor invoice / DC splits captured at GRN.

Revision ID: 0726_proc_grn_doc_split
Revises: 0725_merge_settlement_crm_backlog
Create Date: 2026-12-22
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0726_proc_grn_doc_split"
down_revision: str | Sequence[str] | None = "0725_merge_settlement_crm_backlog"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "proc_grn_doc_split",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("tenant_id", sa.UUID(), nullable=False),
        sa.Column("company_id", sa.UUID(), nullable=False),
        sa.Column("branch_id", sa.UUID(), nullable=False),
        sa.Column("order_header_id", sa.UUID(), nullable=False),
        sa.Column("vendor_dispatch_id", sa.UUID(), nullable=False),
        sa.Column("receipt_batch_id", sa.UUID(), nullable=True),
        sa.Column("order_line_id", sa.UUID(), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("quantity", sa.Numeric(18, 4), nullable=False),
        sa.Column("invoice_number", sa.String(length=80), nullable=True),
        sa.Column("dc_number", sa.String(length=80), nullable=True),
        sa.Column(
            "attachment_refs",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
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
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["foundation.sec_tenant.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["company_id"], ["organization.org_company.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["branch_id"], ["organization.org_branch.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["order_header_id"],
            ["procurement.proc_order_header.id"],
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["vendor_dispatch_id"],
            ["procurement.proc_vendor_dispatch.id"],
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["receipt_batch_id"],
            ["procurement.proc_order_receipt_batch.id"],
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["order_line_id"],
            ["procurement.proc_order_line.id"],
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("quantity > 0", name="ck_proc_gds_qty"),
        schema="procurement",
    )
    op.create_index(
        "ix_proc_grn_doc_split_order_header_id",
        "proc_grn_doc_split",
        ["order_header_id"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_grn_doc_split_vendor_dispatch_id",
        "proc_grn_doc_split",
        ["vendor_dispatch_id"],
        unique=False,
        schema="procurement",
    )
    op.create_index(
        "ix_proc_grn_doc_split_receipt_batch_id",
        "proc_grn_doc_split",
        ["receipt_batch_id"],
        unique=False,
        schema="procurement",
    )


def downgrade() -> None:
    op.drop_index(
        "ix_proc_grn_doc_split_receipt_batch_id",
        table_name="proc_grn_doc_split",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_grn_doc_split_vendor_dispatch_id",
        table_name="proc_grn_doc_split",
        schema="procurement",
    )
    op.drop_index(
        "ix_proc_grn_doc_split_order_header_id",
        table_name="proc_grn_doc_split",
        schema="procurement",
    )
    op.drop_table("proc_grn_doc_split", schema="procurement")
