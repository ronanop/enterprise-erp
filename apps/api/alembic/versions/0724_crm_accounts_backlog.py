"""CRM Accounts backlog: Lead Type RFP, OVF tracking/margins, team groups."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0724_crm_accounts_backlog"
down_revision: str | Sequence[str] | None = "0723_proc_order_po_addresses"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Lead Type (RFP / Non-RFP) + conditional tender fields
    op.add_column(
        "crm_lead",
        sa.Column("lead_type", sa.String(length=20), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_lead",
        sa.Column("bid_type", sa.String(length=20), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_lead",
        sa.Column("tender_id", sa.String(length=100), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_lead",
        sa.Column("submission_due_date", sa.Date(), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_lead",
        sa.Column("emd_amount", sa.Numeric(18, 4), nullable=True),
        schema="crm",
    )

    # Opportunity carries Presales owner for visibility after convert
    op.add_column(
        "crm_opportunity",
        sa.Column("presales_owner_id", postgresql.UUID(as_uuid=True), nullable=True),
        schema="crm",
    )
    op.create_index(
        "ix_crm_opportunity_presales_owner_id",
        "crm_opportunity",
        ["presales_owner_id"],
        unique=False,
        schema="crm",
    )

    # OVF distributor margins + order tracking
    op.add_column(
        "crm_ovf",
        sa.Column(
            "distributor_margins",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("so_number", sa.String(length=100), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("edd_warehouse", sa.Date(), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("edd_customer", sa.Date(), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_ovf",
        sa.Column("payment_delay_days", sa.Integer(), nullable=True),
        schema="crm",
    )

    # CRM team groups (North Team, etc.)
    op.create_table(
        "crm_team_group",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("code", sa.String(length=50), nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("lead_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default="true"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        schema="crm",
    )
    op.create_index(
        "ix_crm_team_group_tenant_code",
        "crm_team_group",
        ["tenant_id", "code"],
        unique=True,
        schema="crm",
        postgresql_where=sa.text("is_deleted = false"),
    )

    op.create_table(
        "crm_team_group_member",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("group_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("employee_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("role", sa.String(length=30), nullable=False, server_default="member"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="false"),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.ForeignKeyConstraint(["group_id"], ["crm.crm_team_group.id"], ondelete="CASCADE"),
        schema="crm",
    )
    op.create_index(
        "ix_crm_team_group_member_group_user",
        "crm_team_group_member",
        ["group_id", "user_id"],
        unique=True,
        schema="crm",
        postgresql_where=sa.text("is_deleted = false"),
    )


def downgrade() -> None:
    op.drop_table("crm_team_group_member", schema="crm")
    op.drop_table("crm_team_group", schema="crm")
    op.drop_column("crm_ovf", "payment_delay_days", schema="crm")
    op.drop_column("crm_ovf", "edd_customer", schema="crm")
    op.drop_column("crm_ovf", "edd_warehouse", schema="crm")
    op.drop_column("crm_ovf", "so_number", schema="crm")
    op.drop_column("crm_ovf", "distributor_margins", schema="crm")
    op.drop_index("ix_crm_opportunity_presales_owner_id", table_name="crm_opportunity", schema="crm")
    op.drop_column("crm_opportunity", "presales_owner_id", schema="crm")
    op.drop_column("crm_lead", "emd_amount", schema="crm")
    op.drop_column("crm_lead", "submission_due_date", schema="crm")
    op.drop_column("crm_lead", "tender_id", schema="crm")
    op.drop_column("crm_lead", "bid_type", schema="crm")
    op.drop_column("crm_lead", "lead_type", schema="crm")
