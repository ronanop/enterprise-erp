"""Split quote warranty from AMC: warranty flag + warranty valid-upto date."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0728_crm_quote_warranty"
down_revision: str | None = "0727_crm_attachment_nda_category"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "crm_quote",
        sa.Column("warranty", sa.String(length=10), nullable=True),
        schema="crm",
    )
    op.add_column(
        "crm_quote",
        sa.Column("warranty_end_date", sa.Date(), nullable=True),
        schema="crm",
    )
    op.create_check_constraint(
        "ck_crm_quote_warranty",
        "crm_quote",
        "warranty IS NULL OR warranty IN ('none','yes','no')",
        schema="crm",
    )


def downgrade() -> None:
    op.drop_constraint("ck_crm_quote_warranty", "crm_quote", schema="crm", type_="check")
    op.drop_column("crm_quote", "warranty_end_date", schema="crm")
    op.drop_column("crm_quote", "warranty", schema="crm")
