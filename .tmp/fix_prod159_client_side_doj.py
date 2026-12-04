"""Update prod 159 client_side DOJ (and blank DOBs) from sheet CSV.

Dry-run by default. Pass --apply to write.
Also rewrites a corrected match CSV using prod DOB + sheet DOJ.
"""

from __future__ import annotations

import argparse
import csv
import os
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import quote_plus, urlparse

from sqlalchemy import create_engine, text

ROOT = Path(r"d:\erp-main\enterprise-erp")
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

from core.config import settings  # noqa: E402
from security.field_crypto import decrypt_str, encrypt_str, is_encrypted  # noqa: E402

SHEET_CSV = ROOT / "employee_list_dob_doj.csv"
OUT_CSV = ROOT / "employee_list_client_side_matched.csv"
MATCH_CSV = ROOT / "employee_list_prod159_match.csv"

# OCR / sheet code aliases -> actual prod codes
CODE_ALIASES = {
    "CTS252": "CT5252",
    "CTS289": "CT5289",
    "CTS290": "CT5290",
    "CTS246": "CT5246",
}


def parse_sheet_date(raw: str | None) -> date | None:
    if raw is None:
        return None
    s = str(raw).strip().strip('"')
    if not s or "blank" in s.lower() or "cut" in s.lower() or s.startswith("—"):
        return None
    s = re.sub(r"^[A-Za-z]+,\s*", "", s)
    s = s.replace("(year cut off in sheet)", "").strip()
    s = re.sub(r"\s+", " ", s)
    for fmt in (
        "%d-%b-%y",
        "%d-%b-%Y",
        "%B %d, %Y",
        "%d %B %Y",
        "%m/%d/%Y",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    m = re.match(r"^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$", s)
    if m:
        try:
            return datetime.strptime(
                f"{int(m.group(1)):02d} {m.group(2)} {m.group(3)}", "%d %B %Y"
            ).date()
        except ValueError:
            return None
    return None


def norm_code(code: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (code or "").upper())


def decrypt_dob(raw: str | None) -> date | None:
    if not raw:
        return None
    text_v = str(raw).strip()
    try:
        plain = decrypt_str(text_v) if is_encrypted(text_v) else text_v
        plain = (plain or "").strip()[:10]
        return date.fromisoformat(plain) if plain else None
    except Exception:  # noqa: BLE001
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="Write updates to prod 159")
    args = ap.parse_args()

    u = urlparse(settings.database_url)
    eng = create_engine(
        f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}"
        f"@172.16.200.159:{u.port or 5432}/hrms",
        connect_args={"connect_timeout": 12},
    )

    sheet = list(csv.DictReader(SHEET_CSV.open(encoding="utf-8")))
    planned: list[dict] = []

    with eng.connect() as c:
        prod_rows = c.execute(
            text(
                """
                SELECT
                  e.id::text AS employee_id,
                  e.employee_code,
                  e.first_name,
                  e.last_name,
                  e.status,
                  e.date_of_joining::text AS doj,
                  e.version AS emp_version,
                  p.id::text AS profile_id,
                  p.date_of_birth AS dob_raw,
                  p.version AS profile_version
                FROM master.master_employee e
                JOIN hr.hr_employee_profile p
                  ON p.employee_id = e.id AND p.is_deleted = false
                WHERE e.is_deleted = false
                  AND p.skills_json::text ILIKE '%client_side%'
                """
            )
        ).mappings().all()

        by_code = {norm_code(r["employee_code"]): dict(r) for r in prod_rows}

        for s in sheet:
            raw_code = (s["New Employee Code"] or "").strip().upper()
            mapped = CODE_ALIASES.get(raw_code, raw_code)
            code = norm_code(mapped)
            prod = by_code.get(code)
            if prod is None:
                digits = re.sub(r"\D", "", code)
                cands = [v for k, v in by_code.items() if re.sub(r"\D", "", k) == digits]
                prod = cands[0] if len(cands) == 1 else None
            if prod is None:
                planned.append(
                    {
                        "sheet_code": raw_code,
                        "prod_code": "",
                        "action": "SKIP_NOT_IN_PROD",
                        "sheet_name": s["Employee Name"],
                    }
                )
                continue

            sheet_doj = parse_sheet_date(s["DOJ"])
            sheet_dob = parse_sheet_date(s["DOB"])
            prod_doj = date.fromisoformat(prod["doj"][:10]) if prod["doj"] else None
            prod_dob = decrypt_dob(prod["dob_raw"])

            actions = []
            if sheet_doj and prod_doj != sheet_doj:
                actions.append(("UPDATE_DOJ", sheet_doj, prod_doj))
            if sheet_dob and prod_dob is None:
                actions.append(("FILL_DOB", sheet_dob, None))

            planned.append(
                {
                    "sheet_code": raw_code,
                    "prod_code": prod["employee_code"],
                    "employee_id": prod["employee_id"],
                    "profile_id": prod["profile_id"],
                    "sheet_name": s["Employee Name"],
                    "prod_name": f"{prod['first_name']} {prod['last_name']}".strip(),
                    "sheet_doj": sheet_doj,
                    "prod_doj": prod_doj,
                    "sheet_dob": sheet_dob,
                    "prod_dob": prod_dob,
                    "actions": actions,
                    "action": ",".join(a[0] for a in actions) or "NO_CHANGE",
                }
            )

        doj_updates = [p for p in planned if any(a[0] == "UPDATE_DOJ" for a in p.get("actions", []))]
        dob_fills = [p for p in planned if any(a[0] == "FILL_DOB" for a in p.get("actions", []))]
        skips = [p for p in planned if p["action"] == "SKIP_NOT_IN_PROD"]

        print(f"planned DOJ updates: {len(doj_updates)}")
        print(f"planned DOB fills (blank only): {len(dob_fills)}")
        print(f"sheet rows not in prod client_side: {len(skips)}")
        for p in skips:
            print("  SKIP", p["sheet_code"], p["sheet_name"])

        now = datetime.now(timezone.utc).replace(tzinfo=None)

        if args.apply:
            updated_doj = 0
            filled_dob = 0
            for p in planned:
                for act, new_val, _old in p.get("actions", []):
                    if act == "UPDATE_DOJ":
                        c.execute(
                            text(
                                """
                                UPDATE master.master_employee
                                SET date_of_joining = :doj,
                                    updated_at = :now,
                                    version = COALESCE(version, 1) + 1
                                WHERE id = CAST(:id AS uuid) AND is_deleted = false
                                """
                            ),
                            {"doj": new_val, "now": now, "id": p["employee_id"]},
                        )
                        c.execute(
                            text(
                                """
                                UPDATE hr.hr_employment
                                SET date_of_joining = :doj,
                                    updated_at = :now,
                                    version = COALESCE(version, 1) + 1
                                WHERE employee_id = CAST(:id AS uuid) AND is_deleted = false
                                """
                            ),
                            {"doj": new_val, "now": now, "id": p["employee_id"]},
                        )
                        updated_doj += 1
                    elif act == "FILL_DOB":
                        enc = encrypt_str(new_val.isoformat())
                        res = c.execute(
                            text(
                                """
                                UPDATE hr.hr_employee_profile
                                SET date_of_birth = :dob,
                                    updated_at = :now,
                                    version = COALESCE(version, 1) + 1
                                WHERE id = CAST(:id AS uuid) AND is_deleted = false
                                  AND (date_of_birth IS NULL OR btrim(date_of_birth) = '')
                                """
                            ),
                            {"dob": enc, "now": now, "id": p["profile_id"]},
                        )
                        filled_dob += res.rowcount or 0
            c.commit()
            print(f"APPLIED: DOJ updated={updated_doj}, DOB filled={filled_dob}")
        else:
            print("DRY-RUN only. Re-run with --apply to write.")

        # Re-read after optional apply for matched CSV
        prod_rows2 = c.execute(
            text(
                """
                SELECT
                  e.employee_code,
                  e.first_name,
                  e.last_name,
                  e.status,
                  e.date_of_joining::text AS doj,
                  p.date_of_birth AS dob_raw
                FROM master.master_employee e
                JOIN hr.hr_employee_profile p
                  ON p.employee_id = e.id AND p.is_deleted = false
                WHERE e.is_deleted = false
                  AND p.skills_json::text ILIKE '%client_side%'
                """
            )
        ).mappings().all()
        by_code2 = {norm_code(r["employee_code"]): dict(r) for r in prod_rows2}

    # Write corrected CSV for user matching (prefer sheet DOJ, prod DOB when present)
    out_rows = []
    match_yes = match_no = 0
    for s in sheet:
        raw_code = (s["New Employee Code"] or "").strip().upper()
        mapped = CODE_ALIASES.get(raw_code, raw_code)
        code = norm_code(mapped)
        prod = by_code2.get(code)
        if prod is None:
            digits = re.sub(r"\D", "", code)
            cands = [v for k, v in by_code2.items() if re.sub(r"\D", "", k) == digits]
            prod = cands[0] if len(cands) == 1 else None

        sheet_doj = parse_sheet_date(s["DOJ"])
        sheet_dob = parse_sheet_date(s["DOB"])
        prod_doj = date.fromisoformat(prod["doj"][:10]) if prod and prod["doj"] else None
        prod_dob = decrypt_dob(prod["dob_raw"]) if prod else None

        final_doj = sheet_doj or prod_doj
        final_dob = prod_dob or sheet_dob
        doj_ok = bool(sheet_doj and prod_doj and sheet_doj == prod_doj)
        dob_ok = bool(final_dob and ((sheet_dob == prod_dob) if (sheet_dob and prod_dob) else prod_dob or sheet_dob))
        if prod and sheet_doj and prod_doj and sheet_doj == prod_doj and (
            (sheet_dob and prod_dob and sheet_dob == prod_dob)
            or (sheet_dob is None and prod_dob is not None)
            or (prod_dob is None and sheet_dob is not None)
            or (sheet_dob is None and prod_dob is None)
        ):
            status = "MATCH" if (sheet_dob is None or prod_dob is None or sheet_dob == prod_dob) else "DOB_DIFF"
        elif not prod:
            status = "MISSING_IN_PROD"
        elif sheet_doj and prod_doj and sheet_doj != prod_doj:
            status = "DOJ_DIFF"
        elif sheet_dob and prod_dob and sheet_dob != prod_dob:
            status = "DOB_DIFF"
        else:
            status = "CHECK"

        if status == "MATCH":
            match_yes += 1
        else:
            match_no += 1

        out_rows.append(
            {
                "Sr No": s["Sr No"],
                "New Employee Code": (prod["employee_code"] if prod else mapped),
                "Sheet Code": raw_code,
                "Employee Name": (f"{prod['first_name']} {prod['last_name']}".strip() if prod else s["Employee Name"]),
                "DOJ": final_doj.isoformat() if final_doj else "",
                "DOB": final_dob.isoformat() if final_dob else "",
                "Prod DOJ": prod_doj.isoformat() if prod_doj else "",
                "Prod DOB": prod_dob.isoformat() if prod_dob else "",
                "Sheet DOJ": sheet_doj.isoformat() if sheet_doj else s["DOJ"],
                "Sheet DOB": sheet_dob.isoformat() if sheet_dob else s["DOB"],
                "Match Status": status,
            }
        )

    with OUT_CSV.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(out_rows[0].keys()))
        w.writeheader()
        w.writerows(out_rows)

    print(f"Wrote {OUT_CSV} (MATCH={match_yes}, other={match_no})")


if __name__ == "__main__":
    main()
