"""Branch geofence columns (latitude, longitude, geofence_radius_meters).

Revision ID: 0002_branch_geofence
Revises: 0001_hrms_standalone
Create Date: 2026-12-02

Adds the branch-level punch geofence so a branch can be fenced directly
(locations already carry the same three columns). All nullable — no
behaviour change until an admin sets coordinates + radius.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0002_branch_geofence"
down_revision: Union[str, Sequence[str], None] = "0001_hrms_standalone"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "org_branch",
        sa.Column("latitude", sa.Numeric(10, 7), nullable=True),
        schema="organization",
    )
    op.add_column(
        "org_branch",
        sa.Column("longitude", sa.Numeric(10, 7), nullable=True),
        schema="organization",
    )
    op.add_column(
        "org_branch",
        sa.Column("geofence_radius_meters", sa.Integer(), nullable=True),
        schema="organization",
    )


def downgrade() -> None:
    op.drop_column("org_branch", "geofence_radius_meters", schema="organization")
    op.drop_column("org_branch", "longitude", schema="organization")
    op.drop_column("org_branch", "latitude", schema="organization")
