"""CRM sales target table for quota vs achievement.

Revision ID: 0712_crm_sales_target
Revises: 0711_crm_list_search_indexes
Create Date: 2026-12-07

Admin-only sales person quarterly targets (Apr–Mar FY). ISR targets excluded
in application validation.
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0712_crm_sales_target"
down_revision: str | Sequence[str] | None = "0711_crm_list_search_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SCHEMA = "crm"


def upgrade() -> None:
    op.create_table(
        "crm_sales_target",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("fiscal_year", sa.Integer(), nullable=False),
        sa.Column("quarter", sa.String(length=2), nullable=False),
        sa.Column("target_amount", sa.Numeric(18, 4), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.CheckConstraint("quarter IN ('Q1','Q2','Q3','Q4')", name="ck_crm_sales_target_quarter"),
        sa.ForeignKeyConstraint(
            ["employee_id"],
            ["master.master_employee.id"],
            name="fk_crm_sales_target_employee",
            ondelete="RESTRICT",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_crm_sales_target_tenant_company",
        "crm_sales_target",
        ["tenant_id", "company_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_crm_sales_target_employee_fy",
        "crm_sales_target",
        ["employee_id", "fiscal_year", "quarter"],
        schema=SCHEMA,
    )
    op.execute(
        f"""
        CREATE UNIQUE INDEX uk_crm_sales_target_emp_fy_q
        ON {SCHEMA}.crm_sales_target (tenant_id, employee_id, fiscal_year, quarter)
        WHERE is_deleted = false
        """
    )


def downgrade() -> None:
    op.execute(f"DROP INDEX IF EXISTS {SCHEMA}.uk_crm_sales_target_emp_fy_q")
    op.drop_index("ix_crm_sales_target_employee_fy", table_name="crm_sales_target", schema=SCHEMA)
    op.drop_index("ix_crm_sales_target_tenant_company", table_name="crm_sales_target", schema=SCHEMA)
    op.drop_table("crm_sales_target", schema=SCHEMA)
