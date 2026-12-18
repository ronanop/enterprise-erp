"""Fill missing Navin (VPL5381) attendance from DOJ -> today on test DB 156.

- Insert-only for dates with no live row (never overwrites biometric/real rows).
- Mon-Fri = present (manual, 09:30-18:30 IST); Sat/Sun = week_off (like auto-week-off rows).
- Company-calendar holidays are skipped (no row).
"""
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

ROOT = Path('.').resolve()
url = None
with (ROOT / '.env').open(encoding='utf-8') as f:
    for line in f:
        if line.startswith('DATABASE_URL=') and 'FALLBACK' not in line:
            url = line.split('=', 1)[1].strip().strip('"').strip("'")
            break
u = url.replace('postgresql+psycopg://', 'postgresql://')
import psycopg

APPLY = '--apply' in sys.argv
EMP_ID = '48f8e86f-ae04-403f-8efc-bb9d1c9708d5'
TENANT_ID = '860b11e8-e664-44ad-8996-52b399cf7d47'
COMPANY_ID = '4a594594-fdce-4050-9d4b-11e3e5e147ac'  # same as Oct/Nov bulk rows
BRANCH_ID = 'f0b36beb-260f-49e3-9e98-20710742571c'
START = date(2026, 8, 11)
END = date(2026, 12, 16)
NOTE = 'Bulk present: DOJ-to-date salary test (VPL5381)'

with psycopg.connect(u, connect_timeout=15) as conn:
    conn.autocommit = False
    with conn.cursor() as cur:
        cur.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_schema='hr' AND table_name='hr_holiday_calendar'
            ORDER BY ordinal_position
        """)
        hcols = [r[0] for r in cur.fetchall()]
        print('holiday cols:', hcols)
        date_col = next((c for c in hcols if c in ('holiday_date', 'date', 'calendar_date')), None)
        holidays = set()
        if date_col:
            cur.execute(
                f"SELECT {date_col} FROM hr.hr_holiday_calendar "
                f"WHERE {date_col} BETWEEN %s AND %s AND COALESCE(is_deleted,false)=false",
                (START, END),
            )
            holidays = {r[0] for r in cur.fetchall()}
        print('holidays in range:', sorted(holidays))

        cur.execute("""
            SELECT attendance_date FROM hr.hr_attendance
            WHERE employee_id=%s AND COALESCE(is_deleted,false)=false
              AND attendance_date BETWEEN %s AND %s
        """, (EMP_ID, START, END))
        existing = {r[0] for r in cur.fetchall()}

        cur.execute("""
            SELECT id FROM foundation.sec_user
            WHERE COALESCE(is_deleted,false)=false AND status='active'
            ORDER BY last_login_at DESC NULLS LAST LIMIT 1
        """)
        actor = cur.fetchone()[0]

        now = datetime.now(timezone.utc)
        plan = []
        d = START
        while d <= END:
            if d not in existing and d not in holidays:
                plan.append((d, 'week_off' if d.weekday() >= 5 else 'present'))
            d += timedelta(days=1)

        present = [p for p in plan if p[1] == 'present']
        woff = [p for p in plan if p[1] == 'week_off']
        print(f'missing dates to add: {len(plan)} (present={len(present)}, week_off={len(woff)})')
        print('present range:', present[0][0] if present else None, '->', present[-1][0] if present else None)
        if not APPLY:
            print('DRY RUN — re-run with --apply to insert')
            sys.exit(0)

        for d, status in plan:
            if status == 'present':
                cin = datetime(d.year, d.month, d.day, 4, 0, tzinfo=timezone.utc)
                cout = datetime(d.year, d.month, d.day, 13, 0, tzinfo=timezone.utc)
                hours, notes = Decimal('9.00'), NOTE
            else:
                cin = cout = hours = None
                notes = 'auto-week-off: weekly off policy'
            cur.execute("""
                INSERT INTO hr.hr_attendance (
                    id, employee_id, attendance_date, check_in_at, check_out_at, total_hours,
                    attendance_status, source, late_minutes, status, notes,
                    created_at, created_by, updated_at, updated_by,
                    tenant_id, company_id, branch_id, is_deleted, version
                ) VALUES (
                    %s,%s,%s,%s,%s,%s,
                    %s,'manual',0,'locked',%s,
                    %s,%s,%s,%s,
                    %s,%s,%s,false,1
                )
            """, (uuid4(), EMP_ID, d, cin, cout, hours, status, notes,
                  now, actor, now, actor, TENANT_ID, COMPANY_ID, BRANCH_ID))
        conn.commit()
        print('COMMITTED', len(plan), 'rows')

        cur.execute("""
            SELECT to_char(attendance_date,'YYYY-MM') m, attendance_status, count(*)
            FROM hr.hr_attendance
            WHERE employee_id=%s AND COALESCE(is_deleted,false)=false
            GROUP BY 1,2 ORDER BY 1,2
        """, (EMP_ID,))
        print('AFTER:')
        for r in cur.fetchall():
            print(r)
