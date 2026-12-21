"""Full salary-slip field breakdown for Navin Aug–Dec (read-only). No code changes."""
from __future__ import annotations

import json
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
    remaining_month_keys,
    snapshot_from_payslip_payload,
)

EMP = "48f8e86f-ae04-403f-8efc-bb9d1c9708d5"
JOIN = date(2026, 8, 11)
FISCAL = 4


def distribute_exact_rupees(total: int, n: int) -> list[int]:
    amount = max(0, int(round(total)))
    count = max(0, int(n))
    if count <= 0:
        return []
    base = amount // count
    extra = amount - base * count
    return [base + (1 if i < extra else 0) for i in range(count)]


def inr(n) -> str:
    v = int(round(float(n or 0)))
    s = f"{abs(v):,}"
    # Indian grouping approx via en-IN style from Python
    return f"₹{v:,}"


def month_name(ym: str) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    names = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    return f"{names[m - 1]} {y}"


def amount_in_words(n: int) -> str:
    # minimal — slip uses Indian words; keep numeric + note
    return f"(numeric {n:,})"


db = SessionLocal()
rows = list(
    db.execute(
        text(
            """
select document_number, gross_salary, total_deductions, net_salary, payslip_json, status, issued_at
from payroll.pay_payslip
where employee_id=:e and coalesce(is_deleted,false)=false and status='issued'
order by document_number
"""
        ),
        {"e": EMP},
    )
)

# Build snapshots in order
entries = []
for r in rows:
    d = dict(r._mapping)
    js = d["payslip_json"] or {}
    period = (js.get("period") or {}).get("code", "")
    month = period.replace("PAY-", "") if str(period).startswith("PAY-") else ""
    snap = snapshot_from_payslip_payload(
        month_key=month,
        status=d["status"],
        gross=d["gross_salary"],
        net=d["net_salary"],
        total_deductions=d["total_deductions"],
        payslip_json=js,
    )
    entries.append((month, d, js, snap))

# Employee meta from first slip
first_js = entries[0][2]
emp = first_js.get("employee") or {}

print("=" * 78)
print("NAVIN NARAYANAN NAIR (VPL5381) — FULL SALARY SLIP FIELD BREAKDOWN")
print("Source: live DB issued slips PAYS-000013 … 000017  |  NO code changes")
print("DOJ: 11 Aug 2026  |  Regime: New  |  FY: Apr 2026 – Mar 2027")
print("Structure full month: Basic 1,35,000 + HRA 67,500 + Special 19,500 = Gross 2,22,000")
print("Monthly CTC: 2,25,000 (employee 2,22,000 + employer 3,000)")
print("=" * 78)

for idx, (month, d, js, snap) in enumerate(entries):
    att = js.get("attendance") or {}
    earn = js.get("earnings") or []
    ded = js.get("deductions") or []
    summary = js.get("summary") or {}
    bd = js.get("component_breakdown") or {}
    period = js.get("period") or {}

    basic = next((float(x["amount"]) for x in earn if str(x.get("label", "")).lower() == "basic"), 0.0)
    hra = next((float(x["amount"]) for x in earn if "hra" in str(x.get("label", "")).lower()), 0.0)
    special = next(
        (float(x["amount"]) for x in earn if "special" in str(x.get("label", "")).lower()), 0.0
    )
    gross = float(d["gross_salary"])
    pf = next(
        (
            float(x["amount"])
            for x in ded
            if "pf" in str(x.get("label", "")).lower() and "employer" not in str(x.get("label", "")).lower()
        ),
        0.0,
    )
    tax = float(snap.tds)
    total_b = float(d["total_deductions"])
    net_db = float(d["net_salary"])
    # Slip view Net = Gross − Deduction(B) including Tax when present
    net_slip = max(0.0, gross - total_b)

    payable = float(att.get("payable_days") or att.get("paid_days") or 30)
    period_days = float(att.get("period_days") or 30)
    lop_days = float(att.get("lop_days") or 0)
    present = float(att.get("present") or 0)
    scheduled = float(att.get("scheduled_working") or att.get("total_working_days") or 0)
    half = float(att.get("half_day") or 0)
    unpaid = float(att.get("unpaid_leave") or 0)
    absent = float(att.get("absent") or 0)
    late = float(att.get("late_count") or 0)
    week_off = float(att.get("week_off") or 0)
    holiday = float(att.get("holiday") or 0)
    sandwich = float(att.get("sandwich_lop") or 0)

    er_pf = float(bd.get("pf_employer") or summary.get("employer_contribution") or 0)
    er_eps = float(bd.get("pf_employer_eps") or 0)
    er_epf = float(bd.get("pf_employer_epf") or 0)
    if er_eps <= 0 and er_epf <= 0 and er_pf > 0:
        # approximate EPS/EPF split when not stored (8.33/3.67 of 12)
        er_eps = round(er_pf * 8.33 / 12, 2) if False else float(bd.get("pf_employer_eps") or 0)
        er_epf = float(bd.get("pf_employer_epf") or 0)

    # Employer PF from statutory calc for display parity (cycle dates)
    # Use stored bd breakdown when present
    er_total = float(summary.get("employer_contribution") or bd.get("structure_employer_contribution") or er_pf)
    ctc_monthly = gross + er_total

    # FY summary as of THIS month (posted slips up to this month only)
    posted = tuple(s for (_, _, _, s) in entries[: idx + 1])
    rec_earn, rec_ded, basic_y, hra_y, one_time = recurring_from_payslip_json(js, d["gross_salary"])
    fy = compute_fy_summary(
        ProjectionInput(
            current_month=month,
            fiscal_start_month=FISCAL,
            joining_date=JOIN,
            tax_regime="new",
            posted=posted,
            recurring_earnings=rec_earn,
            recurring_deductions_ex_tds=rec_ded,
            basic_yearly=basic_y,
            hra_yearly=hra_y,
            one_time_earnings=one_time,
        )
    )
    ytd = fy["ytd"]
    proj = fy["projection"]
    tax_s = fy["tax"]
    bal_months = int(proj["balance_months"])
    next_months = list(proj.get("next_months") or remaining_month_keys(month, FISCAL))
    # Cap display to 3 like UI
    next_show = next_months[:3]
    rem_tds = int(proj["remaining_tds_total"] or tax_s["balance_tds"] or 0)
    schedule_full = distribute_exact_rupees(rem_tds, bal_months) if bal_months else []
    schedule_show = list(schedule_full[: len(next_show)])
    next_total = sum(schedule_show)

    # How earnings derived
    full_basic, full_hra, full_special = 135000.0, 67500.0, 19500.0
    factor = payable / period_days if period_days else 1.0

    print("\n")
    print("#" * 78)
    print(f"##  SALARY SLIP — {month_name(month).upper()}  |  {d['document_number']}")
    print("#" * 78)

    print("\n### A. HEADER / EMPLOYEE META")
    print(f"  Payslip No.          : {d['document_number']}")
    print(f"  Employee Name        : Navin Narayanan Nair")
    print(f"  Employee Code        : VPL5381")
    print(f"  Date Of Joining      : 11 Aug 2026")
    print(f"  Period code          : {period.get('code')}  ({period.get('start')} → {period.get('end')})")
    print(f"  For the month of     : {month_name(month)}")

    print("\n### B. ATTENDANCE (upper box)")
    print(f"  Total Working Days   : {scheduled:g}   ← scheduled_working / total_working_days")
    print(f"  Present              : {present:g}   ← present (incl. half×0.5 where stored)")
    print(f"  Half Day             : {half:g}")
    print(f"  LOP Days             : {lop_days:g}   ← lop_days (sandwich_lop={sandwich:g})")
    print(f"  Absent               : {absent:g}")
    print(f"  Unpaid Leave         : {unpaid:g}")
    print(f"  Paid Leave           : {float(att.get('paid_leave') or 0):g}")
    print(f"  Week Off             : {week_off:g}")
    print(f"  Holiday              : {holiday:g}")
    print(f"  Late Count           : {late:g}")
    print(f"  Period Days (basis)  : {period_days:g}   ← fixed salary basis 30")
    print(f"  Net Payable Days     : {payable:g}   ← paid_days / payable_days")
    print(f"  Proration factor     : {payable:g}/{period_days:g} = {factor:.6f}")

    print("\n### C. EARNINGS (A) — how each line is calculated")
    print(f"  Full-month Basic     : {full_basic:,.0f}")
    print(f"  Full-month HRA       : {full_hra:,.0f}")
    print(f"  Full-month Special   : {full_special:,.0f}")
    print(f"  Full-month Gross     : {full_basic+full_hra+full_special:,.0f}")
    print(f"  Posted Basic         : {basic:,.0f}   = {full_basic:,.0f} × {factor:.6f} → {full_basic * factor:,.2f}")
    print(f"  Posted HRA           : {hra:,.0f}   = {full_hra:,.0f} × {factor:.6f} → {full_hra * factor:,.2f}")
    print(f"  Posted Special       : {special:,.0f}   = {full_special:,.0f} × {factor:.6f} → {full_special * factor:,.2f}")
    print(f"  Total Earnings (A)   : {gross:,.0f}   = Basic+HRA+Special")
    print(f"  Check                : {basic+hra+special:,.0f}  {'OK' if abs(basic+hra+special-gross)<1 else 'MISMATCH'}")

    print("\n### D. DEDUCTIONS (B)")
    print(f"  Employee PF          : {pf:,.0f}")
    print(f"  Tax / TDS            : {tax:,.0f}   ← from payslip_json (0 if not posted)")
    print(f"  Other / Allowance    : (none) — not summed")
    print(f"  Total Deductions (B) : {total_b:,.0f}   = PF + Tax (+ other EE)")
    print(f"  Check                : {pf+tax:,.0f}  {'OK' if abs(pf+tax-total_b)<1 else 'MISMATCH'}")

    print("\n### E. NET / CTC / EMPLOYER")
    print(f"  Net Payable Salary   : {net_slip:,.0f}   = Gross(A) − Deduction(B) = {gross:,.0f} − {total_b:,.0f}")
    print(f"  Net (DB column)      : {net_db:,.0f}")
    print(f"  Amount In Words      : Indian Rupee … {net_slip:,.0f}")
    print(f"  Employer PF (stored) : {er_pf:,.0f}   bd.pf_employer")
    if bd.get("pf_employer_eps") or bd.get("pf_employer_epf"):
        print(f"  EPS Employer         : {float(bd.get('pf_employer_eps') or 0):,.0f}")
        print(f"  EPF Employer         : {float(bd.get('pf_employer_epf') or 0):,.0f}")
    print(f"  Employer Contribution: {er_total:,.0f}")
    print(f"  Cost To Company (Mo) : {ctc_monthly:,.0f}   = Gross {gross:,.0f} + Employer {er_total:,.0f}")

    print("\n### F. YEAR TO DATE  (" + str(fy.get("ytd_label")) + ")")
    print(f"  How built: sum of issued slips from joining month → {month}")
    print(f"             + gap-fill months (none here; all months have slips from Aug)")
    print(f"  Total Earnings       : {ytd['earnings']:,}")
    print(f"  Total Deductions     : {ytd['deductions']:,}   ← EE cash only (PF+Tax); LOP not folded")
    print(f"  Net Salary Paid      : {ytd['net']:,}   = Earnings − Deductions")
    print(f"  Tax Deduction (TDS)  : {ytd['tds']:,}   ← posted + reconstructed missing Tax")
    print(f"  PF (Employee)        : {ytd.get('pf_employee')}")
    print(f"  Professional Tax     : {ytd.get('professional_tax') or '—'}")
    print(f"  LOP (info only)      : {ytd.get('lop')}   ← not in Deduction total")
    print(f"  YTD months           : {ytd['months']}")
    print(f"  Identity check       : Earn − Ded = {ytd['earnings'] - ytd['deductions']:,}  "
          f"{'OK' if ytd['earnings'] - ytd['deductions'] == ytd['net'] else 'MISMATCH'}")
    # Posted cash lines only (for reference) — FY YTD above is canonical.
    print("  Posted slip lines (reference; Tax 0 months are reconstructed into FY YTD):")
    run_e = run_p = 0
    for m2, _, _, s2 in entries[: idx + 1]:
        run_e += int(s2.gross)
        run_p += int(s2.pf_employee)
        print(
            f"    {m2}: Earn {int(s2.gross):,}  posted Ded {int(s2.employee_deductions):,}  "
            f"posted TDS {int(s2.tds):,}  PF {int(s2.pf_employee):,}"
        )

    print("\n### G. ANNUAL PROJECTION  (" + str(fy.get("projection_label")) + ")")
    print(f"  Recurring monthly gross used : {rec_earn}")
    print(f"  Recurring EE ded ex-TDS      : {rec_ded}")
    print(f"  Balance Months               : {bal_months}   ← months after {month} until Mar")
    print(f"  Projected Earnings           : {proj['earnings']:,}")
    print(f"    = YTD Earn {ytd['earnings']:,} + recurring {rec_earn} × {bal_months}")
    print(f"    = {ytd['earnings']:,} + {int(rec_earn)*bal_months:,} = {proj['earnings']:,}")
    print(f"  Projected Deductions         : {proj['deductions']:,}")
    print(f"    = YTD Ded + recurring EE×balance months + Balance TDS")
    print(f"  Projected Net Salary         : {proj['net']:,}   = Earn − Ded")
    print(f"  Projected TDS (year)         : {proj['tds_year']:,}")
    print(f"  Estimated Remaining TDS      : {rem_tds:,}   = Annual Tax − YTD TDS")
    print(f"  Estimated Remaining Net      : {proj.get('remaining_net_total')}")

    print("\n### H. TAX SUMMARY (New regime)")
    print(f"  Annual Gross Salary          : {tax_s['annual_gross']:,}   (= Projected Earnings)")
    print(f"  Standard Deduction           : {tax_s['standard_deduction']:,}")
    print(f"  HRA Exemption                : {tax_s['hra_exemption']:,}")
    print(f"  Section 80C                  : {tax_s['section_80c']:,}")
    print(f"  Section 80D                  : {tax_s['section_80d']:,}")
    print(f"  Taxable Income               : {tax_s['taxable_income']:,}")
    print(f"    = Annual Gross − Std Ded (− HRA/80C/80D if old)")
    print(f"    = {tax_s['annual_gross']:,} − {tax_s['standard_deduction']:,} = {tax_s['taxable_income']:,}")
    print(f"  Estimated Annual Tax         : {tax_s['estimated_annual_tax']:,}")
    print(f"  TDS Deducted (YTD)           : {tax_s['ytd_tds']:,}")
    print(f"  Balance TDS                  : {tax_s['balance_tds']:,}")
    print(f"    = max(0, Annual Tax − YTD TDS) = max(0, {tax_s['estimated_annual_tax']:,} − {tax_s['ytd_tds']:,})")
    print(f"  This month TDS (posted/est)  : {proj['month_tds']:,}")

    print("\n### I. NEXT MONTHS TDS (UI shows max 3)")
    if not next_show:
        print("  — (no remaining months)")
    else:
        for i, ym in enumerate(next_show):
            amt = schedule_show[i] if i < len(schedule_show) else 0
            print(f"  {month_name(ym):20s} : {amt:,}")
        print(f"  {'Total':20s} : {next_total:,}   (sum of shown months; full rem TDS={rem_tds:,})")
        if bal_months > 3:
            print(f"  (Full FY remaining months = {bal_months}: {', '.join(month_name(x) for x in next_months)})")

print("\n")
print("=" * 78)
print("END OF REPORT — all figures from DB + payslip_projection_calculator (read-only)")
print("=" * 78)
