"""CRM list/search indexes: btree list order + pg_trgm GIN for ILIKE q.

Revision ID: 0711_crm_list_search_indexes
Revises: 0707_prj_site_iut_stage
Create Date: 2026-05-07

Supports company/lead/opportunity directory pagination + global search under
multi-user load without full-table scans on leading-wildcard ILIKE.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0711_crm_list_search_indexes"
down_revision: str | Sequence[str] | None = "0707_prj_site_iut_stage"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SCHEMA = "crm"


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")

    # List-order / tenant filters (created_at DESC directories).
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_company_list_created
        ON {SCHEMA}.crm_company (company_id, is_deleted, created_at DESC)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_lead_list_created
        ON {SCHEMA}.crm_lead (company_id, is_deleted, created_at DESC)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_opportunity_list_created
        ON {SCHEMA}.crm_opportunity (company_id, is_deleted, created_at DESC)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_opportunity_company_account_id
        ON {SCHEMA}.crm_opportunity (company_account_id)
        WHERE is_deleted IS FALSE AND company_account_id IS NOT NULL
        """
    )

    # Trigram GIN for substring / leading-wildcard ILIKE search.
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_company_customer_name_trgm
        ON {SCHEMA}.crm_company USING gin (customer_name gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_company_account_number_trgm
        ON {SCHEMA}.crm_company USING gin (account_number gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_company_customer_id_ext_trgm
        ON {SCHEMA}.crm_company USING gin (customer_id_ext gin_trgm_ops)
        WHERE customer_id_ext IS NOT NULL
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_lead_lead_code_trgm
        ON {SCHEMA}.crm_lead USING gin (lead_code gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_lead_first_name_trgm
        ON {SCHEMA}.crm_lead USING gin (first_name gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_lead_last_name_trgm
        ON {SCHEMA}.crm_lead USING gin (last_name gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_lead_mobile_trgm
        ON {SCHEMA}.crm_lead USING gin (mobile gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_opportunity_name_trgm
        ON {SCHEMA}.crm_opportunity USING gin (opportunity_name gin_trgm_ops)
        """
    )
    op.execute(
        f"""
        CREATE INDEX IF NOT EXISTS ix_crm_opportunity_code_trgm
        ON {SCHEMA}.crm_opportunity USING gin (opportunity_code gin_trgm_ops)
        """
    )


def downgrade() -> None:
    for name in (
        "ix_crm_opportunity_code_trgm",
        "ix_crm_opportunity_name_trgm",
        "ix_crm_lead_mobile_trgm",
        "ix_crm_lead_last_name_trgm",
        "ix_crm_lead_first_name_trgm",
        "ix_crm_lead_lead_code_trgm",
        "ix_crm_company_customer_id_ext_trgm",
        "ix_crm_company_account_number_trgm",
        "ix_crm_company_customer_name_trgm",
        "ix_crm_opportunity_company_account_id",
        "ix_crm_opportunity_list_created",
        "ix_crm_lead_list_created",
        "ix_crm_company_list_created",
    ):
        op.execute(f"DROP INDEX IF EXISTS {SCHEMA}.{name}")
