"""Track skipped Project Tracking steps (reason, who, when) per site installation."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0724_prj_site_stage_skips"
down_revision: str | Sequence[str] | None = "0723_proc_order_po_addresses"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "prj_site_installation"
SCHEMA = "project"


def upgrade() -> None:
    op.add_column(
        TABLE,
        sa.Column(
            "stage_skips",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column(TABLE, "stage_skips", schema=SCHEMA)
