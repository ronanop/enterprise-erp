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
codes = [
'CDPL0238','CDPL0319','CDPL0324','INT001','CDPL5371','CT5395','RS5219','CT5392','CDPL0327',
'VPL5384','CDPL5395','CDPL5334','CDPL0317','RS5220','CCPL5326','CDPL5367','INT003','CDPL5195',
'CDPL0227','RS5197'
]
with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute("""
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.date_of_joining, e.status, c.company_code
      FROM master.master_employee e
      LEFT JOIN organization.org_company c ON c.id=e.company_id
      WHERE e.employee_code = ANY(%s) AND COALESCE(e.is_deleted,false)=false
      ORDER BY e.employee_code
    """, (codes,))
    print('code|name|DOJ|status|company')
    for r in cur.fetchall():
      print(f'{r[0]}|{r[1]}|{r[2]}|{r[3]}|{r[4]}')
