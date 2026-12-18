import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal  # noqa: E402
from sqlalchemy import text  # noqa: E402

db = SessionLocal()
for r in db.execute(text(
    "select document_number, status, gross_salary, total_deductions, net_salary, payslip_json "
    "from payroll.pay_payslip where employee_id='a804d5ad-c893-4a90-bbc6-71fd7e937e01' and is_deleted=false order by document_number"
)):
    pj = r[5]
    att = pj.get('attendance', {})
    print(r[0], r[1], 'gross', r[2], 'ded', r[3], 'net', r[4], pj['period']['code'])
    print('   ded', [(d['label'], d['amount']) for d in pj['deductions']])
    print('   att', {k: att.get(k) for k in ('period_days', 'total_working_days', 'present', 'lop_days', 'net_payable_days')})
db.close()
