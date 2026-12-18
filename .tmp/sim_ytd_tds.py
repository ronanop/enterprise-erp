import sys
from decimal import Decimal as D
from datetime import date
from pathlib import Path
sys.path.insert(0, str(Path('apps/api/src').resolve()))
from modules.payroll.domain.payslip_projection_calculator import (
    ProjectionInput, compute_fy_summary, snapshot_from_payslip_payload)

tds = {'2026-08': 4967, '2026-09': 16729, '2026-10': 19517, '2026-11': 21894, '2026-12': 27344}


def slip(mk, status='generated'):
    pj = {'earnings': [{'label': 'Basic', 'amount': 135000}, {'label': 'HRA', 'amount': 67500}, {'label': 'Special Allowance', 'amount': 19500}],
          'deductions': [{'code': 'pf_employee', 'label': 'Employee PF', 'amount': 3000},
                         {'label': 'Income Tax (TDS)', 'amount': tds[mk]}],
          'attendance': {'period_days': 30, 'payable_days': 30}}
    return snapshot_from_payslip_payload(month_key=mk, status=status, gross=222000, net=222000 - 3000 - tds[mk],
                                         payslip_json=pj, total_deductions=3000 + tds[mk])


def run(label, posted, cur='2026-12'):
    s = compute_fy_summary(ProjectionInput(current_month=cur, joining_date=date(2026, 8, 11), posted=tuple(posted),
                                           recurring_earnings=D(222000), recurring_deductions_ex_tds=D(3000)))
    print(label, 'ytd_tds=', s['ytd']['tds'], 'balance=', s['tax']['balance_tds'], 'next_month_tds=', s['projection']['next_month_tds'],
          'ytd months=', s['ytd']['months'])


run('all generated        ', [slip(k) for k in tds])
run('prior status draft   ', [slip(k, 'draft') for k in list(tds)[:-1]] + [slip('2026-12')])
run('prior missing        ', [slip('2026-12')])
