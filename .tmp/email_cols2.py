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
      SELECT table_schema||'.'||table_name, column_name
      FROM information_schema.columns
      WHERE table_schema IN ('master','hr','organization','payroll')
        AND (
          column_name ILIKE '%mail%'
          OR column_name ILIKE '%personal%'
          OR column_name ILIKE '%alternate%'
          OR column_name ILIKE '%official%'
          OR column_name ILIKE '%work_email%'
          OR column_name ILIKE '%contact%'
        )
      ORDER BY 1,2
    """)
    for r in cur.fetchall(): print(r)
    cur.execute("""
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='hr' AND table_name='hr_employee_profile'
      ORDER BY 1
    """)
    print('PROFILE', [r[0] for r in cur.fetchall()])
