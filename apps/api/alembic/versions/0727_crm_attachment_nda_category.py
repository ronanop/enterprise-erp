"""Allow nda category on CRM attachments (company account NDA documents)."""

from __future__ import annotations

import sys
from collections.abc import Sequence
from pathlib import Path

from alembic import op

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

revision: str = "0727_crm_attachment_nda_category"
down_revision: str | None = "0726_proc_grn_doc_split"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NEW = (
    "category IN ("
    "'boq','sow','oem_quote','customer_po','vendor_quote','vendor_invoice',"
    "'contract','other','ovf_pdf','po_pdf','nda'"
    ")"
)
_OLD = (
    "category IN ("
    "'boq','sow','oem_quote','customer_po','vendor_quote','vendor_invoice',"
    "'contract','other','ovf_pdf','po_pdf'"
    ")"
)


def upgrade() -> None:
    op.drop_constraint("ck_crm_attachment_category", "crm_attachment", schema="crm", type_="check")
    op.create_check_constraint(
        "ck_crm_attachment_category",
        "crm_attachment",
        _NEW,
        schema="crm",
    )


def downgrade() -> None:
    op.execute("UPDATE crm.crm_attachment SET category = 'other' WHERE category = 'nda'")
    op.drop_constraint("ck_crm_attachment_category", "crm_attachment", schema="crm", type_="check")
    op.create_check_constraint(
        "ck_crm_attachment_category",
        "crm_attachment",
        _OLD,
        schema="crm",
    )
