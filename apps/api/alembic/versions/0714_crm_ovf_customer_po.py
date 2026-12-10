"""CRM OVF customer POs: many customer PO / ship-to rows under one OVF.

Revision ID: 0714_crm_ovf_customer_po
Revises: 0713_foundation_hrms_realtime
Create Date: 2026-12-10

Adds ``crm.crm_ovf_customer_po`` (one row per customer PO + ship-to) and
``crm.crm_ovf_line.customer_po_id`` so lines bind to exactly one destination.
Backfills one child row per existing OVF from the header ``po_number`` /
``shipping_*`` (comma-separated legacy PO numbers become several rows flagged
``needs_review``) and attaches existing lines to the first row.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0714_crm_ovf_customer_po"
down_revision: str | Sequence[str] | None = "0713_foundation_hrms_realtime"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SCHEMA = "crm"
TABLE = "crm_ovf_customer_po"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("ovf_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("seq", sa.SmallInteger(), nullable=False, server_default="1"),
        sa.Column("po_number", sa.String(length=100), nullable=True),
        sa.Column("po_date", sa.Date(), nullable=True),
        sa.Column("shipping_address", sa.Text(), nullable=True),
        sa.Column("shipping_state", sa.String(length=100), nullable=True),
        sa.Column("shipping_country", sa.String(length=100), nullable=True),
        sa.Column("shipping_contact_person", sa.String(length=255), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("needs_review", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("freight_amount", sa.Numeric(18, 4), nullable=True),
        sa.Column("freight_medium", sa.String(length=20), nullable=True),
        sa.Column("freight_weight_kg", sa.Numeric(12, 3), nullable=True),
        sa.Column("freight_insurance", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("freight_requested_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("freight_provided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.CheckConstraint("seq >= 1", name="ck_crm_ovf_customer_po_seq"),
        sa.CheckConstraint(
            "freight_medium IS NULL OR freight_medium IN ('air','road','sea','courier')",
            name="ck_crm_ovf_customer_po_freight_medium",
        ),
        sa.ForeignKeyConstraint(["tenant_id"], ["foundation.sec_tenant.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["company_id"], ["organization.org_company.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["branch_id"], ["organization.org_branch.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["ovf_id"], ["crm.crm_ovf.id"], ondelete="CASCADE"),
        schema=SCHEMA,
    )
    for column in ("tenant_id", "company_id", "branch_id", "ovf_id"):
        op.create_index(
            f"ix_{TABLE}_{column}", TABLE, [column], schema=SCHEMA
        )
    op.execute(
        f"""
        CREATE UNIQUE INDEX uk_{TABLE}_ovf_seq
        ON {SCHEMA}.{TABLE} (ovf_id, seq)
        WHERE is_deleted = false
        """
    )

    op.add_column(
        "crm_ovf_line",
        sa.Column("customer_po_id", postgresql.UUID(as_uuid=True), nullable=True),
        schema=SCHEMA,
    )
    op.create_foreign_key(
        "fk_crm_ovf_line_customer_po",
        "crm_ovf_line",
        TABLE,
        ["customer_po_id"],
        ["id"],
        source_schema=SCHEMA,
        referent_schema=SCHEMA,
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_crm_ovf_line_customer_po_id",
        "crm_ovf_line",
        ["customer_po_id"],
        schema=SCHEMA,
    )

    op.add_column(
        "crm_approval_task",
        sa.Column("sub_entity_id", postgresql.UUID(as_uuid=True), nullable=True),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_crm_approval_task_sub_entity_id",
        "crm_approval_task",
        ["sub_entity_id"],
        schema=SCHEMA,
    )

    _backfill()


def _split_po_numbers(raw: str | None) -> list[str]:
    parts = [p.strip() for p in (raw or "").replace(";", ",").split(",")]
    return [p for p in parts if p]


def _backfill() -> None:
    bind = op.get_bind()
    ovfs = bind.execute(
        sa.text(
            f"""
            SELECT id, tenant_id, company_id, branch_id, po_number, po_date,
                   shipping_address, shipping_state, shipping_country,
                   shipping_contact_person, created_by
            FROM {SCHEMA}.crm_ovf
            WHERE is_deleted = false
            """
        )
    ).mappings().all()

    insert = sa.text(
        f"""
        INSERT INTO {SCHEMA}.{TABLE} (
            id, tenant_id, company_id, branch_id, ovf_id, seq, po_number, po_date,
            shipping_address, shipping_state, shipping_country, shipping_contact_person,
            needs_review, created_by, updated_by
        ) VALUES (
            :id, :tenant_id, :company_id, :branch_id, :ovf_id, :seq, :po_number, :po_date,
            :shipping_address, :shipping_state, :shipping_country, :shipping_contact_person,
            :needs_review, :created_by, :created_by
        )
        """
    )
    attach = sa.text(
        f"""
        UPDATE {SCHEMA}.crm_ovf_line
        SET customer_po_id = :po_id
        WHERE ovf_id = :ovf_id AND customer_po_id IS NULL
        """
    )

    for ovf in ovfs:
        numbers = _split_po_numbers(ovf["po_number"]) or [None]
        multi = len(numbers) > 1
        first_id: uuid.UUID | None = None
        for index, number in enumerate(numbers, start=1):
            row_id = uuid.uuid4()
            if first_id is None:
                first_id = row_id
            bind.execute(
                insert,
                {
                    "id": row_id,
                    "tenant_id": ovf["tenant_id"],
                    "company_id": ovf["company_id"],
                    "branch_id": ovf["branch_id"],
                    "ovf_id": ovf["id"],
                    "seq": index,
                    "po_number": number,
                    "po_date": ovf["po_date"],
                    "shipping_address": ovf["shipping_address"],
                    "shipping_state": ovf["shipping_state"],
                    "shipping_country": ovf["shipping_country"],
                    "shipping_contact_person": ovf["shipping_contact_person"],
                    "needs_review": multi,
                    "created_by": ovf["created_by"],
                },
            )
        bind.execute(attach, {"po_id": first_id, "ovf_id": ovf["id"]})


def downgrade() -> None:
    op.drop_index("ix_crm_approval_task_sub_entity_id", table_name="crm_approval_task", schema=SCHEMA)
    op.drop_column("crm_approval_task", "sub_entity_id", schema=SCHEMA)
    op.drop_index("ix_crm_ovf_line_customer_po_id", table_name="crm_ovf_line", schema=SCHEMA)
    op.drop_constraint("fk_crm_ovf_line_customer_po", "crm_ovf_line", schema=SCHEMA, type_="foreignkey")
    op.drop_column("crm_ovf_line", "customer_po_id", schema=SCHEMA)
    op.execute(f"DROP INDEX IF EXISTS {SCHEMA}.uk_{TABLE}_ovf_seq")
    for column in ("ovf_id", "branch_id", "company_id", "tenant_id"):
        op.drop_index(f"ix_{TABLE}_{column}", table_name=TABLE, schema=SCHEMA)
    op.drop_table(TABLE, schema=SCHEMA)
