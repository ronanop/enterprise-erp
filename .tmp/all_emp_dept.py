import os
from pathlib import Path
from collections import defaultdict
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
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    cur.execute("""
      SELECT c.company_code, COALESCE(d.department_name,'(NO DEPARTMENT)') AS dept,
             COUNT(*) AS n
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      WHERE COALESCE(e.is_deleted,false)=false
      GROUP BY 1,2 ORDER BY 1, n DESC
    """)
    print('=== COUNT BY COMPANY / DEPARTMENT ===')
    for r in cur.fetchall(): print(f'{r[0]}|{r[1]}|{r[2]}')
    cur.execute("""
      SELECT COALESCE(d.department_name,'(NO DEPARTMENT)'), COUNT(*)
      FROM master.master_employee e
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      WHERE COALESCE(e.is_deleted,false)=false
      GROUP BY 1 ORDER BY 2 DESC
    """)
    print('=== OVERALL BY DEPARTMENT ===')
    for r in cur.fetchall(): print(f'{r[0]}|{r[1]}')
    cur.execute("""
      SELECT COUNT(*) FROM master.master_employee WHERE COALESCE(is_deleted,false)=false
    """)
    print('TOTAL', cur.fetchone()[0])
    # employee list by department
    cur.execute("""
      SELECT COALESCE(d.department_name,'(NO DEPARTMENT)') AS dept, c.company_code,
             e.employee_code, TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name, e.status
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      LEFT JOIN organization.org_department d ON d.id=e.department_id
      WHERE COALESCE(e.is_deleted,false)=false
      ORDER BY dept, c.company_code, e.employee_code
    """)
    cur_dept=None
    print('=== EMPLOYEE LIST BY DEPARTMENT ===')
    for dept,cc,code,name,status in cur.fetchall():
      if dept!=cur_dept:
        print(f'\n[{dept}]'); cur_dept=dept
      print(f'  {code}|{name}|{cc}|{status}')
