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
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    for q in [
      "first_name ILIKE '%abhishek%'",
      "last_name ILIKE '%chat%' OR last_name ILIKE '%bhuj%' OR last_name ILIKE '%chaub%'",
      "first_name ILIKE '%shashi%' OR last_name ILIKE '%prabhu%' OR last_name ILIKE '%prabh%'",
      "first_name ILIKE '%saba%' OR first_name ILIKE '%naz%' OR last_name ILIKE '%naz%'",
      "first_name ILIKE '%abhinash%' OR first_name ILIKE '%avinash%'",
    ]:
      cur.execute(f"""
        SELECT employee_code, TRIM(COALESCE(first_name,'')||' '||COALESCE(last_name,'')), status, designation
        FROM master.master_employee
        WHERE COALESCE(is_deleted,false)=false AND ({q})
        ORDER BY employee_code LIMIT 30
      """)
      print('Q:', q)
      for r in cur.fetchall(): print(' ', r)
