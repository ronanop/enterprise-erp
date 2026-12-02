"""External Asset API sync tables (hr_asset_sync_run, hr_asset_sync_item).

Revision ID: 0003_asset_sync
Revises: 0002_branch_geofence
Create Date: 2026-12-02

Backs the Superadmin > Asset Data panel: sync runs are audited here and the
fetched asset assignments are stored locally for browsing by employee code.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0003_asset_sync"
down_revision: Union[str, Sequence[str], None] = "0002_branch_geofence"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_AUDIT = [
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("updated_by", postgresql.UUID(as_uuid=True), nullable=True),
    sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
    sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
    sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    sa.Column("deleted_by", postgresql.UUID(as_uuid=True), nullable=True),
]


def upgrade() -> None:
    op.create_table(
        "hr_asset_sync_run",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(30), nullable=False, server_default="running"),
        sa.Column("source_host", sa.String(255), nullable=True),
        sa.Column("fetched_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("removed_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        *_AUDIT,
        schema="hr",
    )
    op.create_table(
        "hr_asset_sync_item",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("external_key", sa.String(255), nullable=False),
        sa.Column("employee_code", sa.String(50), nullable=False),
        sa.Column("asset_name", sa.String(255), nullable=False),
        sa.Column("serial_number", sa.String(120), nullable=True),
        sa.Column("configuration", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_sync_run_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("raw_json", postgresql.JSONB(), nullable=True),
        *_AUDIT,
        sa.UniqueConstraint("tenant_id", "external_key", name="uk_hr_asset_sync_item_key"),
        schema="hr",
    )
    op.create_index(
        "ix_hr_asset_sync_item_employee_code",
        "hr_asset_sync_item",
        ["employee_code"],
        schema="hr",
    )


def downgrade() -> None:
    op.drop_index("ix_hr_asset_sync_item_employee_code", table_name="hr_asset_sync_item", schema="hr")
    op.drop_table("hr_asset_sync_item", schema="hr")
    op.drop_table("hr_asset_sync_run", schema="hr")
