"""Payslip email send queue (batch + per-slip items).

Revision ID: 0004_payslip_send_queue
Revises: 0003_asset_sync
Create Date: 2026-12-21

Queues monthly salary-slip emails so a bulk send does not run inside the
HTTP request. Each item tracks one employee slip and its send outcome.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004_payslip_send_queue"
down_revision: Union[str, Sequence[str], None] = "0003_asset_sync"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_AUDIT = [
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
    sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
    sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
    sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
]


def upgrade() -> None:
    op.create_table(
        "pay_payslip_send_batch",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("month_key", sa.String(7), nullable=False),
        sa.Column("entity_scope", sa.String(10), nullable=False, server_default="one"),
        sa.Column("target_company_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("resend", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("status", sa.String(30), nullable=False, server_default="queued"),
        sa.Column("total_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("queued_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sent_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("failed_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("skipped_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        *_AUDIT,
        sa.CheckConstraint(
            "entity_scope IN ('one','all')",
            name="ck_pay_payslip_send_batch_scope",
        ),
        sa.CheckConstraint(
            "status IN ('queued','running','completed','failed')",
            name="ck_pay_payslip_send_batch_status",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["foundation.sec_tenant.id"],
            name="fk_pay_payslip_send_batch_tenant",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["company_id"],
            ["organization.org_company.id"],
            name="fk_pay_payslip_send_batch_company",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["branch_id"],
            ["organization.org_branch.id"],
            name="fk_pay_payslip_send_batch_branch",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["target_company_id"],
            ["organization.org_company.id"],
            name="fk_pay_payslip_send_batch_target_company",
            ondelete="RESTRICT",
        ),
        schema="payroll",
    )
    op.create_index(
        "ix_pay_payslip_send_batch_tenant",
        "pay_payslip_send_batch",
        ["tenant_id"],
        schema="payroll",
    )
    op.create_index(
        "ix_pay_payslip_send_batch_month",
        "pay_payslip_send_batch",
        ["tenant_id", "month_key", "status"],
        schema="payroll",
    )

    op.create_table(
        "pay_payslip_send_item",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("payslip_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("month_key", sa.String(7), nullable=False),
        sa.Column("employee_code", sa.String(50), nullable=True),
        sa.Column("employee_name", sa.String(200), nullable=True),
        sa.Column("entity_name", sa.String(255), nullable=True),
        sa.Column("recipient_email", sa.String(255), nullable=True),
        sa.Column("status", sa.String(30), nullable=False, server_default="queued"),
        sa.Column("attempt_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("notification_event_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *_AUDIT,
        sa.CheckConstraint(
            "status IN ('queued','sending','sent','failed','skipped')",
            name="ck_pay_payslip_send_item_status",
        ),
        sa.UniqueConstraint("batch_id", "payslip_id", name="uk_pay_payslip_send_item_batch_slip"),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["foundation.sec_tenant.id"],
            name="fk_pay_payslip_send_item_tenant",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["company_id"],
            ["organization.org_company.id"],
            name="fk_pay_payslip_send_item_company",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["branch_id"],
            ["organization.org_branch.id"],
            name="fk_pay_payslip_send_item_branch",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["payroll.pay_payslip_send_batch.id"],
            name="fk_pay_payslip_send_item_batch",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["payslip_id"],
            ["payroll.pay_payslip.id"],
            name="fk_pay_payslip_send_item_payslip",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["employee_id"],
            ["master.master_employee.id"],
            name="fk_pay_payslip_send_item_employee",
            ondelete="RESTRICT",
        ),
        schema="payroll",
    )
    op.create_index(
        "ix_pay_payslip_send_item_batch",
        "pay_payslip_send_item",
        ["batch_id", "status"],
        schema="payroll",
    )
    op.create_index(
        "ix_pay_payslip_send_item_month",
        "pay_payslip_send_item",
        ["tenant_id", "month_key", "company_id"],
        schema="payroll",
    )
    op.create_index(
        "ix_pay_payslip_send_item_payslip",
        "pay_payslip_send_item",
        ["payslip_id"],
        schema="payroll",
    )


def downgrade() -> None:
    op.drop_index("ix_pay_payslip_send_item_payslip", table_name="pay_payslip_send_item", schema="payroll")
    op.drop_index("ix_pay_payslip_send_item_month", table_name="pay_payslip_send_item", schema="payroll")
    op.drop_index("ix_pay_payslip_send_item_batch", table_name="pay_payslip_send_item", schema="payroll")
    op.drop_table("pay_payslip_send_item", schema="payroll")
    op.drop_index("ix_pay_payslip_send_batch_month", table_name="pay_payslip_send_batch", schema="payroll")
    op.drop_index("ix_pay_payslip_send_batch_tenant", table_name="pay_payslip_send_batch", schema="payroll")
    op.drop_table("pay_payslip_send_batch", schema="payroll")
