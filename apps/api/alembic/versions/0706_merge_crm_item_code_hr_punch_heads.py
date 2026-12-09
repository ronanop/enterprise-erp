"""Merge CRM item_code branch with HR ESS punch-event head.

Revision ID: 0706_merge_crm_item_code_hr_punch_heads
Revises: 0700_crm_quote_ovf_item_code, 0705_hr_attendance_punch_event
Create Date: 2026-12-03

Fixes Coolify API crash loop: ``alembic upgrade head`` failed with
\"Multiple head revisions are present\".
"""

from __future__ import annotations

from collections.abc import Sequence

revision: str = "0706_merge_crm_item_code_hr_punch_heads"
down_revision: str | Sequence[str] | None = (
    "0700_crm_quote_ovf_item_code",
    "0705_hr_attendance_punch_event",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
