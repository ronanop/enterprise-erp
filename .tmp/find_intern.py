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
    # discover columns / enums related to intern / employment type
    cur.execute("""
      SELECT table_schema||'.'||table_name, column_name
      FROM information_schema.columns
      WHERE table_schema IN ('master','hr','organization','payroll')
        AND (
          column_name ILIKE '%intern%'
          OR column_name ILIKE '%employment%type%'
          OR column_name ILIKE '%emp_type%'
          OR column_name ILIKE '%worker%type%'
          OR column_name ILIKE '%category%'
          OR column_name ILIKE '%designation%'
          OR column_name ILIKE '%job_title%'
        )
      ORDER BY 1,2
    """)
    print('COLS:')
    for r in cur.fetchall(): print(r)
    cur.execute("""
      SELECT DISTINCT designation FROM master.master_employee
      WHERE designation ILIKE '%intern%' OR designation ILIKE '%trainee%'
      LIMIT 30
    """)
    print('DESIG:', cur.fetchall())
