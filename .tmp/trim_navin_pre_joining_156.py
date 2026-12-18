"""Remove Navin (VPL5381) pre-joining data: attendance + Excel leave requests before DOJ; reset DOJ/effective dates."""
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal, engine  # noqa: E402
from sqlalchemy import text  # noqa: E402

EMP = UUID('48f8e86f-ae04-403f-8efc-bb9d1c9708d5')
USER = UUID('044627e6-c2ae-4d6f-975e-5a009144e129')
STRUCT = UUID('823149d4-ccbc-474a-b701-332b23b87a6c')
SAL = UUID('6efd672f-084f-4b07-a9be-9f9b01a8cd0b')
DOJ = date.fromisoformat(next((a for a in sys.argv[1:] if a[:2] == '20'), '2026-08-11'))
APPLY = '--apply' in sys.argv
print('DB:', engine.url.host, engine.url.database, 'DOJ ->', DOJ)
db = SessionLocal()
now = datetime.now(timezone.utc)
p = {'e': EMP, 'd': DOJ, 'n': now, 'u': USER}
try:
    n_att = db.execute(text("select count(*) from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false and attendance_date<:d"), p).scalar()
    n_lv = db.execute(text("select count(*) from hr.hr_leave_request where employee_id=:e and coalesce(is_deleted,false)=false and start_date<:d"), p).scalar()
    print('attendance rows before DOJ:', n_att, '| leave requests before DOJ:', n_lv)
    if APPLY:
        db.execute(text("update hr.hr_attendance set is_deleted=true, deleted_at=:n, deleted_by=:u where employee_id=:e and coalesce(is_deleted,false)=false and attendance_date<:d"), p)
        db.execute(text("update hr.hr_leave_request set is_deleted=true, deleted_at=:n, deleted_by=:u where employee_id=:e and coalesce(is_deleted,false)=false and start_date<:d"), p)
        db.execute(text("update master.master_employee set date_of_joining=:d, updated_at=:n where id=:e"), p)
        db.execute(text("update hr.hr_employment set date_of_joining=:d, updated_at=:n where employee_id=:e and coalesce(is_deleted,false)=false"), p)
        db.execute(text("update payroll.pay_salary_structure set effective_from=:d, updated_at=:n, version=version+1 where id=:s"), {**p, 's': STRUCT})
        db.execute(text("update payroll.pay_employee_salary set effective_from=:d, updated_at=:n, version=version+1 where id=:s"), {**p, 's': SAL})
        db.commit()
        print('COMMITTED')
    for r in db.execute(text("select to_char(attendance_date,'YYYY-MM'), count(*), min(attendance_date) from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false group by 1 order by 1"), p):
        print(tuple(r))
    print(list(db.execute(text("select date_of_joining from master.master_employee where id=:e"), p)))
finally:
    db.close()
