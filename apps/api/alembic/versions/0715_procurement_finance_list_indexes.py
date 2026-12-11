"""Procurement + Finance list/report indexes (list order, source lookups, trigram search).

Revision ID: 0715_proc_fin_list_indexes
Revises: 0714_crm_ovf_customer_po
Create Date: 2026-12-11

Mirrors 0711 (CRM). Every statement is guarded by ``to_regclass`` + ``IF NOT EXISTS`` so a
missing table or an already-created index never fails the migration.
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0715_proc_fin_list_indexes"
down_revision: str | Sequence[str] | None = "0714_crm_ovf_customer_po"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (index_name, "schema.table", "definition after ON <table> ")
INDEXES: list[tuple[str, str, str]] = [
    # --- Procurement ---------------------------------------------------------------
    (
        "ix_proc_order_header_source",
        "procurement.proc_order_header",
        "(source_module, source_document_type, source_document_id) WHERE is_deleted IS FALSE",
    ),
    (
        "ix_proc_order_header_list",
        "procurement.proc_order_header",
        "(company_id, is_deleted, document_date DESC)",
    ),
    (
        "ix_proc_grn_header_list",
        "procurement.proc_grn_header",
        "(company_id, is_deleted, document_date DESC)",
    ),
    (
        "ix_proc_invoice_header_list",
        "procurement.proc_invoice_header",
        "(company_id, is_deleted, document_date DESC)",
    ),
    (
        "ix_proc_stock_unit_company_product",
        "procurement.proc_inventory_stock_unit",
        "(tenant_id, company_id, product_name) WHERE is_deleted IS FALSE",
    ),
    (
        "ix_master_vendor_list_name",
        "master.master_vendor",
        "(company_id, is_deleted, vendor_name)",
    ),
    # --- Finance -------------------------------------------------------------------
    (
        "ix_fin_journal_header_list",
        "finance.fin_journal_header",
        "(company_id, is_deleted, journal_date DESC)",
    ),
    (
        "ix_fin_gl_entry_company_account_amounts",
        "finance.fin_gl_entry",
        "(company_id, account_id) INCLUDE (base_debit_amount, base_credit_amount)",
    ),
    (
        "ix_fin_gl_entry_period_account_amounts",
        "finance.fin_gl_entry",
        "(period_id, account_id) INCLUDE (base_debit_amount, base_credit_amount)",
    ),
    (
        "ix_fin_customer_ledger_list_date",
        "finance.fin_customer_ledger",
        "(company_id, is_deleted, document_date DESC)",
    ),
    (
        "ix_fin_customer_ledger_open_due",
        "finance.fin_customer_ledger",
        "(company_id, due_date) WHERE is_deleted IS FALSE AND status IN ('open', 'partial')",
    ),
    (
        "ix_fin_vendor_ledger_list_date",
        "finance.fin_vendor_ledger",
        "(company_id, is_deleted, document_date DESC)",
    ),
    (
        "ix_fin_vendor_ledger_open_due",
        "finance.fin_vendor_ledger",
        "(company_id, due_date) WHERE is_deleted IS FALSE AND status IN ('open', 'partial')",
    ),
    (
        "ix_fin_coa_company_code",
        "finance.fin_chart_of_account",
        "(company_id, is_deleted, account_code)",
    ),
    # --- Trigram (ILIKE '%q%') -----------------------------------------------------
    (
        "ix_master_vendor_name_trgm",
        "master.master_vendor",
        "USING gin (vendor_name gin_trgm_ops)",
    ),
    (
        "ix_fin_customer_ledger_docno_trgm",
        "finance.fin_customer_ledger",
        "USING gin (document_number gin_trgm_ops)",
    ),
    (
        "ix_fin_vendor_ledger_docno_trgm",
        "finance.fin_vendor_ledger",
        "USING gin (document_number gin_trgm_ops)",
    ),
    (
        "ix_fin_coa_name_trgm",
        "finance.fin_chart_of_account",
        "USING gin (account_name gin_trgm_ops)",
    ),
    (
        "ix_fin_coa_code_trgm",
        "finance.fin_chart_of_account",
        "USING gin (account_code gin_trgm_ops)",
    ),
]


def _create(name: str, table: str, definition: str) -> None:
    stmt = f"CREATE INDEX IF NOT EXISTS {name} ON {table} {definition}".replace("'", "''")
    op.execute(
        f"""
        DO $$
        BEGIN
            IF to_regclass('{table}') IS NOT NULL THEN
                EXECUTE '{stmt}';
            END IF;
        END
        $$;
        """
    )


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    for name, table, definition in INDEXES:
        _create(name, table, definition)


def downgrade() -> None:
    for name, table, _ in reversed(INDEXES):
        schema = table.split(".", 1)[0]
        op.execute(f"DROP INDEX IF EXISTS {schema}.{name}")
