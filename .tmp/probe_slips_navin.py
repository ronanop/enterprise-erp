import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal, engine
from sqlalchemy import text
print(engine.url.host, engine.url.database)
db = SessionLocal()
q = lambda s, **p: [tuple(r) for r in db.execute(text(s), p)]
print('slips by company/status:', q("select company_id, status, count(*), max(created_at) from payroll.pay_payslip group by 1,2"))
print('runs:')
for r in q("select r.document_number, r.status, r.created_at, r.is_deleted, r.target_employee_id, p.period_code from payroll.pay_payroll_run r left join payroll.pay_payroll_period p on p.id=r.payroll_period_id where r.company_id='4a594594-fdce-4050-9d4b-11e3e5e147ac' order by p.period_code, r.created_at"):
    print('  ', r)
print('lines:')
for r in q("select p.period_code, l.employee_id, l.paid_days, l.period_days, l.lop_days, l.gross_earnings, l.total_deductions, l.net_pay from payroll.pay_payroll_run_line l join payroll.pay_payroll_run r on r.id=l.payroll_run_id join payroll.pay_payroll_period p on p.id=r.payroll_period_id where l.company_id='4a594594-fdce-4050-9d4b-11e3e5e147ac' and coalesce(l.is_deleted,false)=false order by p.period_code"):
    print('  ', r)
print('slips (Vyuha):')
for r in q("select p.document_number, p.status, p.gross_salary, p.total_deductions, p.net_salary, p.payslip_json->'period'->>'code', p.payslip_json->'deductions', p.created_at from payroll.pay_payslip p where p.company_id='4a594594-fdce-4050-9d4b-11e3e5e147ac' and coalesce(p.is_deleted,false)=false order by p.created_at"):
    print('  ', r[:6], json.dumps(r[6]), r[7])
