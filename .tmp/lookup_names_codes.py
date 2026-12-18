import os, re
from pathlib import Path
ROOT = Path('.').resolve()
for line in (ROOT/'.env').open(encoding='utf-8'):
  line=line.strip()
  if not line or line.startswith('#') or '=' not in line: continue
  k,v=line.split('=',1)
  os.environ.setdefault(k, v.strip().strip('"').strip("'"))
import psycopg

url=os.environ['DATABASE_URL'].replace('postgresql+psycopg://','postgresql://').replace('172.16.200.156','172.16.200.159')

# query label -> list of SQL name match fragments (AND groups as tuples of ORs)
searches = [
  ('Prachi Chauhan', ["first_name ILIKE '%prachi%'", "last_name ILIKE '%chauhan%'"]),
  ('Abhishek Chatbhuj', ["first_name ILIKE '%abhishek%'", "(last_name ILIKE '%chat%' OR last_name ILIKE '%chaub%' OR last_name ILIKE '%chatur%' OR last_name ILIKE '%bhuj%')"]),
  ('Ashish Ranjan', ["(first_name ILIKE '%ashish%' OR first_name ILIKE '%asahihsh%')", "(last_name ILIKE '%ranjan%' OR last_name ILIKE '%ranajan%')"]),
  ('Avinash/Abhinash Sonavane', ["(first_name ILIKE '%avinash%' OR first_name ILIKE '%abhinash%')", "last_name ILIKE '%sonavane%'"]),
  ('Deevanshu', ["(first_name ILIKE '%deevan%' OR first_name ILIKE '%devansh%')"]),
  ('Gulshan', ["first_name ILIKE '%gulshan%'"]),
  ('Lata', ["first_name ILIKE '%lata%'"]),
  ('Manish/Mahish Parashar', ["(first_name ILIKE '%manish%' OR first_name ILIKE '%mahish%')", "last_name ILIKE '%parashar%'"]),
  ('Manish/Mahish Sharma', ["(first_name ILIKE '%manish%' OR first_name ILIKE '%mahish%')", "last_name ILIKE '%sharma%'"]),
  ('Mohit', ["first_name ILIKE '%mohit%'"]),
  ('Puneet Sharma', ["first_name ILIKE '%puneet%'", "last_name ILIKE '%sharma%'"]),
  ('Rahul Deswal', ["(first_name ILIKE '%rahul%' OR first_name ILIKE '%rhut%')", "(last_name ILIKE '%deswal%' OR last_name ILIKE '%deshwal%')"]),
  ('Rakesh Kumar', ["first_name ILIKE '%rakesh%'", "(last_name ILIKE '%kumar%' OR last_name ILIKE '.%')"]),
  ('Saba Naz', ["(first_name ILIKE '%saba%' OR first_name ILIKE '%shajda%')", "(last_name ILIKE '%naz%' OR last_name ILIKE '%begam%' OR last_name ILIKE '%begum%')"]),
  ('Saket', ["first_name ILIKE '%saket%'"]),
  ('Saurabh Singh', ["(first_name ILIKE '%saurabh%' OR first_name ILIKE '%sourabh%')", "last_name ILIKE '%singh%'"]),
  ('Shashi Prabhu', ["first_name ILIKE '%shashi%'", "(last_name ILIKE '%prabhu%' OR last_name ILIKE '%prabh%')"]),
  ('Shilpa Shribathry', ["first_name ILIKE '%shilpa%'", "(last_name ILIKE '%shri%' OR last_name ILIKE '%bathry%' OR last_name ILIKE '%bhatt%')"]),
  ('Sourabh', ["(first_name ILIKE '%sourabh%' OR first_name ILIKE '%saurabh%')"]),
  ('Vinod', ["first_name ILIKE '%vinod%'"]),
]

with psycopg.connect(url, connect_timeout=15) as conn:
  with conn.cursor() as cur:
    cur.execute('SELECT inet_server_addr()'); print('HOST', cur.fetchone()[0])
    for label, conds in searches:
      where = ' AND '.join(f'({c})' for c in conds)
      cur.execute(f"""
        SELECT e.employee_code,
               TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
               e.status, c.company_code, e.designation
        FROM master.master_employee e
        LEFT JOIN organization.org_company c ON c.id=e.company_id
        WHERE COALESCE(e.is_deleted,false)=false AND {where}
        ORDER BY e.employee_code
      """)
      rows=cur.fetchall()
      print(f'\n=== {label} ({len(rows)}) ===')
      if not rows:
        # broader fallback: first token only
        print('  NOT FOUND')
      else:
        for r in rows:
          print(f'  {r[0]} | {r[1]} | {r[2]} | {r[3]} | {r[4]}')
