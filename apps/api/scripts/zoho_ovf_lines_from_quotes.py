"""Seed crm_ovf_line from linked quote lines for Zoho-imported OVFs.

Zoho OVF Module CSV has header totals only (no line CSV with usable coverage).
Native create_ovf copies quote lines onto customer_po + vendor sides — this
backfill does the same for OVFs that still have zero lines.

Usage:
  docker exec erp-api python -m scripts.zoho_ovf_lines_from_quotes
"""

from __future__ import annotations

import sys
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.ovf import CrmOvf, CrmOvfLine  # noqa: E402
from modules.crm.models.quote import CrmQuoteLine  # noqa: E402
from scripts.zoho_crm_import_local import utcnow  # noqa: E402


def _gst(line: CrmQuoteLine) -> Decimal:
    raw = Decimal(str(line.gst_pct or 0))
    return raw if raw > 0 else Decimal("18")


def seed_ovf_lines(db, ovf: CrmOvf) -> int:
    existing = db.execute(
        text(
            "SELECT count(*) FROM crm.crm_ovf_line "
            "WHERE ovf_id=:o AND is_deleted=false"
        ),
        {"o": str(ovf.id)},
    ).scalar()
    if existing and int(existing) > 0:
        return 0

    quote_lines = (
        db.query(CrmQuoteLine)
        .filter(
            CrmQuoteLine.quote_id == ovf.quote_id,
            CrmQuoteLine.is_deleted.is_(False),
        )
        .order_by(CrmQuoteLine.line_no, CrmQuoteLine.created_at)
        .all()
    )
    if not quote_lines:
        return 0

    quote_no = db.execute(
        text("SELECT quote_no FROM crm.crm_quote WHERE id=:id"),
        {"id": str(ovf.quote_id)},
    ).scalar()
    quote_tag = (quote_no or "").strip()

    created = 0
    vendor_total = Decimal("0")
    for i, ql in enumerate(quote_lines, 1):
        qty = Decimal(str(ql.qty or 1))
        sell = Decimal(str(ql.unit_sell or 0))
        cost = Decimal(str(ql.unit_cost or 0))
        gst = _gst(ql)
        # DB may lag the ORM (item_code migration); only write columns that exist.
        desc = (ql.description or None)
        product_name = (ql.product_name or "").strip() or "Line item"

        db.add(
            CrmOvfLine(
                id=uuid4(),
                tenant_id=ovf.tenant_id,
                company_id=ovf.company_id,
                branch_id=ovf.branch_id,
                ovf_id=ovf.id,
                side="customer_po",
                line_no=i,
                product_name=product_name[:255],
                description=desc,
                qty=qty,
                unit_price=sell,
                gst_pct=gst,
                line_total=(qty * sell).quantize(Decimal("0.0001")),
                source_line_id=ql.id,
                created_by=ovf.created_by,
                updated_by=ovf.updated_by or ovf.created_by,
            )
        )
        created += 1

        vendor_desc = (desc or "").strip()
        if quote_tag:
            vendor_desc = (
                f"[quote:{quote_tag}] {vendor_desc}".strip()
                if vendor_desc
                else f"[quote:{quote_tag}]"
            )
        db.add(
            CrmOvfLine(
                id=uuid4(),
                tenant_id=ovf.tenant_id,
                company_id=ovf.company_id,
                branch_id=ovf.branch_id,
                ovf_id=ovf.id,
                side="vendor",
                line_no=i,
                product_name=product_name[:255],
                description=vendor_desc or None,
                qty=qty,
                unit_price=cost,
                gst_pct=gst,
                line_total=(qty * cost).quantize(Decimal("0.0001")),
                source_line_id=ql.id,
                created_by=ovf.created_by,
                updated_by=ovf.updated_by or ovf.created_by,
            )
        )
        created += 1
        vendor_total += (qty * cost).quantize(Decimal("0.0001"))

    if ovf.original_vendor_total is None or Decimal(str(ovf.original_vendor_total or 0)) == 0:
        ovf.original_vendor_total = vendor_total
    ovf.updated_at = utcnow()
    return created


def main() -> None:
    db = SessionLocal()
    seeded_ovfs = line_rows = skipped = 0
    try:
        ovfs = (
            db.query(CrmOvf)
            .filter(CrmOvf.is_deleted.is_(False))
            .order_by(CrmOvf.created_at.desc())
            .all()
        )
        for i, ovf in enumerate(ovfs, 1):
            n = seed_ovf_lines(db, ovf)
            if n:
                seeded_ovfs += 1
                line_rows += n
            else:
                skipped += 1
            if i % 100 == 0:
                db.flush()
                print(f"  progress {i}/{len(ovfs)} seeded_ovfs={seeded_ovfs} lines={line_rows}")
        db.commit()
        print(
            f"ovf lines backfill done: ovfs_seeded={seeded_ovfs} "
            f"lines_created={line_rows} skipped={skipped} total_ovfs={len(ovfs)}"
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
