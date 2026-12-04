"""Check if UI employee-id collapse vs seeded balance employee_id causes Comp Off = 0."""

from pathlib import Path
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break

engine = create_engine(url, connect_args={"connect_timeout": 10})
codes = ["CDPL5319", "CDPL5188", "CT5174", "CT1929", "CDPL2650"]

with engine.connect() as c:
    print("=== Duplicate employee codes? ===")
    for code in codes:
        rows = c.execute(
            text(
                """
                select id::text, employee_code, first_name, last_name, status,
                       company_id::text, is_deleted
                from master.master_employee
                where upper(employee_code) = :code
                order by is_deleted, created_at
                """
            ),
            {"code": code},
        ).mappings().all()
        print(code, "rows", len(rows))
        for r in rows:
            print(" ", dict(r))

    print("\n=== Where CO balance is attached ===")
    for code in codes:
        rows = c.execute(
            text(
                """
                select e.id::text as emp_id, e.employee_code, e.status,
                       b.closing_balance, b.used, b.balance_year,
                       lt.leave_type_code
                from hr.hr_leave_balance b
                join master.master_employee e on e.id = b.employee_id
                join hr.hr_leave_type lt on lt.id = b.leave_type_id
                where upper(e.employee_code) = :code
                  and upper(lt.leave_type_code) = 'CO'
                  and b.is_deleted = false
                """
            ),
            {"code": code},
        ).mappings().all()
        for r in rows:
            print(dict(r))

    print("\n=== Active directory-like employees with same codes as CO balances ===")
    # For each CO balance, is there another active employee with same code different id?
    mismatches = c.execute(
        text(
            """
            with co as (
              select b.employee_id, e.employee_code, b.closing_balance
              from hr.hr_leave_balance b
              join hr.hr_leave_type lt on lt.id = b.leave_type_id
              join master.master_employee e on e.id = b.employee_id
              where upper(lt.leave_type_code)='CO' and b.is_deleted=false and b.status='open'
                and b.closing_balance > 0
            )
            select co.employee_code, co.employee_id::text as bal_emp_id, co.closing_balance,
                   e2.id::text as other_active_id, e2.status as other_status
            from co
            join master.master_employee e2
              on upper(e2.employee_code)=upper(co.employee_code)
             and e2.id <> co.employee_id
             and e2.is_deleted=false
            order by co.employee_code
            limit 40
            """
        )
    ).mappings().all()
    print("mismatch candidates", len(mismatches))
    for r in mismatches[:20]:
        print(dict(r))
