import sys
from pathlib import Path
sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal
from sqlalchemy import text
db = SessionLocal()
E = '48f8e86f-ae04-403f-8efc-bb9d1c9708d5'
print(list(db.execute(text("select date_of_joining from master.master_employee where id=:e"), {'e': E})))
print(list(db.execute(text("select date_of_joining from hr.hr_employment where employee_id=:e and coalesce(is_deleted,false)=false"), {'e': E})))
print(list(db.execute(text("select min(attendance_date), max(attendance_date), count(*) from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false"), {'e': E})))
for r in db.execute(text("select to_char(attendance_date,'YYYY-MM'), min(attendance_date), max(attendance_date), count(*) from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false group by 1 order by 1"), {'e': E}):
    print(tuple(r))
