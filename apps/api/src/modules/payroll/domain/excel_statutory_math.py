"""India payroll statutory math (FY 2026-27) — from payroll_statutory_implementation_guide.md."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from typing import Literal, Optional

# ---------------------------------------------------------------------------
# Statutory Constants (India — FY 2026-27)
# ---------------------------------------------------------------------------
PF_CEILING_OLD = Decimal("15000")
PF_CEILING_NEW = Decimal("25000")
PF_CEILING_CHANGE_DATE = date(2026, 9, 17)  # MoLE Notification S.O. 5109(E)

PF_EE_RATE = Decimal("0.12")
PF_EPS_RATE = Decimal("0.0833")
PF_EDLI_RATE = Decimal("0.005")
PF_ADMIN_RATE = Decimal("0.005")
PF_ER_TOTAL_RATE = Decimal("0.13")  # 12% + 0.5% EDLI + 0.5% Admin

ESI_CEILING_GENERAL = Decimal("21000")  # MoLE Notification S.O. 6339(E)
ESI_CEILING_PWD = Decimal("25000")
ESI_DAILY_WAGE_EXEMPTION = Decimal("176")  # MoLE Notification S.O. 6338(E)
ESI_MONTHLY_RATED_DIVISOR = Decimal("26")  # ESIC Rule 52 standard monthly divisor
ESI_EE_RATE = Decimal("0.0075")
ESI_ER_RATE = Decimal("0.0325")

STD_DEDUCTION_NEW = Decimal("75000")
STD_DEDUCTION_OLD = Decimal("50000")
CESS_RATE = Decimal("0.04")
NO_PAN_TDS_MIN_RATE = Decimal("0.20")  # Income-tax Act, 2025 Sec 397(2) (old 206AA)
EMPLOYER_RETIRAL_TAX_FREE_CAP = Decimal("750000")  # RPF + NPS + Superannuation annual cap


# ---------------------------------------------------------------------------
# Rounding Helpers (100% Parity with Excel & TypeScript)
# ---------------------------------------------------------------------------
def d(val: Decimal | int | float | str) -> Decimal:
    return val if isinstance(val, Decimal) else Decimal(str(val))


def round_half_up(val: Decimal, places: int = 0) -> Decimal:
    """Matches Excel ROUND(val, places) — half away from zero (avoids Python banker's rounding)."""
    if places >= 0:
        q = Decimal("1").scaleb(-places)
        return val.quantize(q, rounding=ROUND_HALF_UP)
    factor = Decimal(10) ** (-places)
    return (val / factor).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * factor


def round_up_rupee(val: Decimal) -> Decimal:
    """Matches ESIC Regulations — always round UP to the next higher rupee."""
    return val.quantize(Decimal("1"), rounding=ROUND_CEILING)


# ---------------------------------------------------------------------------
# 1. Salary Structure (CTC Split) + Code on Social Security Sec 2(88) 50% Rule
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class CtcSplit:
    monthly_ctc: Decimal
    basic: Decimal
    hra: Decimal
    special: Decimal
    telephone: Decimal
    employer_contrib: Decimal
    employee_gross: Decimal
    code_wages_full: Decimal
    excluded_addback: Decimal


def compute_code_wages_sec2_88(
    basic: Decimal,
    da: Decimal = Decimal("0"),
    retaining: Decimal = Decimal("0"),
    special: Decimal = Decimal("0"),
    excluded_allowances: Decimal = Decimal("0"),
    uncapped_exclusions: Decimal = Decimal("0"),
) -> tuple[Decimal, Decimal]:
    """
    Code on Social Security, 2020 — Sec 2(88):
    - excluded_allowances: clauses (a)-(i) subject to 50% cap (HRA, conveyance, bonus, overtime, etc.)
    - uncapped_exclusions: clauses (j)-(k) never added back (gratuity, retrenchment, ex-gratia)
    """
    _ = uncapped_exclusions  # Intentionally excluded from 50% add-back calculation
    base_wages = basic + da + retaining + special
    total_remuneration = base_wages + excluded_allowances
    addback = max(Decimal("0"), excluded_allowances - total_remuneration * Decimal("0.50"))
    return base_wages + addback, addback


def compute_ctc_split(
    monthly_ctc: Decimal | float | int,
    basic_pct: Decimal | float = Decimal("0.60"),
    hra_pct_of_basic: Decimal | float = Decimal("0.50"),
    telephone: Decimal | float = Decimal("0"),
    employer_contrib: Decimal | float = Decimal("0"),
) -> CtcSplit:
    h = d(monthly_ctc)
    basic = round_half_up(h * d(basic_pct), 0)
    hra = round_half_up(basic * d(hra_pct_of_basic), 0)
    tel = round_half_up(d(telephone), 0)
    er_c = round_half_up(d(employer_contrib), 0)
    special = h - basic - hra - er_c - tel
    if special < 0:
        raise ValueError(f"Negative Special Allowance ({special}): adjust structure percentages.")

    emp_gross = basic + hra + special + tel
    code_wages, addback = compute_code_wages_sec2_88(
        basic=basic, special=special, excluded_allowances=hra + tel
    )
    return CtcSplit(
        monthly_ctc=h,
        basic=basic,
        hra=hra,
        special=special,
        telephone=tel,
        employer_contrib=er_c,
        employee_gross=emp_gross,
        code_wages_full=code_wages,
        excluded_addback=addback,
    )


# ---------------------------------------------------------------------------
# 2. Attendance / Calendar-Day Proration
# ---------------------------------------------------------------------------
def calendar_days_in_period(period_start: date, period_end: date) -> int:
    if period_end < period_start:
        raise ValueError("period_end must be >= period_start")
    return (period_end - period_start).days + 1


def payable_days_in_period(
    period_start: date,
    period_end: date,
    lop_days: Decimal | float = Decimal("0"),
    doj: Optional[date] = None,
    dol: Optional[date] = None,
) -> tuple[int, Decimal]:
    n = calendar_days_in_period(period_start, period_end)
    eff_start = max(period_start, doj) if doj else period_start
    eff_end = min(period_end, dol) if dol else period_end
    if eff_end < eff_start:
        return n, Decimal("0")
    active_days = Decimal((eff_end - eff_start).days + 1)
    paid = max(Decimal("0"), active_days - d(lop_days))
    return n, paid


def earned_salary(monthly_fixed: Decimal | float, paid_days: Decimal | float, period_days: int) -> Decimal:
    return round_half_up(d(monthly_fixed) * d(paid_days) / Decimal(period_days), 2)


# ---------------------------------------------------------------------------
# 3. EPF / EPS / EDLI Calculation (S.O. 5109(E) — 17 Sep 2026)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class PfBreakdown:
    pf_wage_used: Decimal       # Backward-compatible alias for epf_wage
    epf_wage: Decimal           # ECR Column: EPF Wages
    eps_wage: Decimal           # ECR Column: EPS Wages (capped at statutory ceiling)
    edli_wage: Decimal          # ECR Column: EDLI Wages (capped at statutory ceiling)
    ee_pf: Decimal
    vpf: Decimal
    er_eps: Decimal
    er_epf: Decimal
    er_edli: Decimal
    er_admin: Decimal
    er_total_ecr: Decimal
    er_total_excel_13pct: Decimal


def pf_wage_limit_used(
    full_pf_wage: Decimal | float,
    period_start: date,
    period_end: date,
    paid_days: Decimal | float,
    pre_change_paid_days: Optional[Decimal | float] = None,
    post_change_paid_days: Optional[Decimal | float] = None,
) -> Decimal:
    wage = d(full_pf_wage)
    n = Decimal(calendar_days_in_period(period_start, period_end))
    paid = d(paid_days)

    if period_end < PF_CEILING_CHANGE_DATE:
        return min(wage * paid / n, PF_CEILING_OLD)
    if period_start >= PF_CEILING_CHANGE_DATE:
        return min(wage * paid / n, PF_CEILING_NEW)

    pre_cal_days = Decimal((PF_CEILING_CHANGE_DATE - period_start).days)
    post_cal_days = n - pre_cal_days

    if pre_change_paid_days is not None and post_change_paid_days is not None:
        p1, p2 = d(pre_change_paid_days), d(post_change_paid_days)
    else:
        p1 = paid * pre_cal_days / n
        p2 = paid * post_cal_days / n

    f_pre = min(wage * p1 / n, PF_CEILING_OLD * pre_cal_days / n)
    f_post = min(wage * p2 / n, PF_CEILING_NEW * post_cal_days / n)
    return f_pre + f_post


def calculate_pf(
    full_pf_wage: Decimal | float,
    period_start: date,
    period_end: date,
    paid_days: Decimal | float,
    is_eps_eligible: bool = True,
    pre_change_paid_days: Optional[Decimal | float] = None,
    post_change_paid_days: Optional[Decimal | float] = None,
    is_pf_applicable: bool = True,
    pf_restricted_to_ceiling: bool = True,
    is_international_worker: bool = False,
    vpf_percent: Decimal | float = Decimal("0"),
) -> PfBreakdown:
    if not is_pf_applicable or d(paid_days) <= 0:
        z = Decimal("0")
        return PfBreakdown(z, z, z, z, z, z, z, z, z, z, z, z)

    n = Decimal(calendar_days_in_period(period_start, period_end))
    actual_earned_wage = d(full_pf_wage) * d(paid_days) / n
    capped_wage = pf_wage_limit_used(
        full_pf_wage,
        period_start,
        period_end,
        paid_days,
        pre_change_paid_days=pre_change_paid_days,
        post_change_paid_days=post_change_paid_days,
    )

    epf_w = actual_earned_wage if (is_international_worker or not pf_restricted_to_ceiling) else capped_wage
    eps_w = (actual_earned_wage if is_international_worker else capped_wage) if is_eps_eligible else Decimal("0")
    edli_w = capped_wage

    ee_pf = round_half_up(epf_w * PF_EE_RATE, 0)
    vpf = round_half_up(epf_w * d(vpf_percent), 0) if d(vpf_percent) > 0 else Decimal("0")
    er_eps = round_half_up(eps_w * PF_EPS_RATE, 0) if is_eps_eligible else Decimal("0")
    er_epf = ee_pf - er_eps
    er_edli = round_half_up(edli_w * PF_EDLI_RATE, 0)
    er_admin = round_half_up(epf_w * PF_ADMIN_RATE, 0)

    return PfBreakdown(
        pf_wage_used=round_half_up(epf_w, 2),
        epf_wage=round_half_up(epf_w, 2),
        eps_wage=round_half_up(eps_w, 2),
        edli_wage=round_half_up(edli_w, 2),
        ee_pf=ee_pf,
        vpf=vpf,
        er_eps=er_eps,
        er_epf=er_epf,
        er_edli=er_edli,
        er_admin=er_admin,
        er_total_ecr=er_eps + er_epf + er_edli + er_admin,
        er_total_excel_13pct=round_half_up(epf_w * PF_ER_TOTAL_RATE, 0),
    )


# ---------------------------------------------------------------------------
# 4. ESI Calculation (Code on Social Security, 2020 — S.O. 6338(E) & 6339(E))
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class EsiBreakdown:
    is_applicable: bool
    esi_wage_earned: Decimal
    ee_esi: Decimal
    er_esi: Decimal


def calculate_esi(
    full_month_code_wages: Decimal | float,
    earned_code_wages: Decimal | float,
    paid_days: Decimal | float,
    is_covered_at_period_start: bool = False,
    is_pwd: bool = False,
    overtime_wages: Decimal | float = Decimal("0"),
    is_monthly_rated: bool = True,
) -> EsiBreakdown:
    """
    - Eligibility ceiling (₹21,000 / ₹25,000 PwD) excludes overtime.
    - Contribution wage base INCLUDES overtime once covered.
    - Low-wage exemption (<= ₹176/day, S.O. 6338(E)) divides monthly-rated wages by 26 (Rule 52).
    """
    ceiling = ESI_CEILING_PWD if is_pwd else ESI_CEILING_GENERAL
    full_w = d(full_month_code_wages)
    contrib_w = d(earned_code_wages) + d(overtime_wages)
    paid = d(paid_days)

    applicable = is_covered_at_period_start or (full_w <= ceiling)
    if not applicable or contrib_w <= 0 or paid <= 0:
        return EsiBreakdown(False, Decimal("0"), Decimal("0"), Decimal("0"))

    divisor = ESI_MONTHLY_RATED_DIVISOR if is_monthly_rated else paid
    avg_daily_wage = contrib_w / divisor
    ee_esi = Decimal("0") if avg_daily_wage <= ESI_DAILY_WAGE_EXEMPTION else round_up_rupee(contrib_w * ESI_EE_RATE)
    er_esi = round_up_rupee(contrib_w * ESI_ER_RATE)
    return EsiBreakdown(True, round_half_up(contrib_w, 2), ee_esi, er_esi)


# ---------------------------------------------------------------------------
# 5. Income Tax & Monthly TDS (Income-tax Act, 2025 — Sec 392 & 397(2))
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class AnnualTaxBreakdown:
    regime: Literal["new", "old"]
    annual_gross: Decimal
    taxable_perquisites: Decimal
    standard_deduction: Decimal
    other_deductions: Decimal
    taxable_income: Decimal
    slab_tax: Decimal
    rebate: Decimal
    marginal_relief_rebate: Decimal
    surcharge: Decimal
    cess: Decimal
    yearly_tax: Decimal


def _new_regime_slab_tax(t: Decimal) -> Decimal:
    slabs = [
        (Decimal("400000"), Decimal("0.00")),
        (Decimal("800000"), Decimal("0.05")),
        (Decimal("1200000"), Decimal("0.10")),
        (Decimal("1600000"), Decimal("0.15")),
        (Decimal("2000000"), Decimal("0.20")),
        (Decimal("2400000"), Decimal("0.25")),
    ]
    tax = Decimal("0")
    prev = Decimal("0")
    for upper, rate in slabs:
        if t <= prev:
            break
        tax += (min(t, upper) - prev) * rate
        prev = upper
    if t > Decimal("2400000"):
        tax += (t - Decimal("2400000")) * Decimal("0.30")
    return tax


def _old_regime_slab_tax(t: Decimal, age: int = 30, is_resident: bool = True) -> Decimal:
    # Senior / Super-Senior basic exemption applies ONLY to Resident individuals
    if is_resident and age >= 80:
        basic_exempt = Decimal("500000")
    elif is_resident and age >= 60:
        basic_exempt = Decimal("300000")
    else:
        basic_exempt = Decimal("250000")

    tax = Decimal("0")
    if t > basic_exempt:
        tax += max(Decimal("0"), min(t, Decimal("500000")) - basic_exempt) * Decimal("0.05")
    if t > Decimal("500000"):
        tax += max(Decimal("0"), min(t, Decimal("1000000")) - Decimal("500000")) * Decimal("0.20")
    if t > Decimal("1000000"):
        tax += (t - Decimal("1000000")) * Decimal("0.30")
    return tax


def _surcharge_with_marginal_relief(
    t: Decimal, base_tax: Decimal, regime: Literal["new", "old"], age: int = 30, is_resident: bool = True
) -> Decimal:
    thresholds = [
        (Decimal("5000000"), Decimal("0.10")),
        (Decimal("10000000"), Decimal("0.15")),
        (Decimal("20000000"), Decimal("0.25")),
    ]
    if regime == "old":
        thresholds.append((Decimal("50000000"), Decimal("0.37")))

    rate = Decimal("0")
    prev_th = Decimal("0")
    prev_rate = Decimal("0")
    for th, r in thresholds:
        if t > th:
            prev_th, prev_rate, rate = th, rate, r
        else:
            break

    if rate == 0:
        return Decimal("0")

    surcharge = base_tax * rate
    tax_fn = _new_regime_slab_tax if regime == "new" else (lambda x: _old_regime_slab_tax(x, age, is_resident))
    max_allowed = tax_fn(prev_th) * (Decimal("1") + prev_rate) + (t - prev_th)
    if base_tax + surcharge > max_allowed:
        surcharge = max(Decimal("0"), max_allowed - base_tax)
    return surcharge


def calculate_annual_income_tax(
    annual_gross_salary: Decimal | float,
    regime: Literal["new", "old"] = "new",
    other_deductions: Decimal | float = Decimal("0"),
    is_resident: bool = True,
    age: int = 30,
    taxable_perquisites: Decimal | float = Decimal("0"),
    employer_retiral_total_annual: Decimal | float = Decimal("0"),
) -> AnnualTaxBreakdown:
    gross = d(annual_gross_salary)
    retiral_excess = max(Decimal("0"), d(employer_retiral_total_annual) - EMPLOYER_RETIRAL_TAX_FREE_CAP)
    total_perqs = d(taxable_perquisites) + retiral_excess
    sd = STD_DEDUCTION_NEW if regime == "new" else STD_DEDUCTION_OLD
    other_d = d(other_deductions)
    taxable = round_half_up(max(Decimal("0"), gross + total_perqs - sd - other_d), -1)

    slab_tax = _new_regime_slab_tax(taxable) if regime == "new" else _old_regime_slab_tax(taxable, age, is_resident)
    rebate = Decimal("0")
    marginal_relief = Decimal("0")

    if is_resident:
        if regime == "new":
            if taxable <= Decimal("1200000"):
                rebate = min(slab_tax, Decimal("60000"))
            else:
                excess = taxable - Decimal("1200000")
                if slab_tax > excess:
                    marginal_relief = slab_tax - excess
        else:
            if taxable <= Decimal("500000"):
                rebate = min(slab_tax, Decimal("12500"))

    tax_after_rebate = max(Decimal("0"), slab_tax - rebate - marginal_relief)
    surcharge = _surcharge_with_marginal_relief(taxable, tax_after_rebate, regime, age, is_resident)
    cess = (tax_after_rebate + surcharge) * CESS_RATE
    yearly_tax = round_half_up(tax_after_rebate + surcharge + cess, -1)

    return AnnualTaxBreakdown(
        regime=regime,
        annual_gross=round_half_up(gross, 2),
        taxable_perquisites=round_half_up(total_perqs, 2),
        standard_deduction=sd,
        other_deductions=other_d,
        taxable_income=taxable,
        slab_tax=round_half_up(slab_tax, 2),
        rebate=round_half_up(rebate, 2),
        marginal_relief_rebate=round_half_up(marginal_relief, 2),
        surcharge=round_half_up(surcharge, 2),
        cess=round_half_up(cess, 2),
        yearly_tax=yearly_tax,
    )


def calculate_monthly_tds(
    yearly_tax: Decimal | float,
    tax_already_deducted_ytd: Decimal | float,
    remaining_months_including_current: int,
    has_valid_pan: bool = True,
    current_month_taxable_gross: Decimal | float = Decimal("0"),
) -> Decimal:
    if remaining_months_including_current <= 0:
        raise ValueError("remaining_months_including_current must be >= 1")
    remaining = max(Decimal("0"), d(yearly_tax) - d(tax_already_deducted_ytd))
    normal_tds = (
        round_half_up(remaining, 0)
        if remaining_months_including_current == 1
        else round_half_up(remaining / Decimal(remaining_months_including_current), 0)
    )
    if not has_valid_pan:
        # Sec 397(2) of Income-tax Act, 2025 (old Sec 206AA): higher of slab rate or 20%
        min_20pct = round_half_up(d(current_month_taxable_gross) * NO_PAN_TDS_MIN_RATE, 0)
        return max(normal_tds, min_20pct)
    return normal_tds


# ---------------------------------------------------------------------------
# 6. Professional Tax — Reference Implementation (Maharashtra)
# ---------------------------------------------------------------------------
def calculate_professional_tax_mh(
    monthly_gross: Decimal | float,
    month_number: int,
    gender: Literal["M", "F", "O"] = "M",
) -> Decimal:
    g = d(monthly_gross)
    if gender == "F" and g <= Decimal("25000"):
        return Decimal("0")
    if g <= Decimal("7500"):
        return Decimal("0")
    if gender != "F" and g <= Decimal("10000"):
        return Decimal("175")
    return Decimal("300") if month_number == 2 else Decimal("200")


# ---------------------------------------------------------------------------
# Backward-compatible aliases (older payroll callers / tests)
# ---------------------------------------------------------------------------
def money2(value: Decimal | float | int) -> Decimal:
    return round_half_up(d(value), 2)


def rupee(value: Decimal | float | int) -> Decimal:
    return round_half_up(d(value), 0)


def round_tax_nearest_10(amount: Decimal | float | int) -> Decimal:
    return round_half_up(d(amount), -1)


def pf_ceiling_on(on_date: date | None) -> Decimal:
    if on_date is None:
        return PF_CEILING_NEW
    return PF_CEILING_NEW if on_date >= PF_CEILING_CHANGE_DATE else PF_CEILING_OLD


def calendar_days_inclusive(start: date, end: date) -> int:
    return calendar_days_in_period(start, end)


def employee_pf_amount(pf_wage_used: Decimal | float | int) -> Decimal:
    return round_half_up(d(pf_wage_used) * PF_EE_RATE, 0)


def employer_pf_amount(pf_wage_used: Decimal | float | int) -> Decimal:
    """Excel summary: 13% of EPF wage (EPS+EPF+EDLI+Admin)."""
    return round_half_up(d(pf_wage_used) * PF_ER_TOTAL_RATE, 0)


def pf_wage_limit_used_compat(
    full_basic_plus_special: Decimal | float | int,
    paid_days: Decimal | float | int,
    period_days: Decimal | float | int | None = None,
    *,
    period_start: date | None = None,
    period_end: date | None = None,
) -> Decimal:
    """Compat wrapper matching older keyword signature used by payroll_salary_calculator."""
    if period_start is None or period_end is None:
        # Fall back to simple MIN(wage×paid/N, ceiling) using period_end ceiling.
        n = d(period_days or 0)
        if n <= 0:
            return money2(0)
        ceiling = pf_ceiling_on(period_end or period_start)
        return money2(min(d(full_basic_plus_special) * d(paid_days) / n, ceiling))
    return round_half_up(
        pf_wage_limit_used(
            full_basic_plus_special,
            period_start,
            period_end,
            paid_days,
        ),
        2,
    )
