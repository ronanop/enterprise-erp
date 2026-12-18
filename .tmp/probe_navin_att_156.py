"""Read-only: Navin (VPL5381) attendance detail + holiday tables on test DB."""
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

with psycopg.connect(u, connect_timeout=15) as conn:
    with conn.cursor() as cur:
        emp_id = '48f8e86f-ae04-403f-8efc-bb9d1c9708d5'
        cur.execute("""
            SELECT attendance_date, attendance_status, source, status, company_id, branch_id,
                   shift_id, check_in_at, check_out_at, LEFT(COALESCE(notes,''),60)
            FROM hr.hr_attendance
            WHERE employee_id=%s AND COALESCE(is_deleted,false)=false
              AND (attendance_date >= DATE '2026-12-01' OR attendance_date < DATE '2026-10-01'
                   OR attendance_date IN (DATE '2026-10-01', DATE '2026-11-01'))
            ORDER BY attendance_date
        """, (emp_id,))
        for r in cur.fetchall():
            print(r)

        cur.execute("""
            SELECT table_schema, table_name FROM information_schema.tables
            WHERE table_name ILIKE '%holiday%' OR table_name ILIKE '%week%off%' OR table_name ILIKE '%roster%'
            ORDER BY 1,2
        """)
        print('TABLES:', cur.fetchall())
