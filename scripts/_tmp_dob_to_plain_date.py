"""Convert hr.hr_employee_profile.date_of_birth from encrypted text -> plain DATE."""

from __future__ import annotations

import os
import sys
from datetime import date, datetime
from pathlib import Path

import openpyxl
import psycopg
from dateutil import parser as date_parser
from dotenv import load_dotenv

ROOT = Path(r"d:\erp-main\enterprise-erp")
load_dotenv(ROOT / ".env")
os.environ.setdefault("ALLOW_LEGACY_PII_KEY", "true")
os.environ.setdefault(
    "PII_ENCRYPTION_KEY",
    os.environ.get("PII_ENCRYPTION_KEY") or "change-me-in-production",
)
sys.path.insert(0, str(ROOT / "apps" / "api" / "src"))
os.chdir(ROOT / "apps" / "api")

from security.field_crypto import decrypt_str  # noqa: E402

XLSX = Path(r"C:\Users\anil2\Downloads\Employee Data (HRMS) (1).xlsx")
pw = os.environ["POSTGRES_PASSWORD"]
HOSTS = ["172.16.200.156", "172.16.200.159"]


def parse_dob(raw) -> date | None:
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    text = str(raw).strip()
    if not text or text.upper() in {"NA", "N/A", "NULL", "-", "#N/A"}:
        return None
    try:
        return date_parser.parse(text, fuzzy=True, dayfirst=False).date()
    except (ValueError, OverflowError, TypeError):
        try:
            return date_parser.parse(text, fuzzy=True, dayfirst=True).date()
        except (ValueError, OverflowError, TypeError):
            return None


def excel_dobs() -> dict[str, date]:
    wb = openpyxl.load_workbook(XLSX, data_only=True)
    out: dict[str, date] = {}
    for sheet in wb.sheetnames:
        ws = wb[sheet]
        headers = [c.value for c in next(ws.iter_rows(min_row=1, max_row=1))]
        code_i = dob_i = None
        for i, h in enumerate(headers):
            hs = str(h or "").strip().lower()
            if hs.startswith("new e"):
                code_i = i
            if hs in {"dob", "date of birth", "date_of_birth"}:
                dob_i = i
        if code_i is None or dob_i is None:
            continue
        for row in ws.iter_rows(min_row=2, values_only=True):
            code = str(row[code_i] or "").strip().upper()
            if not code:
                continue
            dob = parse_dob(row[dob_i])
            if dob and code not in out:
                out[code] = dob
    return out


def coerce_cell(raw) -> date | None:
    if raw is None:
        return None
    if isinstance(raw, date) and not isinstance(raw, datetime):
        return raw
    if isinstance(raw, datetime):
        return raw.date()
    text = str(raw).strip()
    if not text:
        return None
    if text.startswith("enc1:"):
        try:
            plain = decrypt_str(text) or ""
            return date.fromisoformat(plain[:10]) if plain else None
        except Exception:
            return None
    # already plain ISO or other
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return parse_dob(text)


def migrate_host(host: str, excel: dict[str, date]) -> None:
    conninfo = f"host={host} port=5432 dbname=hrms user=hrms password={pw}"
    with psycopg.connect(conninfo) as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT data_type
            FROM information_schema.columns
            WHERE table_schema='hr' AND table_name='hr_employee_profile'
              AND column_name='date_of_birth'
            """
        )
        dtype = (cur.fetchone() or [None])[0]
        print(f"\n=== {host} current date_of_birth type={dtype} ===")

        cur.execute(
            """
            SELECT p.id, upper(e.employee_code), p.date_of_birth
            FROM hr.hr_employee_profile p
            JOIN master.master_employee e ON e.id = p.employee_id
            WHERE p.is_deleted = false
            """
        )
        rows = cur.fetchall()

        # Build id -> date map (prefer decrypt/current, fill from excel)
        resolved: dict = {}
        for pid, code, raw in rows:
            dob = coerce_cell(raw)
            if dob is None and code in excel:
                dob = excel[code]
            if dob is not None:
                resolved[pid] = dob

        print(f"profiles={len(rows)} resolved_dob={len(resolved)}")

        if dtype == "date":
            # Already DATE — just upsert missing/mismatched from excel via code
            updated = 0
            for pid, dob in resolved.items():
                cur.execute(
                    """
                    UPDATE hr.hr_employee_profile
                    SET date_of_birth = %s, updated_at = now(),
                        version = coalesce(version, 0) + 1
                    WHERE id = %s
                      AND (date_of_birth IS DISTINCT FROM %s)
                    """,
                    (dob, pid, dob),
                )
                updated += cur.rowcount
            # Also set from excel for codes that had null
            for code, dob in excel.items():
                cur.execute(
                    """
                    UPDATE hr.hr_employee_profile p
                    SET date_of_birth = %s, updated_at = now(),
                        version = coalesce(version, 0) + 1
                    FROM master.master_employee e
                    WHERE p.employee_id = e.id
                      AND p.is_deleted = false AND e.is_deleted = false
                      AND upper(e.employee_code) = %s
                      AND p.date_of_birth IS DISTINCT FROM %s
                    """,
                    (dob, code, dob),
                )
                updated += cur.rowcount
            conn.commit()
            print(f"already_date_column updated_rows={updated}")
        else:
            # text/varchar encrypted -> add temp date col, copy, swap
            cur.execute(
                """
                ALTER TABLE hr.hr_employee_profile
                  ADD COLUMN IF NOT EXISTS date_of_birth_plain date
                """
            )
            conn.commit()

            cur.execute("UPDATE hr.hr_employee_profile SET date_of_birth_plain = NULL")
            for pid, dob in resolved.items():
                cur.execute(
                    """
                    UPDATE hr.hr_employee_profile
                    SET date_of_birth_plain = %s
                    WHERE id = %s
                    """,
                    (dob, pid),
                )
            conn.commit()

            # Separate txn: DROP/RENAME cannot follow pending trigger events
            cur.execute(
                """
                ALTER TABLE hr.hr_employee_profile
                  DROP COLUMN date_of_birth
                """
            )
            cur.execute(
                """
                ALTER TABLE hr.hr_employee_profile
                  RENAME COLUMN date_of_birth_plain TO date_of_birth
                """
            )
            conn.commit()
            print("converted text/enc -> date column")

        # Verify samples
        cur.execute(
            """
            SELECT e.employee_code, p.date_of_birth,
                   pg_typeof(p.date_of_birth)::text
            FROM hr.hr_employee_profile p
            JOIN master.master_employee e ON e.id = p.employee_id
            WHERE e.is_deleted=false AND upper(e.employee_code) IN
              ('CT5276','CT5324','CDPL2001','CDPL2650')
            ORDER BY 1
            """
        )
        print("samples:", cur.fetchall())
        cur.execute(
            """
            SELECT count(*) FILTER (WHERE date_of_birth IS NOT NULL),
                   count(*)
            FROM hr.hr_employee_profile WHERE is_deleted=false
            """
        )
        print("with_dob / profiles:", cur.fetchone())


def main() -> None:
    excel = excel_dobs()
    print(f"excel_dobs={len(excel)}")
    for host in HOSTS:
        migrate_host(host, excel)


if __name__ == "__main__":
    main()
