from pathlib import Path
import psycopg
ROOT = Path('.').resolve()
url=None
with (ROOT/'.env').open(encoding='utf-8') as f:
  for line in f:
    if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
      url=line.split('=',1)[1].strip().strip('"').strip("'"); break
u=url.replace('postgresql+psycopg://','postgresql://')
with psycopg.connect(u) as conn:
  with conn.cursor() as cur:
    # salary structure related tables
    cur.execute("""
      SELECT table_schema||'.'||table_name
      FROM information_schema.tables
      WHERE table_schema IN ('hr','payroll','master')
        AND (table_name ILIKE '%salary%' OR table_name ILIKE '%payroll%' OR table_name ILIKE '%structure%' OR table_name ILIKE '%component%')
      ORDER BY 1
    """)
    print('TABLES:')
    for r in cur.fetchall(): print(' ', r[0])
