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
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='master' AND table_name='master_employee'
        AND (column_name ILIKE '%mail%' OR column_name ILIKE '%email%' OR column_name ILIKE '%personal%' OR column_name ILIKE '%official%')
      ORDER BY 1
    """)
    print('EMP_EMAIL_COLS', [r[0] for r in cur.fetchall()])
    cur.execute("""
      SELECT table_schema||'.'||table_name, column_name
      FROM information_schema.columns
      WHERE table_schema IN ('master','hr','organization')
        AND column_name ILIKE '%email%'
      ORDER BY 1,2
    """)
    print('ALL_EMAIL_COLS:')
    for r in cur.fetchall(): print(r)
