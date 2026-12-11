from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u = url.replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(u, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      WITH latest AS (
        SELECT DISTINCT ON (es.employee_id) es.employee_id, es.salary_structure_id
        FROM payroll.pay_employee_salary es
        WHERE COALESCE(es.is_deleted,false)=false AND es.status='active'
        ORDER BY es.employee_id, es.effective_from DESC NULLS LAST, es.created_at DESC NULLS LAST
      )
      SELECT s.employer_contribution::text, COUNT(*)
      FROM latest l
      JOIN payroll.pay_salary_structure s ON s.id=l.salary_structure_id
      GROUP BY 1 ORDER BY COUNT(*) DESC
    """)
    print('ACTIVE_M_DIST:')
    for r in cur.fetchall(): print(r)
    cur.execute("""
      SELECT COUNT(*) FROM payroll.pay_salary_structure
      WHERE COALESCE(is_deleted,false)=false AND employer_contribution::numeric=3250
    """)
    print('STILL_3250_STRUCTURES', cur.fetchone()[0])
