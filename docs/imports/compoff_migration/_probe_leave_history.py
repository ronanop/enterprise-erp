from pathlib import Path
from sqlalchemy import create_engine, text

ROOT = Path(__file__).resolve().parents[3]
url = None
for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        url = line.split("=", 1)[1].strip()
        break
e = create_engine(url, connect_args={"connect_timeout": 10})
with e.connect() as c:
    print("leave_requests", c.execute(text("select count(*) from hr.hr_leave_request where is_deleted=false")).scalar())
    print("by status", c.execute(text("select status, count(*) from hr.hr_leave_request where is_deleted=false group by status")).fetchall())
    print(
        "Aman",
        c.execute(
            text(
                """
                select lt.leave_type_code, r.start_date, r.end_date, r.days_count, r.status
                from hr.hr_leave_request r
                join hr.hr_leave_type lt on lt.id=r.leave_type_id
                join master.master_employee e on e.id=r.employee_id
                where upper(e.employee_code)='CDPL5319' and r.is_deleted=false
                order by r.start_date desc nulls last
                limit 20
                """
            )
        ).fetchall(),
    )
    print(
        "adjustments",
        c.execute(text("select count(*) from hr.hr_leave_adjustment where is_deleted=false")).scalar(),
    )
    print(
        "sample CL/SL/CO approved recent",
        c.execute(
            text(
                """
                select e.employee_code, lt.leave_type_code, r.start_date, r.end_date, r.days_count, r.status
                from hr.hr_leave_request r
                join hr.hr_leave_type lt on lt.id=r.leave_type_id
                join master.master_employee e on e.id=r.employee_id
                where r.is_deleted=false and r.status='approved'
                  and upper(lt.leave_type_code) in ('CL','SL','CO','EL')
                order by r.start_date desc
                limit 15
                """
            )
        ).fetchall(),
    )
