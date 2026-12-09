"""Backfill crm_opportunity from Opportunities_001.csv.

- Writes every non-empty CSV column into custom_fields (including mapped keys).
- Resolves user / account / contact display names into companion keys.
- Promotes CSV values onto first-class opportunity columns.

Usage (Docker):
  docker exec -e ZOHO_DATA_DIR=/zoho/Data_001/Data erp-api \\
    python -m scripts.zoho_opportunity_fields_backfill
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from database.session import SessionLocal  # noqa: E402
from modules.crm.models.opportunity import CrmOpportunity  # noqa: E402
from sqlalchemy import text  # noqa: E402

from scripts.zoho_crm_import_local import (  # noqa: E402
    DATA_DIR as _DEFAULT_DATA,
    apply_opportunity_csv_row,
    opportunity_custom_fields_from_row,
    read_csv,
    utcnow,
)

DATA_DIR = Path(os.environ.get("ZOHO_DATA_DIR", str(_DEFAULT_DATA)))


def _user_name(row: dict) -> str:
    first = (row.get("First Name") or "").strip()
    last = (row.get("Last Name") or "").strip()
    name = f"{first} {last}".strip()
    return name or (row.get("Email") or "").strip() or (row.get("Record Id") or "").strip()


def _contact_name(row: dict) -> str:
    full = (row.get("Full Name") or "").strip()
    if full:
        return full
    first = (row.get("First Name") or "").strip()
    last = (row.get("Last Name") or "").strip()
    return f"{first} {last}".strip()


def main() -> None:
    opp_path = DATA_DIR / "Opportunities_001.csv"
    if not opp_path.exists():
        raise SystemExit(f"Missing {opp_path}")

    users = {
        (r.get("Record Id") or "").strip(): _user_name(r)
        for r in read_csv(DATA_DIR / "Users_001.csv")
        if (r.get("Record Id") or "").strip()
    }
    companies = {
        (r.get("Record Id") or "").strip(): (r.get("Account Name") or "").strip()
        for r in read_csv(DATA_DIR / "Company_001.csv")
        if (r.get("Record Id") or "").strip()
    }
    contacts = {
        (r.get("Record Id") or "").strip(): _contact_name(r)
        for r in read_csv(DATA_DIR / "Contacts_001.csv")
        if (r.get("Record Id") or "").strip()
    }

    rows = read_csv(opp_path)
    db = SessionLocal()
    updated = skipped = missing = 0
    try:
        org_id = db.execute(
            text(
                "SELECT id FROM organization.org_company "
                "WHERE company_code='DEMOCO' AND is_deleted=false LIMIT 1"
            )
        ).scalar()
        if not org_id:
            raise SystemExit("DEMOCO org not found")

        by_zoho = {
            str((r.custom_fields or {}).get("zoho_id") or ""): r
            for r in db.query(CrmOpportunity)
            .filter(
                CrmOpportunity.company_id == org_id,
                CrmOpportunity.is_deleted.is_(False),
            )
            .all()
            if (r.custom_fields or {}).get("zoho_id")
        }

        for i, csv_row in enumerate(rows, 1):
            zid = (csv_row.get("Record Id") or "").strip()
            if not zid:
                continue
            obj = by_zoho.get(zid)
            if not obj:
                missing += 1
                continue

            apply_opportunity_csv_row(
                obj,
                csv_row,
                owner_id=obj.owner_employee_id,
                acct_id=obj.company_account_id,
            )
            cf = opportunity_custom_fields_from_row(csv_row)

            def resolve(id_key: str, name_key: str, lookup: dict[str, str]) -> None:
                z = (csv_row.get(id_key) or "").strip()
                if not z:
                    return
                name = lookup.get(z)
                if name:
                    cf[name_key] = name

            resolve("Deal Owner.id", "Deal Owner", users)
            resolve("Created By.id", "Created By", users)
            resolve("Modified By.id", "Modified By", users)
            resolve("Assigned.id", "Assigned", users)
            resolve("Sales Reps.id", "Sales Reps", users)
            resolve("User.id", "User", users)
            resolve("Account Name.id", "Account Name", companies)
            resolve("Contact Name.id", "Contact Name", contacts)

            # OEM / distributor / vendor / entity names when CSV only has ids
            for id_key, name_key in (
                ("OEM Name ..id", "OEM Name"),
                ("Distributor Name.id", "Distributor Name"),
                ("Vendor Name.id", "Vendor Name"),
                ("Entity Name..id", "Entity Name"),
            ):
                z = (csv_row.get(id_key) or "").strip()
                if z and name_key not in cf:
                    # Prefer company/account name map; otherwise leave id for UI
                    if z in companies:
                        cf[name_key] = companies[z]

            pre = (csv_row.get("Pre-Sales Owner") or "").strip()
            if pre:
                # May already be a name; if it looks like a Zoho id, resolve.
                if pre.startswith("zcrm_") and pre in users:
                    cf["Pre-Sales Owner Name"] = users[pre]
                else:
                    cf["Pre-Sales Owner Name"] = pre

            obj.custom_fields = cf
            obj.updated_at = utcnow()
            updated += 1
            if i % 200 == 0:
                db.flush()
                print(f"  backfill progress {i}/{len(rows)} updated={updated}")

        db.commit()
        print(
            f"opportunity backfill done: updated={updated} "
            f"csv_without_db={missing} skipped={skipped} data={DATA_DIR}"
        )
    finally:
        db.close()


if __name__ == "__main__":
    main()
