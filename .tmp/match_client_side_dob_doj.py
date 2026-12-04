"""Compare sheet CSV vs prod 159 client_side employees (DOB/DOJ)."""

from __future__ import annotations

import csv
import os
import re
import sys
from datetime import date, datetime
from pathlib import Path
from urllib.parse import quote_plus, urlparse

from sqlalchemy import create_engine, text

ROOT = Path(r"d:\erp-main\enterprise-erp")
API_SRC = ROOT / "apps" / "api" / "src"
sys.path.insert(0, str(API_SRC))
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")

from core.config import settings  # noqa: E402
from security.field_crypto import decrypt_str, is_encrypted  # noqa: E402

CSV_PATH = ROOT / "employee_list_dob_doj.csv"
OUT_PATH = ROOT / "employee_list_prod159_match.csv"


def parse_sheet_date(raw: str | None) -> date | None:
    if raw is None:
        return None
    s = str(raw).strip().strip('"')
    if not s or s.startswith("—") or "blank" in s.lower() or "cut" in s.lower():
        return None
    # drop weekday prefixes
    s = re.sub(r"^[A-Za-z]+,\s*", "", s)
    s = s.replace("(year cut off in sheet)", "").strip()
    # collapse spaces
    s = re.sub(r"\s+", " ", s)

    formats = [
        "%d-%b-%y",
        "%d-%b-%Y",
        "%d-%B-%y",
        "%d-%B-%Y",
        "%B %d, %Y",
        "%d %B %Y",
        "%m/%d/%Y",
        "%d/%m/%Y",
        "%Y-%m-%d",
        "%d %B %Y",
        "%d February %Y",
    ]
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    # e.g. 06 February 1999
    m = re.match(r"^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$", s)
    if m:
        try:
            return datetime.strptime(f"{int(m.group(1)):02d} {m.group(2)} {m.group(3)}", "%d %B %Y").date()
        except ValueError:
            pass
    # partial cut years like 200x
    if re.search(r"\d{3}x|year", s, re.I):
        return None
    return None


def decrypt_dob(raw: str | None) -> date | None:
    if raw is None:
        return None
    text_v = str(raw).strip()
    if not text_v:
        return None
    try:
        if is_encrypted(text_v):
            plain = decrypt_str(text_v) or ""
        else:
            plain = text_v
        plain = plain.strip()[:10]
        if not plain:
            return None
        return date.fromisoformat(plain)
    except Exception as exc:  # noqa: BLE001
        return None


def norm_code(code: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (code or "").upper())


def norm_name(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip().lower())


def main() -> None:
    u = urlparse(settings.database_url)
    url = (
        f"postgresql+psycopg://{u.username}:{quote_plus(u.password)}"
        f"@172.16.200.159:{u.port or 5432}/hrms"
    )
    eng = create_engine(url, connect_args={"connect_timeout": 12})

    with eng.connect() as c:
        print("connected", c.execute(text("select current_database(), inet_server_addr()")).fetchone())
        rows = c.execute(
            text(
                """
                SELECT
                  e.employee_code,
                  e.first_name,
                  e.last_name,
                  e.status,
                  e.date_of_joining::text AS doj,
                  p.date_of_birth AS dob_raw,
                  p.skills_json
                FROM master.master_employee e
                JOIN hr.hr_employee_profile p
                  ON p.employee_id = e.id AND p.is_deleted = false
                WHERE e.is_deleted = false
                  AND p.skills_json::text ILIKE '%client_side%'
                ORDER BY e.employee_code
                """
            )
        ).mappings().all()

    print(f"prod client_side rows: {len(rows)}")

    prod_by_code: dict[str, dict] = {}
    for r in rows:
        code = norm_code(r["employee_code"])
        dob = decrypt_dob(r["dob_raw"])
        doj = None
        try:
            doj = date.fromisoformat(str(r["doj"])[:10]) if r["doj"] else None
        except ValueError:
            doj = None
        prod_by_code[code] = {
            "employee_code": r["employee_code"],
            "name": f"{r['first_name']} {r['last_name']}".strip(),
            "status": r["status"],
            "doj": doj,
            "dob": dob,
            "dob_decrypt_ok": dob is not None or not r["dob_raw"],
        }

    # load sheet
    sheet_rows = list(csv.DictReader(CSV_PATH.open(encoding="utf-8")))
    print(f"sheet rows: {len(sheet_rows)}")

    out_fields = [
        "Sr No",
        "Sheet Code",
        "Sheet Name",
        "Sheet DOJ",
        "Sheet DOB",
        "Prod Code",
        "Prod Name",
        "Prod Status",
        "Prod DOJ",
        "Prod DOB",
        "Code Match",
        "DOJ Match",
        "DOB Match",
        "Name Match",
        "Result",
        "Note",
    ]
    out_rows: list[dict] = []
    stats = {
        "sheet_total": len(sheet_rows),
        "prod_client_side": len(prod_by_code),
        "code_found": 0,
        "code_missing": 0,
        "doj_match": 0,
        "doj_mismatch": 0,
        "dob_match": 0,
        "dob_mismatch": 0,
        "dob_sheet_blank": 0,
        "dob_prod_blank": 0,
        "name_mismatch": 0,
    }

    used_codes: set[str] = set()
    for s in sheet_rows:
        scode = norm_code(s["New Employee Code"])
        sname = s["Employee Name"]
        sdoj_raw = s["DOJ"]
        sdob_raw = s["DOB"]
        sdoj = parse_sheet_date(sdoj_raw)
        sdob = parse_sheet_date(sdob_raw)
        note = (s.get("Note") or "").strip()

        prod = prod_by_code.get(scode)
        # try soft match: CDPL vs CT / CTS prefixes stripped digits
        if prod is None:
            digits = re.sub(r"\D", "", scode)
            candidates = [v for k, v in prod_by_code.items() if re.sub(r"\D", "", k) == digits]
            if len(candidates) == 1:
                prod = candidates[0]
                note = (note + "; soft-matched by digits").strip("; ")

        if prod is None:
            stats["code_missing"] += 1
            result = "MISSING_IN_PROD_CLIENT_SIDE"
            out_rows.append(
                {
                    "Sr No": s["Sr No"],
                    "Sheet Code": s["New Employee Code"],
                    "Sheet Name": sname,
                    "Sheet DOJ": sdoj.isoformat() if sdoj else sdoj_raw,
                    "Sheet DOB": sdob.isoformat() if sdob else sdob_raw,
                    "Prod Code": "",
                    "Prod Name": "",
                    "Prod Status": "",
                    "Prod DOJ": "",
                    "Prod DOB": "",
                    "Code Match": "NO",
                    "DOJ Match": "",
                    "DOB Match": "",
                    "Name Match": "",
                    "Result": result,
                    "Note": note,
                }
            )
            continue

        stats["code_found"] += 1
        used_codes.add(norm_code(prod["employee_code"]))
        pdoj = prod["doj"]
        pdob = prod["dob"]

        doj_match = ""
        if sdoj and pdoj:
            if sdoj == pdoj:
                doj_match = "YES"
                stats["doj_match"] += 1
            else:
                doj_match = "NO"
                stats["doj_mismatch"] += 1
        elif not sdoj:
            doj_match = "SHEET_UNPARSED"
        elif not pdoj:
            doj_match = "PROD_BLANK"

        dob_match = ""
        if not sdob and (not sdob_raw or "blank" in (sdob_raw or "").lower() or "cut" in (sdob_raw or "").lower()):
            stats["dob_sheet_blank"] += 1
            dob_match = "SHEET_BLANK_OR_CUT"
        elif sdob and pdob:
            if sdob == pdob:
                dob_match = "YES"
                stats["dob_match"] += 1
            else:
                dob_match = "NO"
                stats["dob_mismatch"] += 1
        elif sdob and not pdob:
            dob_match = "PROD_BLANK"
            stats["dob_prod_blank"] += 1
        elif not sdob and pdob:
            dob_match = "SHEET_UNPARSED"
        else:
            dob_match = "BOTH_BLANK"

        name_match = "YES" if norm_name(sname) == norm_name(prod["name"]) else "PARTIAL"
        # token overlap
        st = set(norm_name(sname).split())
        pt = set(norm_name(prod["name"]).split())
        if st == pt:
            name_match = "YES"
        elif st & pt:
            name_match = "PARTIAL"
            stats["name_mismatch"] += 1
        else:
            name_match = "NO"
            stats["name_mismatch"] += 1

        if doj_match == "YES" and dob_match == "YES":
            result = "MATCH"
        elif doj_match == "NO" or dob_match == "NO":
            result = "MISMATCH"
        elif "BLANK" in dob_match or "UNPARSED" in dob_match or "CUT" in dob_match:
            result = "PARTIAL"
        else:
            result = "CHECK"

        out_rows.append(
            {
                "Sr No": s["Sr No"],
                "Sheet Code": s["New Employee Code"],
                "Sheet Name": sname,
                "Sheet DOJ": sdoj.isoformat() if sdoj else sdoj_raw,
                "Sheet DOB": sdob.isoformat() if sdob else sdob_raw,
                "Prod Code": prod["employee_code"],
                "Prod Name": prod["name"],
                "Prod Status": prod["status"],
                "Prod DOJ": pdoj.isoformat() if pdoj else "",
                "Prod DOB": pdob.isoformat() if pdob else "",
                "Code Match": "YES",
                "DOJ Match": doj_match,
                "DOB Match": dob_match,
                "Name Match": name_match,
                "Result": result,
                "Note": note,
            }
        )

    # prod-only client_side not in sheet
    extras = []
    for code, prod in sorted(prod_by_code.items()):
        if code in used_codes:
            continue
        # also check if any sheet soft-match used it
        if any(norm_code(r["Prod Code"]) == code for r in out_rows if r["Prod Code"]):
            continue
        extras.append(prod)

    print("\n==== SUMMARY ====")
    for k, v in stats.items():
        print(f"{k}: {v}")
    print(f"prod_client_side_not_in_sheet: {len(extras)}")

    print("\n==== MISMATCH (DOJ/DOB) ====")
    for r in out_rows:
        if r["Result"] == "MISMATCH":
            print(
                f"{r['Sheet Code']} | {r['Sheet Name']} | "
                f"DOJ sheet={r['Sheet DOJ']} prod={r['Prod DOJ']} ({r['DOJ Match']}) | "
                f"DOB sheet={r['Sheet DOB']} prod={r['Prod DOB']} ({r['DOB Match']})"
            )

    print("\n==== MISSING IN PROD CLIENT_SIDE ====")
    for r in out_rows:
        if r["Result"] == "MISSING_IN_PROD_CLIENT_SIDE":
            print(f"{r['Sheet Code']} | {r['Sheet Name']}")

    print("\n==== PROD CLIENT_SIDE NOT IN SHEET (first 40) ====")
    for p in extras[:40]:
        print(
            f"{p['employee_code']} | {p['name']} | DOJ={p['doj']} | DOB={p['dob']} | {p['status']}"
        )
    if len(extras) > 40:
        print(f"... +{len(extras) - 40} more")

    with OUT_PATH.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=out_fields)
        w.writeheader()
        w.writerows(out_rows)
        for p in extras:
            w.writerow(
                {
                    "Sr No": "",
                    "Sheet Code": "",
                    "Sheet Name": "",
                    "Sheet DOJ": "",
                    "Sheet DOB": "",
                    "Prod Code": p["employee_code"],
                    "Prod Name": p["name"],
                    "Prod Status": p["status"],
                    "Prod DOJ": p["doj"].isoformat() if p["doj"] else "",
                    "Prod DOB": p["dob"].isoformat() if p["dob"] else "",
                    "Code Match": "PROD_ONLY",
                    "DOJ Match": "",
                    "DOB Match": "",
                    "Name Match": "",
                    "Result": "PROD_ONLY_CLIENT_SIDE",
                    "Note": "Present in prod client_side but not in sheet CSV",
                }
            )
    print(f"\nWrote {OUT_PATH}")


if __name__ == "__main__":
    main()
