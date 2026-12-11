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
      SELECT e.employee_code, TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.status, e.is_deleted, c.company_code, emp.employment_type
      FROM master.master_employee e
      JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN LATERAL (
        SELECT employment_type FROM hr.hr_employment h
        WHERE h.employee_id=e.id AND COALESCE(h.is_deleted,false)=false
        ORDER BY h.created_at DESC NULLS LAST LIMIT 1
      ) emp ON true
      WHERE e.employee_code='CT5357'
    """)
    print(cur.fetchone())
