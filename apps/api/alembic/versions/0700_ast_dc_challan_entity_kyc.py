"""Add entity + KYC snapshot columns on ast_dc_challan."""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

import sqlalchemy as sa
from alembic import op

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from helpers import add_column_if_missing, column_exists  # noqa: E402

revision: str = "0700_ast_dc_challan_entity_kyc"
down_revision: str | Sequence[str] | None = "0699_ntf_device_token_web_push"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    if not column_exists(bind, "ast_dc_challan", "entity_name", schema="asset"):
        add_column_if_missing(
            "ast_dc_challan",
            sa.Column("entity_name", sa.String(length=255), nullable=True),
            schema="asset",
        )
    if not column_exists(bind, "ast_dc_challan", "aadhaar_number", schema="asset"):
        add_column_if_missing(
            "ast_dc_challan",
            sa.Column("aadhaar_number", sa.Text(), nullable=True),
            schema="asset",
        )
    if not column_exists(bind, "ast_dc_challan", "pan_number", schema="asset"):
        add_column_if_missing(
            "ast_dc_challan",
            sa.Column("pan_number", sa.Text(), nullable=True),
            schema="asset",
        )


def downgrade() -> None:
    bind = op.get_bind()
    for col in ("pan_number", "aadhaar_number", "entity_name"):
        if column_exists(bind, "ast_dc_challan", col, schema="asset"):
            op.drop_column("ast_dc_challan", col, schema="asset")
