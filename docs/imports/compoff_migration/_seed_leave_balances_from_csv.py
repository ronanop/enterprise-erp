"""Upsert CL/FD/M/Paternity/SL leave balances from Timelabs Leave_Balance CSVs.

Usage:
  python _seed_leave_balances_from_csv.py --target prod
  python _seed_leave_balances_from_csv.py --target test
  python _seed_leave_balances_from_csv.py --target prod --dry-run
"""

from __future__ import annotations

import argparse
import csv
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import quote_plus, urlparse
from uuid import uuid4

from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
ATTACH = Path(
    r"c:\Users\anil2\.cursor\projects\d-erp-main-enterprise-erp\attachments"
    r"\279297d5-34c7-4f83-97cf-62debb183d58"
)
CSV_FILES = [
    ATTACH / "Leave_Balance__3_.csv",  # Vyuha
    ATTACH / "Leave_Balance__5_.csv",  # Calipers
    ATTACH / "Leave_Balance__6_.csv",  # Cache Technologies
    ATTACH / "Leave_Balance__7_.csv",  # Cache Digitech
]

# CSV column → leave_type_code in HRMS
TYPE_COLUMNS = {
    "CL": "CL",
    "FD": "FD",
    "M": "M",
    "Paternity": "PATERNITY",
    "SL": "SL",
}


def leave_financial_year(on: date) -> int:
    return on.year if on.month >= 3 else on.year - 1


def load_base_url() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip()
    raise SystemExit("DATABASE_URL missing in .env")


def target_url(target: str) -> str:
    base = load_base_url()
    u = urlparse(base)
    user = quote_plus(u.username or "")
    pwd = quote_plus(u.password or "")
    port = u.port or 5432
    if target == "prod":
        host = "172.16.200.159"
    elif target == "test":
        host = "172.16.200.156"
    else:
        raise SystemExit(f"Unknown target: {target}")
    return f"postgresql+psycopg://{user}:{pwd}@{host}:{port}/hrms"


def parse_dec(raw) -> Decimal | None:
    if raw is None:
        return None
    text_v = str(raw).strip()
    if text_v == "":
        return None
    try:
        return Decimal(text_v)
    except InvalidOperation:
        return None


def load_import_rows() -> list[dict]:
    rows: list[dict] = []
    for path in CSV_FILES:
        if not path.exists():
            raise SystemExit(f"Missing CSV: {path}")
        with path.open(encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                code = str(r.get("Code") or "").strip().upper()
                if not code:
                    continue
                name = str(r.get("Name") or "").strip()
                for col, type_code in TYPE_COLUMNS.items():
                    rem = parse_dec(r.get(col))
                    if rem is None:
                        continue
                    # Always upsert including 0 so stale balances get corrected
                    rows.append(
                        {
                            "employee_code": code,
                            "employee_name": name,
                            "leave_type_code": type_code,
                            "remaining": rem,
                            "source_file": path.name,
                        }
                    )
    return rows


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", choices=("prod", "test"), required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    url = target_url(args.target)
    import_rows = load_import_rows()
    year = leave_financial_year(date.today())
    print(f"Target: {args.target} → {url.split('@')[-1]}")
    print(f"CSV import tuples: {len(import_rows)} (employee × leave type)")
    print(f"Balance year (FY): {year}")
    print(f"Mode: {'DRY-RUN' if args.dry_run else 'APPLY'}")

    engine = create_engine(url, connect_args={"connect_timeout": 15})
    now = datetime.now(timezone.utc)
    system_user = uuid4()

    with engine.begin() as conn:
        info = conn.execute(text("select current_database(), inet_server_addr()")).fetchone()
        print(f"Connected: db={info[0]} server={info[1]}")

        emps = {
            str(r["employee_code"] or "").strip().upper(): r
            for r in conn.execute(
                text(
                    """
                    select id, employee_code, company_id, branch_id, tenant_id,
                           first_name, last_name
                    from master.master_employee
                    where coalesce(is_deleted, false) = false
                    """
                )
            ).mappings()
        }
        print(f"Active employees: {len(emps)}")

        leave_types = list(
            conn.execute(
                text(
                    """
                    select id, company_id, tenant_id, leave_type_code, leave_type_name
                    from hr.hr_leave_type
                    where coalesce(is_deleted, false) = false
                    """
                )
            ).mappings()
        )
        # company_id + upper(code) → type
        type_by_co_code: dict[tuple, object] = {}
        for lt in leave_types:
            key = (lt["company_id"], str(lt["leave_type_code"] or "").strip().upper())
            type_by_co_code[key] = lt

        # aliases for maternity / paternity naming drift
        def resolve_type(company_id, wanted: str):
            direct = type_by_co_code.get((company_id, wanted))
            if direct is not None:
                return direct
            aliases = {
                "M": ("M", "ML", "MATERNITY"),
                "PATERNITY": ("PATERNITY", "PL", "P"),
                "FD": ("FD", "FF", "FESTIVAL"),
            }.get(wanted, (wanted,))
            for code in aliases:
                hit = type_by_co_code.get((company_id, code))
                if hit is not None:
                    return hit
            # name fallback
            needles = {
                "M": ("MATERNITY",),
                "PATERNITY": ("PATERNITY",),
                "FD": ("FESTIVAL", "FIXED"),
                "CL": ("CASUAL",),
                "SL": ("SICK",),
            }.get(wanted, (wanted,))
            for lt in leave_types:
                if lt["company_id"] != company_id:
                    continue
                name = str(lt["leave_type_name"] or "").upper()
                if any(n in name for n in needles):
                    return lt
            return None

        created = 0
        updated = 0
        skipped = 0
        errors: list[str] = []
        by_type: dict[str, int] = {}

        for raw in import_rows:
            code = raw["employee_code"]
            type_code = raw["leave_type_code"]
            remaining = Decimal(str(raw["remaining"]))
            emp = emps.get(code)
            if emp is None:
                skipped += 1
                errors.append(f"{code}: employee not found")
                continue
            if emp["company_id"] is None or emp["branch_id"] is None:
                skipped += 1
                errors.append(f"{code}: missing company/branch")
                continue

            lt = resolve_type(emp["company_id"], type_code)
            if lt is None:
                skipped += 1
                errors.append(f"{code}: leave type '{type_code}' missing for company")
                continue

            # remaining → opening with used=0 accrued=0 so closing = remaining
            used = Decimal("0")
            accrued = Decimal("0")
            opening = remaining + used - accrued
            closing = opening + accrued - used

            existing = conn.execute(
                text(
                    """
                    select id, opening_balance, accrued, used, closing_balance
                    from hr.hr_leave_balance
                    where coalesce(is_deleted, false) = false
                      and employee_id = :employee_id
                      and leave_type_id = :leave_type_id
                      and balance_year = :year
                      and status = 'open'
                    limit 1
                    """
                ),
                {
                    "employee_id": emp["id"],
                    "leave_type_id": lt["id"],
                    "year": year,
                },
            ).mappings().first()

            by_type[type_code] = by_type.get(type_code, 0) + 1

            if existing is None:
                if not args.dry_run:
                    conn.execute(
                        text(
                            """
                            insert into hr.hr_leave_balance (
                              id, tenant_id, company_id, branch_id, employee_id, leave_type_id,
                              balance_year, opening_balance, accrued, used, closing_balance,
                              status, created_at, created_by, updated_at, updated_by, version, is_deleted
                            ) values (
                              :id, :tenant_id, :company_id, :branch_id, :employee_id, :leave_type_id,
                              :year, :opening, :accrued, :used, :closing,
                              'open', :now, :user, :now, :user, 1, false
                            )
                            """
                        ),
                        {
                            "id": uuid4(),
                            "tenant_id": emp["tenant_id"] or lt["tenant_id"],
                            "company_id": emp["company_id"],
                            "branch_id": emp["branch_id"],
                            "employee_id": emp["id"],
                            "leave_type_id": lt["id"],
                            "year": year,
                            "opening": opening,
                            "accrued": accrued,
                            "used": used,
                            "closing": closing,
                            "now": now,
                            "user": system_user,
                        },
                    )
                created += 1
            else:
                if not args.dry_run:
                    conn.execute(
                        text(
                            """
                            update hr.hr_leave_balance
                            set opening_balance = :opening,
                                accrued = :accrued,
                                used = :used,
                                closing_balance = :closing,
                                status = 'open',
                                updated_at = :now,
                                updated_by = :user,
                                version = coalesce(version, 1) + 1
                            where id = :id
                            """
                        ),
                        {
                            "id": existing["id"],
                            "opening": opening,
                            "accrued": accrued,
                            "used": used,
                            "closing": closing,
                            "now": now,
                            "user": system_user,
                        },
                    )
                updated += 1

        # unique error sample
        uniq_err: dict[str, int] = {}
        for e in errors:
            uniq_err[e] = uniq_err.get(e, 0) + 1

        print("\n=== RESULT ===")
        print(f"created={created} updated={updated} skipped={skipped}")
        print("by leave type rows:", by_type)
        if uniq_err:
            print(f"Errors ({len(errors)}), unique samples:")
            for msg, n in sorted(uniq_err.items(), key=lambda x: -x[1])[:25]:
                print(f"  [{n}x] {msg}")

        # verify sums for CL/SL
        verify = conn.execute(
            text(
                """
                select upper(lt.leave_type_code) as code,
                       count(*) as n,
                       coalesce(sum(b.closing_balance),0) as rem
                from hr.hr_leave_balance b
                join hr.hr_leave_type lt on lt.id = b.leave_type_id
                where b.is_deleted = false and b.status = 'open'
                  and b.balance_year = :year
                  and upper(lt.leave_type_code) in ('CL','SL','FD','M','PATERNITY','ML','PL')
                group by upper(lt.leave_type_code)
                order by 1
                """
            ),
            {"year": year},
        ).mappings().all()
        print("\nOpen balances after run (FY):")
        for v in verify:
            print(f"  {v['code']}: rows={v['n']} remaining_sum={v['rem']}")

        if args.dry_run:
            print("DRY-RUN: rolling back")
            raise SystemExit(0)


if __name__ == "__main__":
    main()
