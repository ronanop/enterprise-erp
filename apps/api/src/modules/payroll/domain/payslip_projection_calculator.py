"""FY YTD, annual projection, and tax summary for salary slips.

Source of truth for payslip FY math. Frontend mirrors these formulas and must
prefer API `fy_summary` when present.

Rules:
- YTD starts as sum of finalized/processed payslip values (generated/issued).
  Eligible months from joining → current with no slip at all are gap-filled into
  YTD Total Earnings, Total Deductions (recurring EE ex-TDS, typically PF), and
  Net at full recurring rates (no LOP on gap months). YTD PF is also gap-filled
  at the last posted monthly PF rate. YTD PT / LOP stay posted-only. TDS for gap
  months is not imputed (current-month tax estimate stays as today).
- Annual projection starts from the joining month, not the full financial year:
  projection period = max(FY start, joining month) → FY end (e.g. June joining
    in Apr–Mar FY = June–March, 10 months). Never April for a mid-FY joiner,
  and never a 12-month annualisation of a mid-FY joiner.
  Prior-year joiner: window starts at FY start (1 Apr).
- Projected earnings = YTD (posted + gap-fill) + recurring × remaining FY months
  after the current month. Gap months are not double-counted in earnings or
  recurring deductions.
  Months with a draft/void slip are not filled.
    - Current-month LOP already in YTD gross must not be subtracted again.
- Current-month TDS (when none is posted) = balance tax × this month's gross ÷ (this month's
  gross + full salary for remaining months), capped at gross − mandatory EE deductions;
  the unrecovered part stays in the balance (see `monthly_tds_by_income_share`).
  Low-pay months (net before TDS < ₹20,000) carry TDS 0 and defer the tax; the last FY month
  (e.g. March) always recovers the full balance on actual full-year income.
- Employer contributions are never employee deductions.
- Tax regime must be supplied by the caller (never assumed silently beyond default).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Iterable, Literal

from modules.payroll.domain.salary_structure_calculator import (
    round_up_rupee,
    rupee,
    tds_for_the_year,
)

TaxRegime = Literal["new", "old"]
# Net payable (before TDS) below this → no TDS that month (deferred), except in the FY's last month.
LOW_PAY_TDS_THRESHOLD = Decimal("20000")
_PROCESSED = frozenset({"generated", "issued"})


def _d(value: object) -> Decimal:
    return Decimal(str(value or 0))


def _money(value: Decimal | float | int) -> int:
    return int(rupee(_d(value)))


@dataclass(frozen=True)
class PostedPayslipMonth:
    """One processed payslip month (saved financial values)."""

    month_key: str  # YYYY-MM
    status: str
    gross: Decimal
    net: Decimal
    employee_deductions: Decimal  # PF+PT+TDS+LOP+other EE; exclude employer
    tds: Decimal
    pf_employee: Decimal
    professional_tax: Decimal
    lop: Decimal


@dataclass(frozen=True)
class ProjectionInput:
    current_month: str  # YYYY-MM
    fiscal_start_month: int = 4
    joining_date: date | None = None
    tax_regime: TaxRegime = "new"
    posted: tuple[PostedPayslipMonth, ...] = ()
    recurring_earnings: Decimal = Decimal("0")
    recurring_deductions_ex_tds: Decimal = Decimal("0")
    one_time_earnings: Decimal = Decimal("0")  # current-slip bonus/arrear etc., counted once
    current_month_tds: Decimal | None = None  # None → compute; else use posted
    # Income-share TDS inputs (None → read from the current month's posted snapshot).
    current_month_gross: Decimal | None = None  # actual earned gross this month (after LOP)
    current_month_mandatory_deductions: Decimal | None = None  # EE PF + ESI + PT + LWF
    low_pay_tds_threshold: Decimal = LOW_PAY_TDS_THRESHOLD
    basic_yearly: Decimal = Decimal("0")
    hra_yearly: Decimal = Decimal("0")
    section_80c: Decimal = Decimal("0")
    section_80d: Decimal = Decimal("0")


def monthly_tds_by_income_share(
    *,
    balance_tax: Decimal,
    current_month_gross: Decimal,
    future_gross_pool: Decimal,
    mandatory_deductions: Decimal,
    is_last_month: bool = False,
    low_pay_threshold: Decimal = LOW_PAY_TDS_THRESHOLD,
) -> tuple[Decimal, Decimal]:
    """This month's TDS = balance tax × (this month's gross ÷ remaining income pool).

    remaining pool = this month's actual gross + full salary for the months still to come.
    A full-pay month gives balance ÷ (months left + 1); a low-pay (LOP) month gives a
    proportionally smaller TDS and the rest is recovered later (it stays in the balance).
    Low-pay rule: when net payable before TDS (gross − mandatory deductions) is below
    ``low_pay_threshold`` (₹20,000), TDS for that month is 0 and the whole balance is
    deferred. Not applied in the last month of the FY — there the full balance (tax on
    actual full-year income − TDS already deducted) is deducted.
    Guardrail: TDS never exceeds (gross − mandatory deductions) so net pay cannot go
    below zero; the unrecovered part is returned as carry-forward shortfall.

    Returns (final_month_tds, carry_forward_shortfall).
    """
    balance = max(_d(0), _d(balance_tax))
    actual = max(_d(0), _d(current_month_gross))
    pool = actual + max(_d(0), _d(future_gross_pool))
    if balance <= 0 or actual <= 0 or pool <= 0:
        return _d(0), _d(0)
    net_before_tds = actual - max(_d(0), _d(mandatory_deductions))
    if not is_last_month and net_before_tds < _d(low_pay_threshold):
        return _d(0), _d(0)
    raw = round_up_rupee(balance * actual / pool)
    ceiling = max(_d(0), actual - max(_d(0), _d(mandatory_deductions)))
    final = min(raw, rupee(ceiling))
    return final, max(_d(0), raw - final)


def fy_start_key(month_key: str, fiscal_start_month: int = 4) -> str:
    year = int(month_key[:4])
    mon = int(month_key[5:7])
    start_year = year if mon >= fiscal_start_month else year - 1
    return f"{start_year}-{fiscal_start_month:02d}"


def months_left_in_fy(month_key: str, fiscal_start_month: int = 4) -> int:
    mon = int(month_key[5:7])
    end = 12 if fiscal_start_month == 1 else fiscal_start_month - 1
    if mon == end:
        return 0
    if mon < end:
        return end - mon
    return 12 - mon + end


def add_months(month_key: str, count: int) -> str:
    year = int(month_key[:4])
    mon = int(month_key[5:7])
    idx = year * 12 + (mon - 1) + count
    return f"{idx // 12}-{((idx % 12) + 1):02d}"


def remaining_month_keys(month_key: str, fiscal_start_month: int = 4) -> list[str]:
    left = months_left_in_fy(month_key, fiscal_start_month)
    return [add_months(month_key, step) for step in range(1, left + 1)]


def month_keys_between(start_key: str, end_key: str) -> list[str]:
    """Inclusive YYYY-MM keys from start to end (empty when start > end)."""
    if not start_key or not end_key or start_key > end_key:
        return []
    keys = [start_key]
    while keys[-1] < end_key:
        keys.append(add_months(keys[-1], 1))
    return keys


def fy_end_key(month_key: str, fiscal_start_month: int = 4) -> str:
    return add_months(fy_start_key(month_key, fiscal_start_month), 11)


def projection_start_key(
    month_key: str, fiscal_start_month: int = 4, joining_date: date | None = None
) -> str:
    """Annual projection starts at joining month when joining is mid-FY."""
    start = fy_start_key(month_key, fiscal_start_month)
    join_key = joining_month_key(joining_date)
    if join_key and join_key > start:
        return join_key
    return start


def joining_month_key(joining: date | None) -> str | None:
    if joining is None:
        return None
    return f"{joining.year}-{joining.month:02d}"


def month_name(month_key: str) -> str:
    year = int(month_key[:4])
    mon = int(month_key[5:7])
    names = (
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    )
    return f"{names[mon - 1]} {year}"


def fy_year_label(month_key: str, fiscal_start_month: int = 4) -> str:
    start = fy_start_key(month_key, fiscal_start_month)
    start_year = int(start[:4])
    end_year = start_year if fiscal_start_month == 1 else start_year + 1
    end_month = 12 if fiscal_start_month == 1 else fiscal_start_month - 1
    return f"{month_name(start)} – {month_name(f'{end_year}-{end_month:02d}')}"


def ytd_label(
    month_key: str, fiscal_start_month: int = 4, joining_date: date | None = None
) -> str:
    start = projection_start_key(month_key, fiscal_start_month, joining_date)
    return f"{month_name(start)} – {month_name(month_key)}"


def projection_label(
    month_key: str, fiscal_start_month: int = 4, joining_date: date | None = None
) -> str:
    start = projection_start_key(month_key, fiscal_start_month, joining_date)
    return f"{month_name(start)} – {month_name(fy_end_key(month_key, fiscal_start_month))}"


def _is_processed(status: str) -> bool:
    return (status or "").strip().lower() in _PROCESSED


def select_ytd_months(
    posted: Iterable[PostedPayslipMonth],
    *,
    current_month: str,
    fiscal_start_month: int = 4,
    joining_date: date | None = None,
) -> list[PostedPayslipMonth]:
    """Finalized slips from FY start (or joining) through current month; one per month."""
    start = fy_start_key(current_month, fiscal_start_month)
    join_key = joining_month_key(joining_date)
    eligible_start = start
    if join_key and join_key > eligible_start:
        eligible_start = join_key

    by_month: dict[str, PostedPayslipMonth] = {}
    for row in posted:
        key = (row.month_key or "")[:7]
        if not key or key < eligible_start or key > current_month:
            continue
        if not _is_processed(row.status):
            continue
        prev = by_month.get(key)
        if prev is None:
            by_month[key] = row
            continue
        # Prefer the richer / later snapshot when duplicates exist.
        prev_score = _d(prev.gross) + _d(prev.employee_deductions) + _d(prev.tds)
        next_score = _d(row.gross) + _d(row.employee_deductions) + _d(row.tds)
        if next_score >= prev_score:
            by_month[key] = row
    return [by_month[k] for k in sorted(by_month)]


def old_regime_tax_on_taxable(taxable_income: Decimal) -> Decimal:
    """Old-regime tax on already-reduced taxable income (+ §87A + 4% cess)."""
    ti = max(_d(0), _d(taxable_income))
    tax = (
        max(_d(0), min(ti, Decimal("500000")) - Decimal("250000")) * Decimal("0.05")
        + max(_d(0), min(ti, Decimal("1000000")) - Decimal("500000")) * Decimal("0.2")
        + max(_d(0), ti - Decimal("1000000")) * Decimal("0.3")
    )
    if ti <= Decimal("500000"):
        tax = max(_d(0), tax - Decimal("12500"))
    if ti > Decimal("10000000"):
        total_before_cess = min(tax * Decimal("1.15"), tax + (ti - Decimal("10000000")) * Decimal("0.37"))
    elif ti > Decimal("5000000"):
        total_before_cess = min(tax * Decimal("1.1"), tax + (ti - Decimal("5000000")) * Decimal("0.37"))
    else:
        total_before_cess = tax
    return rupee(total_before_cess * Decimal("1.04"))


def _label_amount(rows: list, pattern: str) -> Decimal:
    import re

    rx = re.compile(pattern, re.I)
    total = _d(0)
    for row in rows or []:
        label = str(row.get("label") or row.get("code") or "")
        if rx.search(label):
            total += _d(row.get("amount"))
    return total


def snapshot_from_payslip_payload(
    *,
    month_key: str,
    status: str,
    gross: Decimal | float | int,
    net: Decimal | float | int,
    payslip_json: dict | None,
    total_deductions: Decimal | float | int | None = None,
) -> PostedPayslipMonth:
    """Build a YTD snapshot from persisted payslip columns + JSON lines."""
    meta = payslip_json if isinstance(payslip_json, dict) else {}
    deductions = list(meta.get("deductions") or [])
    earnings = list(meta.get("earnings") or [])
    attendance = meta.get("attendance") if isinstance(meta.get("attendance"), dict) else {}

    employer = _d(0)
    employee = _d(0)
    for row in deductions:
        label = str(row.get("label") or "")
        code = str(row.get("code") or "")
        if code == "pf_total" or "employer" in label.lower():
            employer += _d(row.get("amount"))
            continue
        employee += _d(row.get("amount"))

    tds = _label_amount(deductions, r"tds|income tax")
    pf = _label_amount(
        [r for r in deductions if "employer" not in str(r.get("label") or "").lower()],
        r"provident|\bpf\b",
    )
    # Exclude employer PF if the regex still hit it somehow
    pf_employer = _label_amount(deductions, r"employer.*pf|pf.*employer")
    pf_employee = max(_d(0), pf - pf_employer)
    pt = _label_amount(deductions, r"professional tax")
    lop_listed = _label_amount(deductions, r"leave without pay|\blop\b")

    period_days = _d(attendance.get("period_days") or 30)
    payable = _d(attendance.get("payable_days") or attendance.get("paid_days") or period_days)
    lop_days = _d(attendance.get("lop_days") or 0)
    factor = min(_d(1), max(_d(0), payable / period_days)) if period_days > 0 else _d(1)
    posted_earn_sum = sum((_d(r.get("amount")) for r in earnings), _d(0))
    gross_d = _d(gross)
    # When earnings were prorated into gross, restore implied LOP once.
    lop = lop_listed
    if lop <= 0 and factor > 0 and factor < Decimal("0.999") and abs(posted_earn_sum - gross_d) < Decimal("2"):
        full = posted_earn_sum / factor if factor else posted_earn_sum
        lop = max(_d(0), full - gross_d)
    # Fallback: attendance.lop_days × daily rate when LOP was not a deduction line.
    if lop <= 0 and lop_days > 0 and payable > 0:
        daily = gross_d / payable
        lop = max(_d(0), daily * lop_days)
    elif lop <= 0 and lop_days > 0 and period_days > 0 and factor > 0 and factor < Decimal("0.999"):
        full = gross_d / factor
        lop = max(_d(0), full - gross_d)

    if employee <= 0 and total_deductions is not None:
        # Fallback: column total often excludes employer; still better than zero.
        employee = max(_d(0), _d(total_deductions) - employer)

    employee_with_lop = employee + (lop if lop_listed <= 0 else _d(0))

    return PostedPayslipMonth(
        month_key=month_key[:7],
        status=status or "generated",
        gross=gross_d,
        net=_d(net),
        employee_deductions=employee_with_lop,
        tds=tds,
        pf_employee=pf_employee,
        professional_tax=pt,
        lop=lop,
    )


def recurring_from_payslip_json(
    payslip_json: dict | None, gross: Decimal | float | int
) -> tuple[Decimal, Decimal, Decimal, Decimal, Decimal]:
    """Return (recurring_earnings, recurring_deductions_ex_tds, basic_yearly, hra_yearly, one_time_earnings)."""
    meta = payslip_json if isinstance(payslip_json, dict) else {}
    earnings = list(meta.get("earnings") or [])
    deductions = list(meta.get("deductions") or [])
    attendance = meta.get("attendance") if isinstance(meta.get("attendance"), dict) else {}
    period_days = _d(attendance.get("period_days") or 30)
    payable = _d(attendance.get("payable_days") or attendance.get("paid_days") or period_days)
    factor = min(_d(1), max(_d(0), payable / period_days)) if period_days > 0 else _d(1)

    one_time_tokens = (
        "overtime",
        "bonus",
        "arrear",
        "incentive",
        "reimbursement",
        "performance",
    )

    recurring_earn = _d(0)
    one_time_earn = _d(0)
    basic_m = _d(0)
    hra_m = _d(0)
    for row in earnings:
        label = str(row.get("label") or "").lower()
        amount = _d(row.get("amount"))
        if any(token in label for token in one_time_tokens):
            one_time_earn += amount
            continue
        monthly = amount / factor if 0 < factor < Decimal("0.999") else amount
        recurring_earn += monthly
        if label.strip() == "basic":
            basic_m = monthly
        if label.strip() == "hra":
            hra_m = monthly

    if recurring_earn <= 0:
        recurring_earn = _d(gross) / factor if 0 < factor < Decimal("0.999") else _d(gross)

    recurring_ded = _d(0)
    for row in deductions:
        label = str(row.get("label") or "").lower()
        code = str(row.get("code") or "")
        if code == "pf_total" or "employer" in label:
            continue
        if "tds" in label or "income tax" in label:
            continue
        if "leave without pay" in label or "lop" in label or "late" in label:
            continue
        recurring_ded += _d(row.get("amount"))

    return recurring_earn, recurring_ded, basic_m * 12, hra_m * 12, one_time_earn


def compute_fy_summary(inp: ProjectionInput) -> dict:
    """Compute YTD, annual projection, tax summary, and remaining TDS schedule."""
    fiscal = inp.fiscal_start_month if 1 <= int(inp.fiscal_start_month) <= 12 else 4
    regime: TaxRegime = "old" if str(inp.tax_regime).lower() == "old" else "new"
    current = (inp.current_month or "")[:7]
    months_left = months_left_in_fy(current, fiscal) if current else 0
    next_months = remaining_month_keys(current, fiscal) if current else []

    pool = select_ytd_months(
        inp.posted,
        current_month=current,
        fiscal_start_month=fiscal,
        joining_date=inp.joining_date,
    )

    ytd_earnings = sum((_d(row.gross) for row in pool), _d(0))
    ytd_deductions = sum((_d(row.employee_deductions) for row in pool), _d(0))
    ytd_net = sum((_d(row.net) for row in pool), _d(0))
    ytd_tds_posted = sum((_d(row.tds) for row in pool), _d(0))
    ytd_pf = sum((_d(row.pf_employee) for row in pool), _d(0))
    ytd_pt = sum((_d(row.professional_tax) for row in pool), _d(0))
    ytd_lop = sum((_d(row.lop) for row in pool), _d(0))
    ytd_months = len(pool)

    recurring_earnings = max(_d(0), _d(inp.recurring_earnings))
    recurring_ex_tds = max(_d(0), _d(inp.recurring_deductions_ex_tds))

    # Projection period: joining month (when mid-FY) → FY end, not full FY.
    proj_start = projection_start_key(current, fiscal, inp.joining_date)
    proj_end = fy_end_key(current, fiscal)
    projection_months_total = len(month_keys_between(proj_start, proj_end))
    # Eligible months (joining → current) with no payslip of any status:
    # gap-fill YTD earnings + recurring EE deductions (ex-TDS) + net.
    posted_any_keys = {
        (row.month_key or "")[:7]
        for row in (inp.posted or ())
        if proj_start <= (row.month_key or "")[:7] <= current
    }
    missing_months = len(
        [k for k in month_keys_between(proj_start, current) if k not in posted_any_keys]
    )
    gap_earn = recurring_earnings * Decimal(missing_months)
    gap_ded = recurring_ex_tds * Decimal(missing_months)
    ytd_earnings = ytd_earnings + gap_earn
    ytd_deductions = ytd_deductions + gap_ded
    ytd_net = ytd_net + gap_earn - gap_ded
    pf_rate = _d(0)
    for row in reversed(pool):
        if _d(row.pf_employee) > 0:
            pf_rate = _d(row.pf_employee)
            break
    if pf_rate <= 0:
        pf_rate = recurring_ex_tds
    ytd_pf = ytd_pf + pf_rate * Decimal(missing_months)
    ytd_months = ytd_months + missing_months
    # Remaining FY months only — gap months already sit inside YTD.
    projected_earnings = ytd_earnings + recurring_earnings * Decimal(months_left)

    current_had_tds = any(_d(row.tds) > 0 and row.month_key[:7] == current for row in pool)
    posted_month_tds = next(
        (_d(row.tds) for row in pool if row.month_key[:7] == current and _d(row.tds) > 0),
        _d(0),
    )

    if regime == "old":
        standard_deduction = Decimal("50000")
        hra_exemption = min(_d(inp.hra_yearly), rupee(_d(inp.basic_yearly) * Decimal("0.4")))
        section_80c = min(Decimal("150000"), max(_d(0), _d(inp.section_80c)))
        section_80d = max(_d(0), _d(inp.section_80d))
        taxable = max(
            _d(0),
            projected_earnings - standard_deduction - hra_exemption - section_80c - section_80d,
        )
        estimated_annual_tax = old_regime_tax_on_taxable(taxable)
    else:
        standard_deduction = Decimal("75000")
        hra_exemption = _d(0)
        section_80c = _d(0)
        section_80d = _d(0)
        taxable = max(_d(0), projected_earnings - standard_deduction)
        estimated_annual_tax = tds_for_the_year(projected_earnings)

    carry_forward_shortfall = _d(0)
    if inp.current_month_tds is not None:
        month_tds = max(_d(0), _d(inp.current_month_tds))
    elif current_had_tds:
        month_tds = posted_month_tds
    else:
        balance_before = max(_d(0), estimated_annual_tax - ytd_tds_posted)
        current_row = next((row for row in pool if row.month_key[:7] == current), None)
        current_actual = _d(current_row.gross) if current_row is not None else _d(0)
        if inp.current_month_gross is not None:
            current_actual = max(_d(0), _d(inp.current_month_gross))
        if inp.current_month_mandatory_deductions is not None:
            mandatory = max(_d(0), _d(inp.current_month_mandatory_deductions))
        elif current_row is not None:
            mandatory = max(_d(0), _d(current_row.pf_employee) + _d(current_row.professional_tax))
        else:
            mandatory = _d(0)
        month_tds, carry_forward_shortfall = monthly_tds_by_income_share(
            balance_tax=balance_before,
            current_month_gross=current_actual,
            future_gross_pool=recurring_earnings * Decimal(months_left),
            mandatory_deductions=mandatory,
            is_last_month=months_left == 0,
            low_pay_threshold=_d(inp.low_pay_tds_threshold),
        )

    ytd_tds = ytd_tds_posted if current_had_tds else ytd_tds_posted + month_tds
    # When TDS was injected for the current month, fold it into YTD deductions/net.
    if not current_had_tds and month_tds > 0:
        ytd_deductions = ytd_deductions + month_tds
        ytd_net = max(_d(0), ytd_net - month_tds)

    balance_tds = max(_d(0), estimated_annual_tax - ytd_tds)
    future_month_tds = (
        round_up_rupee(balance_tds / Decimal(months_left)) if months_left > 0 else _d(0)
    )
    # Remaining TDS schedule covers every remaining payroll month (not a fixed 3).
    remaining_tds_total = _money(future_month_tds) * months_left
    remaining_net_monthly = recurring_earnings - recurring_ex_tds - future_month_tds
    remaining_net_total = _money(remaining_net_monthly) * months_left if months_left > 0 else None

    projected_deductions = (
        ytd_deductions
        + recurring_ex_tds * Decimal(months_left)
        + _d(remaining_tds_total)
    )
    projected_net = projected_earnings - projected_deductions

    return {
        "fiscal_start_month": fiscal,
        "tax_regime": regime,
        "year_label": fy_year_label(current, fiscal) if current else "",
        "ytd_label": ytd_label(current, fiscal, inp.joining_date) if current else "",
        "projection_label": projection_label(current, fiscal, inp.joining_date) if current else "",
        "ytd": {
            "earnings": _money(ytd_earnings),
            "deductions": _money(ytd_deductions),
            "net": _money(ytd_net),
            "tds": _money(ytd_tds),
            "pf_employee": _money(ytd_pf) if ytd_pf > 0 or ytd_months else None,
            "professional_tax": _money(ytd_pt) if ytd_pt > 0 else None,
            "lop": _money(ytd_lop) if ytd_lop > 0 else None,
            "months": ytd_months,
        },
        "projection": {
            "earnings": _money(projected_earnings),
            "deductions": _money(projected_deductions),
            "net": _money(projected_net),
            "tds_year": _money(estimated_annual_tax),
            "month_tds": _money(month_tds),
            "carry_forward_shortfall": _money(carry_forward_shortfall),
            "balance_months": months_left,
            "remaining_tds_total": remaining_tds_total,
            "remaining_net_total": remaining_net_total,
            "next_months": next_months,
            "next_month_tds": _money(future_month_tds),
            "start_month": proj_start if current else "",
            "months": projection_months_total if current else 0,
            "missing_months": missing_months if current else 0,
        },
        "tax": {
            "regime": regime,
            "annual_gross": _money(projected_earnings),
            "standard_deduction": _money(standard_deduction),
            "hra_exemption": _money(hra_exemption),
            "section_80c": _money(section_80c),
            "section_80d": _money(section_80d),
            "taxable_income": _money(taxable),
            "estimated_annual_tax": _money(estimated_annual_tax),
            "ytd_tds": _money(ytd_tds),
            "balance_tds": _money(balance_tds),
        },
    }
