"""ROLLBACK-ONLY preview of Navin payroll Apr..Nov 2026 (nothing persisted)."""
import sys
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path('apps/api/src').resolve()))
from database.session import SessionLocal  # noqa: E402

EMP = UUID('48f8e86f-ae04-403f-8efc-bb9d1c9708d5')
TENANT = UUID('860b11e8-e664-44ad-8996-52b399cf7d47')
CO = UUID('4a594594-fdce-4050-9d4b-11e3e5e147ac')
BRANCH = UUID('f0b36beb-260f-49e3-9e98-20710742571c')
USER = UUID('044627e6-c2ae-4d6f-975e-5a009144e129')

from modules.foundation.domain.value_objects import TenantContext  # noqa: E402
from modules.payroll.service.payroll_period_service import PayrollPeriodService  # noqa: E402
from modules.payroll.service.payroll_run_service import PayrollRunService  # noqa: E402
from modules.payroll.service.payslip_service import PayslipService  # noqa: E402

ctx = TenantContext(tenant_id=TENANT, user_id=USER, user_type='employee', company_id=CO, branch_id=None, scoped_company_ids=(CO,))
db = SessionLocal()
try:
    for month in range(8, 12):
        period = PayrollPeriodService(db).generate(ctx, company_id=CO, payroll_year=2026, payroll_month=month, count=1)[0]
        run = PayrollRunService(db).create(ctx, branch_id=BRANCH, company_id=CO, payroll_period_id=period.id,
                                           run_date=period.end_date, run_type='regular', currency_code='INR',
                                           target_employee_id=EMP)
        run = PayrollRunService(db).calculate(ctx, run.id)
        slips = PayslipService(db).generate_for_run(ctx, run.id, issue=False)
        db.flush()
        for s in slips:
            pj = s.payslip_json or {}
            att = pj.get('attendance') or {}
            print(f'{period.period_code} {period.start_date}->{period.end_date} gross={s.gross_salary} '
                  f'ded={s.total_deductions} net={s.net_salary}')
            print('    att:', {k: att.get(k) for k in ('total_working_days', 'present_days', 'lop_days', 'net_payable_days', 'paid_days', 'payable_days') if k in att} or list(att)[:12])
            ded = pj.get('deductions') or pj.get('deduction_lines') or []
            print('    ded lines:', [(d.get('label') or d.get('name'), d.get('amount')) for d in ded][:8] if isinstance(ded, list) else ded)
finally:
    db.rollback()
    db.close()
    print('ROLLED BACK — nothing persisted')
