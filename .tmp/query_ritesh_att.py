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
        cur.execute("""
            SELECT e.id, e.employee_code,
                   TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')) AS emp_name
            FROM master.master_employee e
            WHERE LOWER(TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,''))) LIKE '%ritesh%'
               OR e.employee_code = 'CT5336'
            LIMIT 5
        """)
        emps = cur.fetchall()
        print('EMPS:', emps)
        emp_id = emps[0][0]
        cur.execute("""
            SELECT id, attendance_date, attendance_status, source, status, notes,
                   check_in_at, check_out_at, total_hours, late_minutes,
                   created_at, updated_at, version
            FROM hr.hr_attendance
            WHERE employee_id = %s
              AND attendance_date = DATE '2026-12-09'
              AND COALESCE(is_deleted, false) = false
        """, (emp_id,))
        rows = cur.fetchall()
        cols = [d[0] for d in cur.description]
        print('ATTENDANCE_COUNT:', len(rows))
        for r in rows:
            print('---')
            for c,v in zip(cols,r):
                print(f'{c}: {v}')
        # nearby days for context
        cur.execute("""
            SELECT attendance_date, attendance_status, source, status, LEFT(COALESCE(notes,''),80) AS notes
            FROM hr.hr_attendance
            WHERE employee_id = %s
              AND attendance_date BETWEEN DATE '2026-12-07' AND DATE '2026-12-11'
              AND COALESCE(is_deleted, false) = false
            ORDER BY attendance_date
        """, (emp_id,))
        print('NEARBY:')
        for r in cur.fetchall():
            print(r)
