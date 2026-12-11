from pathlib import Path
ROOT = Path('.').resolve()
url = None
with (ROOT / '.env').open(encoding='utf-8') as f:
    for line in f:
        if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
            url = line.split('=', 1)[1].strip().strip('"').strip("'")
            break
u = url.replace('postgresql+psycopg://', 'postgresql://')
import psycopg
with psycopg.connect(u) as conn:
    with conn.cursor() as cur:
        # any webhook delivery / outbox tables?
        cur.execute("""
            SELECT table_schema||'.'||table_name
            FROM information_schema.tables
            WHERE table_name ILIKE '%webhook%' OR table_name ILIKE '%outbox%'
               OR table_name ILIKE '%celery%'
            ORDER BY 1
        """)
        print('TABLES:', [r[0] for r in cur.fetchall()])
