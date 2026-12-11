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
      SELECT table_schema||'.'||table_name FROM information_schema.tables
      WHERE table_name ILIKE '%user%' AND table_schema NOT IN ('pg_catalog','information_schema')
      ORDER BY 1
    """)
    print('USER_TABLES', [r[0] for r in cur.fetchall()])
