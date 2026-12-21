"""Navin VPL5381 Aug–Dec FY math from live DB slips + projection calculator."""
from __future__ import annotations

import sys
from datetime import date
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path("apps/api/src").resolve()))
from database.session import SessionLocal
from sqlalchemy import text
from modules.payroll.domain.payslip_projection_calculator import (
    ProjectionInput,
    compute_fy_summary,
    recurring_from_payslip_json,
    snapshot_from_payslip_payload,
)
from modules.payroll.domain.salary_structure_calculator import tds_for_the_year

EMP = "48f8e86f-ae04-403f-8efc-bb9d1c9708d5"
db = SessionLocal()

rows = list(
    db.execute(
        text(
            """
select document_number, gross_salary, total_deductions, net_salary, payslip_json, status
from payroll.pay_payslip
where employee_id=:e and coalesce(is_deleted,false)=false and status='issued'
order by document_number
"""
        ),
        {"e": EMP},
    )
)

print("=" * 72)
print("NAVIN (VPL5381) — MONTHLY SLIPS (DB issued)")
print("=" * 72)

snaps = []
for r in rows:
    d = dict(r._mapping)
    js = d["payslip_json"] or {}
    period = (js.get("period") or {}).get("code", "")
    month = period.replace("PAY-", "") if period.startswith("PAY-") else ""
    earn = js.get("earnings") or []
    ded = js.get("deductions") or []
    att = js.get("attendance") or {}
    snap = snapshot_from_payslip_payload(
        month_key=month,
        status=d["status"],
        gross=d["gross_salary"],
        net=d["net_salary"],
        total_deductions=d["total_deductions"],
        payslip_json=js,
    )
    snaps.append(snap)
    basic = next((x["amount"] for x in earn if "basic" in str(x.get("label","")).lower()), 0)
    hra = next((x["amount"] for x in earn if "hra" in str(x.get("label","")).lower()), 0)
    special = next((x["amount"] for x in earn if "special" in str(x.get("label","")).lower()), 0)
    pf = next((x["amount"] for x in ded if "pf" in str(x.get("label","")).lower() and "employer" not in str(x.get("label","")).lower()), 0)
    tax = next((x["amount"] for x in ded if str(x.get("label","")).lower() in ("tax", "income tax (tds)") or "tds" in str(x.get("code","")).lower()), 0)
    print(f"\n{month}  {d['document_number']}")
    print(f"  Attendance: payable={att.get('payable_days')} / period={att.get('period_days')}  LOP={att.get('lop_days')}  present={att.get('present')}  scheduled={att.get('scheduled_working')}")
    print(f"  Earnings: Basic={basic:,.0f}  HRA={hra:,.0f}  Special={special:,.0f}  GROSS={float(d['gross_salary']):,.0f}")
    print(f"  Deductions: EE PF={pf:,.0f}  Tax={tax:,.0f}  TOTAL(B)={float(d['total_deductions']):,.0f}")
    print(f"  Net (DB)={float(d['net_salary']):,.0f}   snapshot EE ded={snap.employee_deductions}  lop_info={snap.lop}  tds={snap.tds}")

# Structure / recurring from latest slip
last_js = dict(rows[-1]._mapping)["payslip_json"] or {}
rec_earn, rec_ded, basic_y, hra_y, one_time = recurring_from_payslip_json(
    last_js, dict(rows[-1]._mapping)["gross_salary"]
)
print("\n" + "=" * 72)
print("STRUCTURE / RECURRING (from Dec slip + breakdown)")
print("=" * 72)
bd = last_js.get("component_breakdown") or {}
print(f"  monthly_ctc={bd.get('monthly_ctc')}  employer={bd.get('structure_employer_contribution')}")
print(f"  recurring_earnings={rec_earn}  recurring_EE_ex_TDS={rec_ded}")
print(f"  basic_yearly={basic_y}  hra_yearly={hra_y}")

# Running YTD month by month
print("\n" + "=" * 72)
print("YEAR TO DATE (joining 11 Aug 2026 → each month)")
print("=" * 72)
cum_earn = cum_ded = cum_net = cum_tds = cum_pf = 0
for snap in snaps:
    cum_earn += int(snap.gross)
    cum_ded += int(snap.employee_deductions)
    cum_tds += int(snap.tds)
    cum_pf += int(snap.pf_employee)
    cum_net = cum_earn - cum_ded
    print(
        f"  Through {snap.month_key}: Earn={cum_earn:,}  Ded={cum_ded:,}  Net={cum_net:,}  "
        f"TDS={cum_tds:,}  PF={cum_pf:,}"
    )

# Full FY summary as of Dec
summary = compute_fy_summary(
    ProjectionInput(
        current_month="2026-12",
        fiscal_start_month=4,
        joining_date=date(2026, 8, 11),
        tax_regime="new",
        posted=tuple(snaps),
        recurring_earnings=rec_earn,
        recurring_deductions_ex_tds=rec_ded,
        basic_yearly=basic_y,
        hra_yearly=hra_y,
        one_time_earnings=one_time,
    )
)
print("\n" + "=" * 72)
print("ANNUAL PROJECTION (as of Dec 2026 slip) — Aug→Mar")
print("=" * 72)
ytd = summary["ytd"]
proj = summary["projection"]
tax = summary["tax"]
print(f"  YTD label: {summary.get('ytd_label')}")
print(f"  Projection label: {summary.get('projection_label')}")
print(f"  YTD Earn={ytd['earnings']:,}  Ded={ytd['deductions']:,}  Net={ytd['net']:,}")
print(f"  YTD TDS={ytd['tds']:,}  PF={ytd.get('pf_employee')}  LOP={ytd.get('lop')}  months={ytd['months']}")
print(f"  Projected Earn={proj['earnings']:,}  Ded={proj['deductions']:,}  Net={proj['net']:,}")
print(f"  Projected TDS year={proj['tds_year']:,}  month_tds={proj['month_tds']:,}")
print(f"  Balance months={proj['balance_months']}  Remaining TDS={proj['remaining_tds_total']:,}")
print(f"  Next months={proj.get('next_months')}")
print(f"  Tax: annual_gross={tax['annual_gross']:,}  std_ded={tax['standard_deduction']:,}  taxable={tax['taxable_income']:,}")
print(f"  Tax: estimated_annual={tax['estimated_annual_tax']:,}  ytd_tds={tax['ytd_tds']:,}  balance={tax['balance_tds']:,}")

# Also show Aug-only view for comparison
aug_snap = snaps[0]
aug_js = dict(rows[0]._mapping)["payslip_json"] or {}
aug_rec, aug_ded_ex, *_ = recurring_from_payslip_json(aug_js, dict(rows[0]._mapping)["gross_salary"])
aug_sum = compute_fy_summary(
    ProjectionInput(
        current_month="2026-08",
        fiscal_start_month=4,
        joining_date=date(2026, 8, 11),
        tax_regime="new",
        posted=(aug_snap,),
        recurring_earnings=aug_rec,
        recurring_deductions_ex_tds=aug_ded_ex,
    )
)
print("\n" + "=" * 72)
print("AUGUST-ONLY VIEW (what Aug slip FY block should show after fix)")
print("=" * 72)
print(f"  recurring used={aug_rec}")
print(f"  YTD: {aug_sum['ytd']}")
print(f"  Projection: earn={aug_sum['projection']['earnings']:,} ded={aug_sum['projection']['deductions']:,} "
      f"net={aug_sum['projection']['net']:,} tds_year={aug_sum['projection']['tds_year']:,} "
      f"bal_months={aug_sum['projection']['balance_months']} rem_tds={aug_sum['projection']['remaining_tds_total']:,}")
print(f"  Tax: {aug_sum['tax']}")

# Verify Aug identity
print("\n" + "=" * 72)
print("NOTES")
print("=" * 72)
print("  Structure employee gross full month = 222,000 (CTC 225,000 − ER 3,000)")
print("  Aug 66,600 = 222,000 × 9/30 (correct LOP proration, NOT a 66.6k full CTC)")
print("  UI Tax ₹4,780 on Aug was display-injected; DB Aug has PF only (no Tax line)")
print(f"  New-regime tax on Dec projected earn {summary['projection']['earnings']:,}: "
      f"{int(tds_for_the_year(Decimal(summary['projection']['earnings']))):,}")
