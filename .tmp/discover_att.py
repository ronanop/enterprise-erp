from pathlib import Path
import sys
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
        # attendance table columns
        cur.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_schema='hr' AND table_name LIKE '%attendance%'
            ORDER BY table_name, ordinal_position
        """)
        print('ATTENDANCE_COLS:')
        for r in cur.fetchall():
            print(' ', r[0])
        cur.execute("""
            SELECT table_schema||'.'||table_name
            FROM information_schema.tables
            WHERE table_schema='hr' AND table_name ILIKE '%attend%'
            ORDER BY 1
        """)
        print('TABLES:', [r[0] for r in cur.fetchall()])
