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
# compare module role for working admins
with psycopg.connect(url, connect_timeout=10) as conn:
  with conn.cursor() as cur:
    for email in ('mehak.arora@cachedigitech.com','vineet.kumar@cachedigitech.com','shweta.gaba@cachedigitech.com','anupama@cachedigitech.com'):
      cur.execute("""
        SELECT u.email, u.must_change_password, u.employee_id IS NOT NULL AS has_emp_link,
               u.status, m.module_key, m.role
        FROM foundation.sec_user u
        LEFT JOIN foundation.sec_user_module m ON m.user_id=u.id
        WHERE LOWER(u.email)=LOWER(%s)
      """, (email,))
      print(cur.fetchall())
