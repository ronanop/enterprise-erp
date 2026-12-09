"""CRM company account access grants + access requests."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0508_crm_company_access"
# Linearize after current main tip (HR attendance chain already includes 0507_inc).
down_revision: str | None = "0710_hr_att_checked_in_status"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "crm_company_access",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "company_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("crm.crm_company.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("member_role", sa.String(length=30), nullable=True),
        sa.Column("source", sa.String(length=30), nullable=False, server_default="admin_tag"),
        sa.Column("granted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("granted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint(
            "source IN ('admin_tag','request_approved','creator')",
            name="ck_crm_company_access_source",
        ),
        sa.CheckConstraint(
            "member_role IS NULL OR member_role IN ('sales','isr','other')",
            name="ck_crm_company_access_member_role",
        ),
        sa.UniqueConstraint(
            "company_account_id",
            "user_id",
            name="uk_crm_company_access_account_user",
        ),
        schema="crm",
    )
    op.create_index(
        "ix_crm_company_access_company_account_id",
        "crm_company_access",
        ["company_account_id"],
        schema="crm",
    )
    op.create_index(
        "ix_crm_company_access_user_id",
        "crm_company_access",
        ["user_id"],
        schema="crm",
    )

    op.create_table(
        "crm_company_access_request",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "company_account_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("crm.crm_company.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("requested_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False, server_default="pending"),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("decided_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decision_remark", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("company_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("branch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('pending','approved','rejected','cancelled')",
            name="ck_crm_company_access_request_status",
        ),
        schema="crm",
    )
    op.create_index(
        "ix_crm_company_access_request_company_account_id",
        "crm_company_access_request",
        ["company_account_id"],
        schema="crm",
    )
    op.create_index(
        "ix_crm_company_access_request_requested_by",
        "crm_company_access_request",
        ["requested_by"],
        schema="crm",
    )
    op.create_index(
        "ix_crm_company_access_request_status",
        "crm_company_access_request",
        ["status"],
        schema="crm",
    )


def downgrade() -> None:
    op.drop_table("crm_company_access_request", schema="crm")
    op.drop_table("crm_company_access", schema="crm")
