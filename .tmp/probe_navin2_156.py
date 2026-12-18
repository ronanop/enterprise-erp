import sys
from pathlib import Path

sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal  # noqa: E402
from sqlalchemy import text  # noqa: E402

EMP = '48f8e86f-ae04-403f-8efc-bb9d1c9708d5'
CO = '4a594594-fdce-4050-9d4b-11e3e5e147ac'
db = SessionLocal()


def q(sql, **p):
    return [tuple(r) for r in db.execute(text(sql), p)]


print('emp', q("select employee_code, date_of_joining, status, company_id, branch_id, department_id from master.master_employee where id=:e", e=EMP))
print('employment', q("select id, date_of_joining, employment_type, status, management_group_id, payroll_eligible from hr.hr_employment where employee_id=:e and coalesce(is_deleted,false)=false", e=EMP))
print('structures cols', [r[0] for r in q("select column_name from information_schema.columns where table_schema='payroll' and table_name='pay_salary_structure'")])
print('structures', q("select * from payroll.pay_salary_structure where company_id=:c and is_deleted=false", c=CO))
print('salary', q("select id, salary_structure_id, effective_from, ctc_amount, gross_amount, status, employment_id from payroll.pay_employee_salary where employee_id=:e and is_deleted=false", e=EMP))
print('leave types', q("select id, leave_type_code, leave_type_name, is_paid, status, company_id from hr.hr_leave_type where coalesce(is_deleted,false)=false"))
print('leave reqs', q("select count(*) from hr.hr_leave_request where employee_id=:e and coalesce(is_deleted,false)=false", e=EMP))
print('att', q("select to_char(attendance_date,'YYYY-MM'), attendance_status, source, count(*) from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false group by 1,2,3 order by 1,2,3", e=EMP))
print('periods', q("select period_code, company_id from payroll.pay_payroll_period where is_deleted=false"))
print('policy', q("select period_day_denominator, payroll_cycle_start_day, sandwich_enabled from payroll.pay_payroll_policy where company_id=:c", c=CO))
print('weekly off', q("select id, company_id, is_default, status, rules_json from hr.hr_weekly_off_policy where coalesce(is_deleted,false)=false"))
print('leave cols', [r[0] for r in q("select column_name from information_schema.columns where table_schema='hr' and table_name='hr_leave_request'")])
db.close()
