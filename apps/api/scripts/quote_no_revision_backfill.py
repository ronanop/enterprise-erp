"""Align deal quote numbers with their version: ``…/Q1`` at V3 → ``…/Q3``.

Dry-run by default; pass --apply to persist. Skips legacy series (no ``/Q{n}``)
and any target number already used in the same company (incl. soft-deleted).

  docker exec -w /app erp-api python -m scripts.quote_no_revision_backfill
  docker exec -w /app erp-api python -m scripts.quote_no_revision_backfill --apply
"""

from __future__ import annotations

import argparse
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import text

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402

_DEAL_QUOTE_NO_RE = re.compile(r"^(.+/Q)(\d+)$")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    db = SessionLocal()
    try:
        rows = db.execute(
            text(
                "SELECT id, company_id, quote_no, quote_revision FROM crm.crm_quote "
                "WHERE is_deleted = false AND quote_no LIKE '%/Q%'"
            )
        ).fetchall()
        taken = {
            (r.company_id, r.quote_no)
            for r in db.execute(text("SELECT company_id, quote_no FROM crm.crm_quote")).fetchall()
        }
        changed = skipped = 0
        for row in rows:
            match = _DEAL_QUOTE_NO_RE.match(row.quote_no or "")
            if not match:
                continue
            target = f"{match.group(1)}{max(1, int(row.quote_revision or 1))}"
            if target == row.quote_no:
                continue
            if (row.company_id, target) in taken:
                print(f"SKIP {row.quote_no} → {target} (number already used)")
                skipped += 1
                continue
            print(f"{'RENAME' if args.apply else 'WOULD RENAME'} {row.quote_no} → {target}")
            if args.apply:
                db.execute(
                    text("UPDATE crm.crm_quote SET quote_no = :no, updated_at = :now WHERE id = :id"),
                    {"no": target, "now": datetime.now(timezone.utc), "id": row.id},
                )
            taken.discard((row.company_id, row.quote_no))
            taken.add((row.company_id, target))
            changed += 1
        if args.apply:
            db.commit()
        else:
            db.rollback()
        print(f"mode={'APPLY' if args.apply else 'DRY-RUN'} renamed={changed} skipped={skipped}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
