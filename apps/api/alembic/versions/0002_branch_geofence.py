"""Branch geofence columns (latitude, longitude, geofence_radius_meters).

Revision ID: 0002_branch_geofence
Revises: 0001_hrms_standalone
Create Date: 2026-12-02

Adds the branch-level punch geofence so a branch can be fenced directly
(locations already carry the same three columns). All nullable — no
behaviour change until an admin sets coordinates + radius.

Idempotent: 0001 may already create these columns via ORM metadata.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0002_branch_geofence"
down_revision: Union[str, Sequence[str], None] = "0001_hrms_standalone"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _has_column(schema: str, table: str, column: str) -> bool:
    bind = op.get_bind()
    row = bind.execute(
        sa.text(
            """
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = :schema
              AND table_name = :table
              AND column_name = :column
            """
        ),
        {"schema": schema, "table": table, "column": column},
    ).first()
    return row is not None


def upgrade() -> None:
    if not _has_column("organization", "org_branch", "latitude"):
        op.add_column(
            "org_branch",
            sa.Column("latitude", sa.Numeric(10, 7), nullable=True),
            schema="organization",
        )
    if not _has_column("organization", "org_branch", "longitude"):
        op.add_column(
            "org_branch",
            sa.Column("longitude", sa.Numeric(10, 7), nullable=True),
            schema="organization",
        )
    if not _has_column("organization", "org_branch", "geofence_radius_meters"):
        op.add_column(
            "org_branch",
            sa.Column("geofence_radius_meters", sa.Integer(), nullable=True),
            schema="organization",
        )


def downgrade() -> None:
    if _has_column("organization", "org_branch", "geofence_radius_meters"):
        op.drop_column("org_branch", "geofence_radius_meters", schema="organization")
    if _has_column("organization", "org_branch", "longitude"):
        op.drop_column("org_branch", "longitude", schema="organization")
    if _has_column("organization", "org_branch", "latitude"):
        op.drop_column("org_branch", "latitude", schema="organization")
