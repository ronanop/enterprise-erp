"""HRMS webhook idempotency + outbound request link tables.

Revision ID: 0713_foundation_hrms_realtime
Revises: 0712_crm_sales_target
Create Date: 2026-12-09
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0713_foundation_hrms_realtime"
down_revision: str | Sequence[str] | None = "0712_crm_sales_target"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SCHEMA = "foundation"


def upgrade() -> None:
    op.create_table(
        "hrms_webhook_event",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_id", sa.String(length=120), nullable=False),
        sa.Column("event_type", sa.String(length=80), nullable=False),
        sa.Column("employee_code", sa.String(length=50), nullable=True),
        sa.Column("payload_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("result", sa.String(length=40), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.UniqueConstraint("tenant_id", "event_id", name="uk_hrms_webhook_event_tenant_event"),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hrms_webhook_event_event_id",
        "hrms_webhook_event",
        ["event_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hrms_webhook_event_event_type",
        "hrms_webhook_event",
        ["event_type"],
        schema=SCHEMA,
    )

    op.create_table(
        "hrms_request_link",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("resource_type", sa.String(length=40), nullable=False),
        sa.Column("local_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("external_id", sa.String(length=120), nullable=True),
        sa.Column("document_number", sa.String(length=80), nullable=True),
        sa.Column("employee_code", sa.String(length=50), nullable=True),
        sa.Column("last_status", sa.String(length=40), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.UniqueConstraint(
            "tenant_id",
            "resource_type",
            "local_id",
            name="uk_hrms_request_link_local",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hrms_request_link_resource",
        "hrms_request_link",
        ["resource_type"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hrms_request_link_local_id",
        "hrms_request_link",
        ["local_id"],
        schema=SCHEMA,
    )
    op.create_index(
        "ix_hrms_request_link_external_id",
        "hrms_request_link",
        ["external_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_table("hrms_request_link", schema=SCHEMA)
    op.drop_table("hrms_webhook_event", schema=SCHEMA)
