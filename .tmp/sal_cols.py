from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    for t in ['pay_salary_structure','pay_salary_structure_line','pay_employee_salary','pay_employee_salary_component','pay_salary_component','pay_payroll_run_line']:
      cur.execute("""
        SELECT column_name FROM information_schema.columns
        WHERE table_schema='payroll' AND table_name=%s ORDER BY ordinal_position
      """, (t,))
      print(t, ':', [r[0] for r in cur.fetchall()])
