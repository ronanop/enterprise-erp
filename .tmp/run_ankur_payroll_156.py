"""Ankur Kushwaha (CDPL5335): seed Apr-Oct 2026 attendance + run payroll per month on test DB 156.

Stages:  (default dry-run)  --att  --payroll  --apply
 - att: insert-only attendance for every missing date in the Apr..Oct pay cycles
        (21 Mar 2026 -> 20 Oct 2026). Mon-Fri present, Sat/Sun week_off, company holidays skipped.
 - payroll: for payroll months 4..10 (PAY-2026-04..PAY-2026-10) generate period, create a
        single-employee run (target_employee_id), calculate, generate payslips — in order.
"""
import json
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

sys.path.insert(0, str(Path('apps/api/src').resolve()))

APPLY = '--apply' in sys.argv
DO_ATT = '--att' in sys.argv
DO_PAY = '--payroll' in sys.argv

EMP = UUID('a804d5ad-c893-4a90-bbc6-71fd7e937e01')
TENANT = UUID('860b11e8-e664-44ad-8996-52b399cf7d47')
CO = UUID('b8b92e3e-6215-47ef-b9a5-4c4e482122bc')
BRANCH = UUID('41ee1a43-efc9-410e-9a7b-bc82f8c29645')
USER = UUID('044627e6-c2ae-4d6f-975e-5a009144e129')
START = date(2026, 3, 21)
END = date(2026, 10, 20)
NOTE = 'Bulk present: Apr-Oct payroll test (CDPL5335)'

from database.session import SessionLocal, engine  # noqa: E402
from sqlalchemy import text  # noqa: E402

print('DB host:', engine.url.host, engine.url.database)


def holidays(db) -> set[date]:
    out: set[date] = set()
    rows = db.execute(
        text(
            "select holidays_json from hr.hr_holiday_calendar "
            "where company_id=:c and coalesce(is_deleted,false)=false and status='published'"
        ),
        {'c': CO},
    ).fetchall()
    for (hj,) in rows:
        items = hj if isinstance(hj, list) else json.loads(hj or '[]')
        for h in items:
            ds = str(h.get('date') or '')
            try:
                d = date.fromisoformat(ds)
            except ValueError:
                continue
            if START <= d <= END and not h.get('half_day'):
                out.add(d)
    return out


def seed_attendance() -> None:
    db = SessionLocal()
    try:
        hol = holidays(db)
        print('holidays skipped:', sorted(hol))
        existing = {
            r[0]
            for r in db.execute(
                text(
                    "select attendance_date from hr.hr_attendance where employee_id=:e "
                    "and coalesce(is_deleted,false)=false and attendance_date between :a and :b"
                ),
                {'e': EMP, 'a': START, 'b': END},
            )
        }
        plan = []
        d = START
        while d <= END:
            if d not in existing and d not in hol:
                plan.append((d, 'week_off' if d.weekday() >= 5 else 'present'))
            d += timedelta(days=1)
        print(f'attendance to add: {len(plan)} (present={sum(1 for p in plan if p[1]=="present")}, '
              f'week_off={sum(1 for p in plan if p[1]=="week_off")}) existing={len(existing)}')
        if not APPLY:
            print('DRY RUN (att) — add --apply')
            return
        now = datetime.now(timezone.utc)
        for d, status in plan:
            if status == 'present':
                cin = datetime(d.year, d.month, d.day, 4, 0, tzinfo=timezone.utc)
                cout = datetime(d.year, d.month, d.day, 13, 0, tzinfo=timezone.utc)
                hours, notes = Decimal('9.00'), NOTE
            else:
                cin = cout = hours = None
                notes = 'auto-week-off: weekly off policy'
            db.execute(
                text(
                    """
                    insert into hr.hr_attendance (
                        id, employee_id, attendance_date, check_in_at, check_out_at, total_hours,
                        attendance_status, source, late_minutes, status, notes,
                        created_at, created_by, updated_at, updated_by,
                        tenant_id, company_id, branch_id, is_deleted, version
                    ) values (
                        :id, :e, :d, :cin, :cout, :h, :s, 'manual', 0, 'locked', :n,
                        :now, :u, :now, :u, :t, :c, :b, false, 1
                    )
                    """
                ),
                {'id': uuid4(), 'e': EMP, 'd': d, 'cin': cin, 'cout': cout, 'h': hours, 's': status,
                 'n': notes, 'now': now, 'u': USER, 't': TENANT, 'c': CO, 'b': BRANCH},
            )
        db.commit()
        print('attendance COMMITTED', len(plan))
        for r in db.execute(
            text(
                "select to_char(attendance_date,'YYYY-MM') m, attendance_status, count(*) "
                "from hr.hr_attendance where employee_id=:e and coalesce(is_deleted,false)=false "
                "group by 1,2 order by 1,2"
            ),
            {'e': EMP},
        ):
            print('  ', tuple(r))
    finally:
        db.close()


def run_payroll() -> None:
    from modules.foundation.domain.value_objects import TenantContext
    from modules.payroll.service.payroll_period_service import PayrollPeriodService
    from modules.payroll.service.payroll_run_service import PayrollRunService
    from modules.payroll.service.payslip_service import PayslipService

    ctx = TenantContext(
        tenant_id=TENANT, user_id=USER, user_type='employee',
        company_id=CO, branch_id=None, scoped_company_ids=(CO,),
    )
    for month in range(4, 11):
        db = SessionLocal()
        try:
            period = PayrollPeriodService(db).generate(
                ctx, company_id=CO, payroll_year=2026, payroll_month=month, count=1
            )[0]
            print(f'--- {period.period_code} {period.start_date} -> {period.end_date}')
            if not APPLY:
                db.rollback()
                continue
            run = PayrollRunService(db).create(
                ctx,
                branch_id=BRANCH,
                company_id=CO,
                payroll_period_id=period.id,
                run_date=period.end_date,
                run_type='regular',
                currency_code='INR',
                target_employee_id=EMP,
            )
            run = PayrollRunService(db).calculate(ctx, run.id)
            slips = PayslipService(db).generate_for_run(ctx, run.id, issue=False)
            db.commit()
            for s in slips:
                print(f'  run {run.document_number} -> slip {s.document_number} '
                      f'gross={s.gross_salary} ded={s.total_deductions} net={s.net_salary}')
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            print('  FAILED:', type(exc).__name__, exc)
            raise
        finally:
            db.close()


if DO_ATT:
    seed_attendance()
if DO_PAY:
    run_payroll()
if not (DO_ATT or DO_PAY):
    print('use --att and/or --payroll (+ --apply)')
