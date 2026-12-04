"""Seed Comp Off leave balances on the test/shared HRMS DB (from IMPORT_READY CSV)."""

from __future__ import annotations

import csv
import os
import sys
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

from sqlalchemy import create_engine, text

# Prefer repo .env DATABASE_URL (test VM / shared 156)
ROOT = Path(__file__).resolve().parents[3]
IMPORT_CSV = Path(__file__).resolve().parent / "CO_Balance_IMPORT_READY_All_Entities.csv"


def load_database_url() -> str:
    env_url = os.environ.get("DATABASE_URL")
    if env_url:
        return env_url
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("DATABASE_URL=") and not line.startswith("#"):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("DATABASE_URL not found")


def fy(on: date) -> int:
    return on.year if on.month >= 3 else on.year - 1


def main() -> None:
    dry = "--dry-run" in sys.argv
    url = load_database_url()
    # Mask password in log
    safe = url.split("@")[-1] if "@" in url else url
    print(f"Target DB host/db: {safe}")
    print(f"Import file: {IMPORT_CSV}")
    print(f"Mode: {'DRY-RUN' if dry else 'APPLY'}")

    rows = list(csv.DictReader(IMPORT_CSV.open(encoding="utf-8")))
    print(f"CSV rows: {len(rows)}")

    engine = create_engine(url, connect_args={"connect_timeout": 15})
    now = datetime.now(timezone.utc)
    system_user = uuid4()
    year_default = fy(date.today())

    with engine.begin() as conn:
        dbinfo = conn.execute(text("select current_database(), inet_server_addr()")).fetchone()
        print(f"Connected: db={dbinfo[0]} server={dbinfo[1]}")

        companies = conn.execute(
            text(
                """
                select id, company_code, company_name
                from organization.org_company
                where coalesce(is_deleted, false) = false
                order by company_code
                """
            )
        ).mappings().all()
        print("Companies:")
        for c in companies:
            print(f"  {c['company_code']}  {c['company_name']}  {c['id']}")

        # Map employee_code -> employee row
        emps = conn.execute(
            text(
                """
                select id, employee_code, first_name, last_name, company_id, branch_id,
                       tenant_id, status
                from master.master_employee
                where coalesce(is_deleted, false) = false
                """
            )
        ).mappings().all()
        emp_by_code = {str(e["employee_code"] or "").strip().upper(): e for e in emps}
        print(f"Active employees in DB: {len(emp_by_code)}")

        # Existing CO leave types per company
        co_types = conn.execute(
            text(
                """
                select id, company_id, leave_type_code, leave_type_name, tenant_id
                from hr.hr_leave_type
                where coalesce(is_deleted, false) = false
                  and upper(leave_type_code) = 'CO'
                """
            )
        ).mappings().all()
        co_by_company = {r["company_id"]: r for r in co_types}
        print(f"Existing CO leave types: {len(co_by_company)}")

        # Tenant id from first employee / company context
        tenant_id = conn.execute(
            text(
                """
                select tenant_id from master.master_employee
                where coalesce(is_deleted, false) = false
                limit 1
                """
            )
        ).scalar()
        if tenant_id is None:
            tenant_id = conn.execute(
                text("select tenant_id from organization.org_company limit 1")
            ).scalar()
        print(f"tenant_id: {tenant_id}")

        created_types = 0
        created_bal = 0
        updated_bal = 0
        skipped = 0
        errors: list[str] = []
        results: list[dict] = []

        for idx, raw in enumerate(rows, start=2):
            code = str(raw.get("employee_code") or "").strip().upper()
            type_code = str(raw.get("leave_type_code") or "CO").strip().upper() or "CO"
            remaining = Decimal(str(raw.get("remaining") or 0))
            used = Decimal(str(raw.get("used") or 0))
            accrued = Decimal(str(raw.get("accrued") or 0))
            year_raw = raw.get("balance_year")
            year = int(year_raw) if year_raw not in (None, "") else year_default

            if type_code != "CO":
                skipped += 1
                errors.append(f"Row {idx}: only CO supported in this seed ({type_code})")
                continue

            emp = emp_by_code.get(code)
            if emp is None:
                skipped += 1
                errors.append(f"Row {idx}: employee '{code}' not found")
                continue
            if emp["company_id"] is None or emp["branch_id"] is None:
                skipped += 1
                errors.append(f"Row {idx}: employee '{code}' missing company/branch")
                continue

            company_id = emp["company_id"]
            branch_id = emp["branch_id"]
            emp_tenant = emp.get("tenant_id") or tenant_id

            # Ensure CO leave type for this company
            lt = co_by_company.get(company_id)
            if lt is None:
                # Try clone name from any existing CO
                sample = next(iter(co_by_company.values()), None)
                lt_id = uuid4()
                if not dry:
                    conn.execute(
                        text(
                            """
                            insert into hr.hr_leave_type (
                              id, tenant_id, company_id, leave_type_code, leave_type_name,
                              is_paid, max_days_per_year, status,
                              requires_attachment, carry_forward_allowed, encashment_allowed,
                              sandwich_rule_enabled, leave_cycle_start_day,
                              created_at, created_by, updated_at, updated_by, version, is_deleted
                            ) values (
                              :id, :tenant_id, :company_id, 'CO', 'Comp Off',
                              true, 0, 'active',
                              false, false, false,
                              false, 1,
                              :now, :user, :now, :user, 1, false
                            )
                            """
                        ),
                        {
                            "id": lt_id,
                            "tenant_id": emp_tenant or (sample["tenant_id"] if sample else tenant_id),
                            "company_id": company_id,
                            "now": now,
                            "user": system_user,
                        },
                    )
                lt = {
                    "id": lt_id,
                    "company_id": company_id,
                    "leave_type_code": "CO",
                    "leave_type_name": "Comp Off",
                    "tenant_id": emp_tenant or tenant_id,
                }
                co_by_company[company_id] = lt
                created_types += 1
                print(f"  + created CO leave type for company {company_id}")

            leave_type_id = lt["id"]
            # opening so closing = remaining when accrued/used applied
            # closing = opening + accrued - used = remaining
            # => opening = remaining + used - accrued
            opening = remaining + used - accrued
            closing = opening + accrued - used

            existing = conn.execute(
                text(
                    """
                    select id, opening_balance, accrued, used, closing_balance, status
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
                    "leave_type_id": leave_type_id,
                    "year": year,
                },
            ).mappings().first()

            if existing is None:
                bal_id = uuid4()
                if not dry:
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
                            "id": bal_id,
                            "tenant_id": emp_tenant or tenant_id,
                            "company_id": company_id,
                            "branch_id": branch_id,
                            "employee_id": emp["id"],
                            "leave_type_id": leave_type_id,
                            "year": year,
                            "opening": opening,
                            "accrued": accrued,
                            "used": used,
                            "closing": closing,
                            "now": now,
                            "user": system_user,
                        },
                    )
                created_bal += 1
                action = "created"
                balance_id = bal_id
            else:
                bal_id = existing["id"]
                if not dry:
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
                            "id": bal_id,
                            "opening": opening,
                            "accrued": accrued,
                            "used": used,
                            "closing": closing,
                            "now": now,
                            "user": system_user,
                        },
                    )
                updated_bal += 1
                action = "updated"
                balance_id = bal_id

            results.append(
                {
                    "employee_code": code,
                    "name": f"{emp['first_name'] or ''} {emp['last_name'] or ''}".strip(),
                    "action": action,
                    "remaining": str(remaining),
                    "used": str(used),
                    "closing": str(closing),
                    "balance_id": str(balance_id),
                }
            )

        # Summary verify
        verify = conn.execute(
            text(
                """
                select c.company_code,
                       count(*) as rows,
                       coalesce(sum(b.closing_balance),0) as remaining_sum,
                       coalesce(sum(b.used),0) as used_sum
                from hr.hr_leave_balance b
                join hr.hr_leave_type lt on lt.id = b.leave_type_id
                join organization.org_company c on c.id = b.company_id
                where coalesce(b.is_deleted, false) = false
                  and upper(lt.leave_type_code) = 'CO'
                  and b.status = 'open'
                  and b.balance_year = :year
                group by c.company_code
                order by c.company_code
                """
            ),
            {"year": year_default},
        ).mappings().all()

        print("\n=== RESULT ===")
        print(f"CO types created: {created_types}")
        print(f"Balances created: {created_bal}")
        print(f"Balances updated: {updated_bal}")
        print(f"Skipped: {skipped}")
        if errors:
            print(f"Errors ({len(errors)}):")
            for e in errors[:40]:
                print(f"  {e}")
            if len(errors) > 40:
                print(f"  ... +{len(errors) - 40} more")
        print("\nCO balances in DB after run (open, FY):")
        for v in verify:
            print(
                f"  {v['company_code']}: rows={v['rows']} "
                f"remaining_sum={v['remaining_sum']} used_sum={v['used_sum']}"
            )
        print(f"\nSample seeded ({min(10, len(results))}):")
        for r in results[:10]:
            print(
                f"  {r['action']:8} {r['employee_code']} {r['name'][:28]:28} "
                f"rem={r['remaining']} used={r['used']}"
            )

        # Write result CSV next to import files
        out_csv = Path(__file__).resolve().parent / "CO_Balance_SEED_RESULT_test_vm.csv"
        with out_csv.open("w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(
                f,
                fieldnames=["employee_code", "name", "action", "remaining", "used", "closing", "balance_id"],
            )
            w.writeheader()
            w.writerows(results)
        print(f"\nResult file: {out_csv}")
        if dry:
            print("DRY-RUN: rolling back (transaction will abort by design).")
            raise SystemExit(0)


if __name__ == "__main__":
    main()
