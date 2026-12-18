import json
import sys
from decimal import Decimal

sys.path.insert(0, 'apps/api')
import psycopg

from src.modules.payroll.domain.payslip_projection_calculator import (
    ProjectionInput,
    compute_fy_summary,
    recurring_from_payslip_json,
    snapshot_from_payslip_payload,
)

url = [
    l.split('=', 1)[1].strip().strip('"').strip("'")
    for l in open('.env', encoding='utf-8')
    if l.startswith('DATABASE_URL=') and 'FALLBACK' not in l
][0].replace('postgresql+psycopg://', 'postgresql://')
EMP = '48f8e86f-ae04-403f-8efc-bb9d1c9708d5'
with psycopg.connect(url) as c, c.cursor() as cur:
    cur.execute(
        "select id, status, gross_salary, total_deductions, net_salary, payslip_json, created_at "
        "from payroll.pay_payslip where employee_id=%s and is_deleted=false order by created_at",
        (EMP,),
    )
    rows = cur.fetchall()
snaps = []
for r in rows:
    pj = r[5] if isinstance(r[5], dict) else json.loads(r[5] or '{}')
    print(r[0], r[1], r[2], r[3], r[4], pj.get('period') or pj.get('month') or pj.get('pay_month'))
    print('  earnings', [(e.get('label'), e.get('amount')) for e in pj.get('earnings', [])])
    print('  deductions', [(e.get('code'), e.get('label'), e.get('amount')) for e in pj.get('deductions', [])])
    print('  keys', list(pj.keys()))
    print('  att', pj.get('attendance'))
    print('  rec', recurring_from_payslip_json(pj, r[2]))
