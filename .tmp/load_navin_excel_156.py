"""Load Navin Nair (VPL5381) salary + attendance from the user's Excel into test DB 156.

Source: C:\\Users\\anil2\\Downloads\\Salary & Attendance for IConnect.xlsx
  Salary row  : DOJ 2025-11-17, monthly CTC (incl. Er PF) 2,25,000
                Basic 60% = 1,35,000, HRA 50% of basic = 67,500, Er PF 3,000, Special = 19,500
  Attendance  : 21-Mar-2026 .. 30-Nov-2026 (255 days)

Changes (single transaction, --apply to commit; backup written to .tmp/navin_backup_156.json):
  1. Employee DOJ (master + employment) -> 2025-11-17
  2. Salary structure SS-VPL5381 -> Excel amounts; keep ONE active assignment (soft-delete duplicates)
  3. Soft-delete Navin's existing attendance rows in 21-Mar..30-Nov, insert Excel rows
  4. Approved CL/SL leave requests for Excel CL / SL days (paid leave types)
"""
import json
import sys
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import openpyxl

sys.path.insert(0, str(Path('apps/api/src').resolve()))
APPLY = '--apply' in sys.argv

XLSX = r'C:\Users\anil2\Downloads\Salary & Attendance for IConnect 1.xlsx'
EMP = UUID('48f8e86f-ae04-403f-8efc-bb9d1c9708d5')
TENANT = UUID('860b11e8-e664-44ad-8996-52b399cf7d47')
CO = UUID('4a594594-fdce-4050-9d4b-11e3e5e147ac')
BRANCH = UUID('f0b36beb-260f-49e3-9e98-20710742571c')
USER = UUID('044627e6-c2ae-4d6f-975e-5a009144e129')
STRUCT = UUID('823149d4-ccbc-474a-b701-332b23b87a6c')
KEEP_SALARY = UUID('6efd672f-084f-4b07-a9be-9f9b01a8cd0b')
CL_TYPE = UUID('bb8eafb9-fd99-44f5-89d5-a62d8e4f1404')
SL_TYPE = UUID('7bc16712-252d-4271-babc-ff9656e1eb64')
DOJ = date(2025, 11, 17)
IST = timedelta(hours=5, minutes=30)

from database.session import SessionLocal, engine  # noqa: E402
from sqlalchemy import text  # noqa: E402

print('DB host:', engine.url.host, engine.url.database)

# ---------- read Excel ----------
wb = openpyxl.load_workbook(XLSX, data_only=True)
sal_ws = wb['Salary']
S = {c.column_letter: c.value for c in sal_ws[3]}
monthly_ctc = Decimal(str(S['M']))  # formula cached? recompute below if None
base_ctc = Decimal(str(S['J']))
er_pf = min(Decimal('3000'), base_ctc * Decimal('0') + Decimal('3000'))
M = base_ctc  # Er PF already in CTC ('Yes')
basic = (M * Decimal('0.60')).quantize(Decimal('1'))
hra = (basic * Decimal('0.50')).quantize(Decimal('1'))
er_pf = min(Decimal('3000'), ((M - hra) * 12 / 112).quantize(Decimal('1')))
special = M - basic - hra - er_pf
gross = basic + hra + special
print(f'Salary: CTC={M} basic={basic} hra={hra} special={special} erPF={er_pf} gross(excl erPF)={gross}')
assert gross + er_pf == M

att_ws = wb['Attendance']
rows = [r for r in att_ws.iter_rows(min_row=2, values_only=True) if r[0]]
rows.sort(key=lambda r: r[0])
START, END = rows[0][0].date(), rows[-1][0].date()
print('Attendance rows:', len(rows), START, '->', END)


def t_to_hours(t):
    if not isinstance(t, time):
        return Decimal('0')
    return (Decimal(t.hour) + Decimal(t.minute) / 60).quantize(Decimal('0.01'))


def t_to_min(t):
    return t.hour * 60 + t.minute if isinstance(t, time) else 0


plan = []  # (date, attendance_status|None, in, out, hours, late_min, note, leave_code|None)
for r in rows:
    d = r[0].date()
    code = str(r[14]).strip()
    first, last = r[4], r[5]
    hours = t_to_hours(r[7])
    late = t_to_min(r[12])

    def stamp(t):
        if not isinstance(t, time) or (t.hour == 0 and t.minute == 0):
            return None
        return datetime(d.year, d.month, d.day, t.hour, t.minute, tzinfo=timezone.utc) - IST

    cin, cout = stamp(first), stamp(last)
    if code == 'WO':
        plan.append((d, 'week_off', None, None, None, 0, 'Excel: WO', None))
    elif code == 'H':
        plan.append((d, 'holiday', None, None, None, 0, 'Excel: Holiday', None))
    elif code in ('P', 'T'):
        st = 'late' if late > 0 else 'present'
        plan.append((d, st, cin, cout, hours, late, f'Excel: {code}', None))
    elif code == 'P/OD':
        plan.append((d, 'on_duty', cin, cout, hours, 0, 'Excel: P/OD (on duty)', None))
    elif code == 'HD':
        plan.append((d, 'half_day', cin, cout, hours, late, 'Excel: HD (half day)', None))
    elif code == 'HD/HD-SL':
        # half day worked + half day sick leave -> full day paid
        plan.append((d, 'present', cin, cout, hours, 0, 'Excel: HD/HD-SL (half day + half SL = paid)', None))
    elif code == 'A':
        plan.append((d, 'absent', None, None, None, 0, 'Excel: A', None))
    elif code in ('CL', 'SL'):
        plan.append((d, None, None, None, None, 0, f'Excel: {code}', code))
    else:
        raise SystemExit(f'unmapped status {code} on {d}')

import collections  # noqa: E402

print('plan by status:', dict(collections.Counter(p[1] or p[7] for p in plan)))

db = SessionLocal()


def q(sql, **p):
    return [tuple(r) for r in db.execute(text(sql), p)]


try:
    existing = q(
        "select id, attendance_date, attendance_status, source, notes from hr.hr_attendance "
        "where employee_id=:e and coalesce(is_deleted,false)=false and attendance_date between :a and :b",
        e=EMP, a=START, b=END,
    )
    sal_rows = q(
        "select id, salary_structure_id, effective_from, ctc_amount, gross_amount, status from payroll.pay_employee_salary "
        "where employee_id=:e and is_deleted=false", e=EMP,
    )
    print(f'existing attendance rows to replace: {len(existing)}; salary assignments: {len(sal_rows)}')
    Path('.tmp/navin_backup_156.json').write_text(
        json.dumps({'attendance': existing, 'salaries': sal_rows}, default=str, indent=1), encoding='utf-8'
    )
    if not APPLY:
        print('DRY RUN — add --apply')
        raise SystemExit(0)

    now = datetime.now(timezone.utc)
    # 1. DOJ
    db.execute(text("update master.master_employee set date_of_joining=:d, updated_at=:n where id=:e"), {'d': DOJ, 'n': now, 'e': EMP})
    db.execute(text("update hr.hr_employment set date_of_joining=:d, updated_at=:n where employee_id=:e and coalesce(is_deleted,false)=false"), {'d': DOJ, 'n': now, 'e': EMP})

    # 2. structure + single assignment
    db.execute(
        text(
            "update payroll.pay_salary_structure set gross_ctc=:m, ctc_amount=:m, basic_amount=:b, hra_amount=:h, "
            "special_allowance=:s, telephone_allowance=0, employer_contribution=:p, effective_from=:d, "
            "updated_at=:n, updated_by=:u, version=version+1 where id=:i"
        ),
        {'m': M, 'b': basic, 'h': hra, 's': special, 'p': er_pf, 'd': DOJ, 'n': now, 'u': USER, 'i': STRUCT},
    )
    db.execute(
        text(
            "update payroll.pay_employee_salary set salary_structure_id=:st, ctc_amount=:c, gross_amount=:g, "
            "effective_from=:d, status='active', updated_at=:n, updated_by=:u, version=version+1 where id=:i"
        ),
        {'st': STRUCT, 'c': M * 12, 'g': gross, 'd': DOJ, 'n': now, 'u': USER, 'i': KEEP_SALARY},
    )
    db.execute(
        text(
            "update payroll.pay_employee_salary set is_deleted=true, deleted_at=:n, deleted_by=:u "
            "where employee_id=:e and is_deleted=false and id<>:k"
        ),
        {'n': now, 'u': USER, 'e': EMP, 'k': KEEP_SALARY},
    )

    # 3. attendance replace
    # unique (company, employee, date) ignores soft-delete -> upsert in place
    have = {r[0]: r[1] for r in q(
        "select attendance_date, id from hr.hr_attendance where employee_id=:e and company_id=:c "
        "and attendance_date between :a and :b", e=EMP, c=CO, a=START, b=END)}
    planned_dates = {p[0] for p in plan if p[1]}
    for d, rid in have.items():
        if d not in planned_dates:  # CL/SL days -> no punch row
            db.execute(text("update hr.hr_attendance set is_deleted=true, deleted_at=:n, deleted_by=:u where id=:i"),
                       {'n': now, 'u': USER, 'i': rid})
    for d, st, cin, cout, hours, late, note, leave in plan:
        if st is None:
            continue
        if d in have:
            db.execute(
                text(
                    "update hr.hr_attendance set check_in_at=:cin, check_out_at=:cout, total_hours=:h, "
                    "attendance_status=:s, source='biometric', late_minutes=:late, status='locked', notes=:n, "
                    "is_deleted=false, deleted_at=null, deleted_by=null, updated_at=:now, updated_by=:u, "
                    "version=version+1 where id=:i"
                ),
                {'cin': cin, 'cout': cout, 'h': hours, 's': st, 'late': late, 'n': 'Excel import: ' + note,
                 'now': now, 'u': USER, 'i': have[d]},
            )
            continue
        db.execute(
            text(
                """
                insert into hr.hr_attendance (
                    id, employee_id, attendance_date, check_in_at, check_out_at, total_hours,
                    attendance_status, source, late_minutes, status, notes,
                    created_at, created_by, updated_at, updated_by,
                    tenant_id, company_id, branch_id, is_deleted, version
                ) values (
                    :id, :e, :d, :cin, :cout, :h, :s, 'biometric', :late, 'locked', :n,
                    :now, :u, :now, :u, :t, :c, :b, false, 1
                )
                """
            ),
            {'id': uuid4(), 'e': EMP, 'd': d, 'cin': cin, 'cout': cout, 'h': hours, 's': st, 'late': late,
             'n': 'Excel import: ' + note, 'now': now, 'u': USER, 't': TENANT, 'c': CO, 'b': BRANCH},
        )

    # 4. approved paid leave requests (CL/SL), consecutive same-type days merged
    leave_days = [(p[0], p[7]) for p in plan if p[7]]
    groups = []
    for d, code in leave_days:
        if groups and groups[-1][2] == code and (d - groups[-1][1]).days == 1:
            groups[-1][1] = d
        else:
            groups.append([d, d, code])
    db.execute(
        text("update hr.hr_leave_request set is_deleted=true, deleted_at=:n, deleted_by=:u "
             "where employee_id=:e and coalesce(is_deleted,false)=false and reason like 'Excel import%%'"),
        {'n': now, 'u': USER, 'e': EMP},
    )
    stamp = now.strftime('%y%m%d%H%M')
    for i, (s, e_, code) in enumerate(groups, 1):
        days = (e_ - s).days + 1
        db.execute(
            text(
                """
                insert into hr.hr_leave_request (
                    id, document_number, employee_id, leave_type_id, start_date, end_date, days_count,
                    reason, status, decided_at,
                    created_at, created_by, updated_at, updated_by,
                    tenant_id, company_id, branch_id, is_deleted, version
                ) values (
                    :id, :doc, :e, :lt, :s, :en, :days, :r, 'approved', :now,
                    :now, :u, :now, :u, :t, :c, :b, false, 1
                )
                """
            ),
            {'id': uuid4(), 'doc': f'LV-XLS-VPL5381-{stamp}-{i:03d}', 'e': EMP,
             'lt': CL_TYPE if code == 'CL' else SL_TYPE, 's': s, 'en': e_, 'days': Decimal(days),
             'r': f'Excel import: {code}', 'now': now, 'u': USER, 't': TENANT, 'c': CO, 'b': BRANCH},
        )
    db.commit()
    print('COMMITTED; leave requests:', len(groups))

    for r in q(
        "select to_char(attendance_date,'YYYY-MM'), attendance_status, count(*) from hr.hr_attendance "
        "where employee_id=:e and coalesce(is_deleted,false)=false group by 1,2 order by 1,2", e=EMP,
    ):
        print('  ', r)
    print('salary', q("select id, salary_structure_id, effective_from, ctc_amount, gross_amount, status from payroll.pay_employee_salary where employee_id=:e and is_deleted=false", e=EMP))
    print('structure', q("select structure_name, gross_ctc, basic_amount, hra_amount, special_allowance, employer_contribution from payroll.pay_salary_structure where id=:i", i=STRUCT))
finally:
    db.close()
