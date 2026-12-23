"""Add quote warranty columns and site checkpoint timestamps (idempotent).

Revises: 0727_proc_igt_grn_doc_split
The parallel 0728_crm_quote_warranty branch was not reachable from this head.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0729_quote_warranty_site_checkpoint"
down_revision: str | Sequence[str] | None = "0727_proc_igt_grn_doc_split"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(schema: str, table: str, column: str) -> bool:
    bind = op.get_bind()
    return bool(
        bind.execute(
            sa.text(
                """
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = :schema AND table_name = :table AND column_name = :column
                """
            ),
            {"schema": schema, "table": table, "column": column},
        ).scalar()
    )


def upgrade() -> None:
    if not _has_column("crm", "crm_quote", "warranty"):
        op.add_column(
            "crm_quote",
            sa.Column("warranty", sa.String(length=10), nullable=True),
            schema="crm",
        )
    if not _has_column("crm", "crm_quote", "warranty_end_date"):
        op.add_column(
            "crm_quote",
            sa.Column("warranty_end_date", sa.Date(), nullable=True),
            schema="crm",
        )
    op.execute(
        """
        DO $$ BEGIN
            ALTER TABLE crm.crm_quote
                ADD CONSTRAINT ck_crm_quote_warranty
                CHECK (warranty IS NULL OR warranty IN ('none','yes','no'));
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
        """
    )
    if not _has_column("project", "prj_site_installation", "checkpoint_yes_at"):
        op.add_column(
            "prj_site_installation",
            sa.Column(
                "checkpoint_yes_at",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
            schema="project",
        )


def downgrade() -> None:
    if _has_column("project", "prj_site_installation", "checkpoint_yes_at"):
        op.drop_column("prj_site_installation", "checkpoint_yes_at", schema="project")
    op.execute("ALTER TABLE crm.crm_quote DROP CONSTRAINT IF EXISTS ck_crm_quote_warranty")
    if _has_column("crm", "crm_quote", "warranty_end_date"):
        op.drop_column("crm_quote", "warranty_end_date", schema="crm")
    if _has_column("crm", "crm_quote", "warranty"):
        op.drop_column("crm_quote", "warranty", schema="crm")
