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
      SELECT e.employee_code,
             TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,'')) AS name,
             e.email, e.email_lookup, e.mobile, e.status, e.designation
      FROM master.master_employee e
      WHERE COALESCE(e.is_deleted,false)=false
        AND (
          e.employee_code ILIKE 'INT%'
          OR LOWER(TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,''))) LIKE '%deevan%'
          OR LOWER(TRIM(COALESCE(e.first_name,'')||' '||COALESCE(e.last_name,''))) LIKE '%devansh%'
        )
      ORDER BY e.employee_code
    """)
    rows=cur.fetchall()
    print('ROWS', len(rows))
    for r in rows:
      print('---')
      print('code:', r[0], 'name:', r[1], 'status:', r[5], 'desig:', r[6])
      print('email:', r[2])
      print('email_lookup:', r[3])
