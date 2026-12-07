"""Settlements (payments / receipts) recorded against payables and receivables.

Revision ID: 0707_proc_obligation_settlement
Revises: 0706_proc_customer_delivery
"""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

import sqlalchemy as sa
from alembic import op

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from helpers import table_exists  # noqa: E402

revision: str = "0707_proc_obligation_settlement"
down_revision: str | Sequence[str] | None = "0706_proc_customer_delivery"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SCHEMA = "procurement"
_TABLE = "proc_obligation_settlement"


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
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("obligation_id", sa.UUID(), nullable=False),
        sa.Column("order_header_id", sa.UUID(), nullable=True),
        sa.Column("challan_id", sa.String(length=80), nullable=True),
        sa.Column("amount", sa.Numeric(18, 4), nullable=False),
        sa.Column("currency_code", sa.String(length=3), nullable=False),
        sa.Column("exchange_rate", sa.Numeric(18, 8), nullable=False),
        sa.Column("settled_on", sa.Date(), nullable=False),
        sa.Column("reference", sa.String(length=120), nullable=True),
        sa.Column("remarks", sa.Text(), nullable=True),
        sa.Column("document_attachment_id", sa.UUID(), nullable=False),
        sa.Column("document_file_name", sa.String(length=255), nullable=False),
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
        sa.ForeignKeyConstraint(["branch_id"], ["organization.org_branch.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("amount > 0", name="ck_proc_obl_settlement_amount"),
        sa.CheckConstraint("kind IN ('payable', 'receivable')", name="ck_proc_obl_settlement_kind"),
        schema=_SCHEMA,
    )
    for column in (
        "tenant_id",
        "kind",
        "obligation_id",
        "order_header_id",
        "challan_id",
        "settled_on",
    ):
        op.create_index(f"ix_{_TABLE}_{column}", _TABLE, [column], unique=False, schema=_SCHEMA)


def downgrade() -> None:
    bind = op.get_bind()
    if not table_exists(bind, _TABLE, schema=_SCHEMA):
        return
    for column in (
        "settled_on",
        "challan_id",
        "order_header_id",
        "obligation_id",
        "kind",
        "tenant_id",
    ):
        op.drop_index(f"ix_{_TABLE}_{column}", table_name=_TABLE, schema=_SCHEMA)
    op.drop_table(_TABLE, schema=_SCHEMA)
