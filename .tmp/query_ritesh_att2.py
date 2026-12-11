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
emp_id = 'fc015579-c3b5-4183-9a78-f6379ec3e4ee'  # CT5336 Ritesh Raj
with psycopg.connect(u) as conn:
    with conn.cursor() as cur:
        cur.execute("""
            SELECT id, attendance_date, attendance_status, source, status, notes,
                   check_in_at, check_out_at, total_hours, late_minutes,
                   created_at, updated_at, version, company_id, branch_id
            FROM hr.hr_attendance
            WHERE employee_id = %s::uuid
              AND attendance_date = DATE '2026-12-09'
              AND COALESCE(is_deleted, false) = false
        """, (emp_id,))
        rows = cur.fetchall()
        cols = [d[0] for d in cur.description]
        print('ATTENDANCE_COUNT_2026-12-09:', len(rows))
        for r in rows:
            print('---')
            for c,v in zip(cols,r):
                print(f'{c}: {v}')
        cur.execute("""
            SELECT attendance_date, attendance_status, source, status, LEFT(COALESCE(notes,''),100), created_at, updated_at
            FROM hr.hr_attendance
            WHERE employee_id = %s::uuid
              AND COALESCE(is_deleted, false) = false
            ORDER BY attendance_date DESC
            LIMIT 20
        """, (emp_id,))
        print('LAST_20:')
        for r in cur.fetchall():
            print(r)
        # OD row company/branch + employee company
        cur.execute("""
            SELECT o.id, o.status, o.duty_date, o.portion, o.company_id, o.branch_id, o.employee_id,
                   o.approved_by, o.decided_at, o.updated_at
            FROM hr.hr_on_duty_request o
            WHERE o.id = '63a9754a-2767-4081-a25e-f1149a96d00a'::uuid
        """)
        print('OD:', cur.fetchone())
        cur.execute("""
            SELECT id, employee_code, company_id, branch_id, tenant_id, status
            FROM master.master_employee WHERE id = %s::uuid
        """, (emp_id,))
        print('EMP:', cur.fetchone())
        # any attendance with on_duty note for this emp
        cur.execute("""
            SELECT attendance_date, attendance_status, source, status, notes
            FROM hr.hr_attendance
            WHERE employee_id = %s::uuid
              AND (attendance_status ILIKE '%duty%' OR notes ILIKE '%on_duty%')
              AND COALESCE(is_deleted, false) = false
            ORDER BY attendance_date DESC LIMIT 10
        """, (emp_id,))
        print('ON_DUTY_ATT:')
        for r in cur.fetchall():
            print(r)
