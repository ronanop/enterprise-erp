from pathlib import Path
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break

engine = create_engine(url, connect_args={"connect_timeout": 10})
with engine.connect() as c:
    print("db", c.execute(text("select current_database(), inet_server_addr()")).fetchone())
    rows = c.execute(
        text(
            """
            select e.employee_code, lt.leave_type_code, lt.id::text as leave_type_id,
                   b.balance_year, b.opening_balance, b.accrued, b.used, b.closing_balance,
                   b.status, b.is_deleted, co.company_code,
                   b.company_id::text as bal_company, e.company_id::text as emp_company,
                   lt.company_id::text as lt_company
            from hr.hr_leave_balance b
            join hr.hr_leave_type lt on lt.id = b.leave_type_id
            join master.master_employee e on e.id = b.employee_id
            join organization.org_company co on co.id = b.company_id
            where upper(lt.leave_type_code) = 'CO'
              and upper(e.employee_code) in ('CDPL5319','CT5174','CDPL5188','CT1929')
            order by e.employee_code
            """
        )
    ).mappings().all()
    print("sample rows", len(rows))
    for r in rows:
        print(dict(r))

    print("\nyear counts")
    for r in c.execute(
        text(
            """
            select b.balance_year, count(*) n,
                   sum(b.closing_balance) rem, sum(b.used) used
            from hr.hr_leave_balance b
            join hr.hr_leave_type lt on lt.id = b.leave_type_id
            where upper(lt.leave_type_code) = 'CO'
              and b.is_deleted = false and b.status = 'open'
            group by b.balance_year
            order by b.balance_year
            """
        )
    ):
        print(r)

    print("\nCO leave types")
    for r in c.execute(
        text(
            """
            select lt.id::text, lt.leave_type_code, lt.leave_type_name, lt.status,
                   lt.is_deleted, c.company_code
            from hr.hr_leave_type lt
            join organization.org_company c on c.id = lt.company_id
            where upper(lt.leave_type_code) = 'CO' or lower(lt.leave_type_name) like '%comp%'
            order by c.company_code
            """
        )
    ).mappings():
        print(dict(r))
