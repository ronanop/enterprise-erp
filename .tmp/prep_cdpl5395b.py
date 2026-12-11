import os
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg
url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT d.id, d.department_code, d.department_name, d.branch_id, d.status
      FROM organization.org_department d
      WHERE d.company_id='b8b92e3e-6215-47ef-b9a5-4c4e482122bc' AND COALESCE(d.is_deleted,false)=false
      ORDER BY d.department_name
    """)
    print('ALL_DEMOCO_DEPTS:')
    for r in cur.fetchall(): print(r)
    # sales people on digitech - what dept?
    cur.execute("""
      SELECT e.employee_code, e.designation, d.department_name, e.reporting_manager_id
      FROM master.master_employee e
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      WHERE e.company_id='b8b92e3e-6215-47ef-b9a5-4c4e482122bc'
        AND COALESCE(e.is_deleted,false)=false
        AND (e.designation ILIKE '%bdm%' OR e.designation ILIKE '%sales%' OR e.designation ILIKE '%account%' OR d.department_name ILIKE '%sale%')
      LIMIT 20
    """)
    print('SALESISH:')
    for r in cur.fetchall(): print(r)
    # dept columns for create
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='organization' AND table_name='org_department' ORDER BY ordinal_position
    """)
    print('DEPT_COLS', [r[0] for r in cur.fetchall()])
    # email unique check
    cur.execute("SELECT employee_code, email FROM master.master_employee WHERE email ILIKE '%puneet%' OR email_lookup IS NOT NULL LIMIT 5")
