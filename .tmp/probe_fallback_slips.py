import json
import re
from pathlib import Path
import psycopg

env = Path('.env').read_text(encoding='utf-8')
url = re.search(r'^DATABASE_URL_FALLBACK=(.+)$', env, re.M).group(1).strip().replace('postgresql+psycopg://', 'postgresql://')
try:
    conn = psycopg.connect(url, connect_timeout=5)
except Exception as e:
    print('connect failed:', type(e).__name__, str(e)[:200])
    raise SystemExit
cur = conn.cursor()
cur.execute("select count(*) from payroll.pay_payslip")
print('slips', cur.fetchone())
cur.execute("""select p.document_number, p.status, p.gross_salary, p.total_deductions, p.net_salary,
  p.payslip_json->'period'->>'code', p.payslip_json->'employee'->>'code', p.created_at
  from payroll.pay_payslip p where p.payslip_json::text ilike '%VPL5381%' or p.payslip_json::text ilike '%Navin%' order by p.created_at""")
for r in cur.fetchall():
    print(r)
