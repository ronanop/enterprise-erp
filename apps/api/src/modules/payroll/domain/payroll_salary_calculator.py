"""Salary component + PF math from company payroll policy (Phase 4)."""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

from modules.payroll.domain.enums import NetPayFormula, PfDeductionMode
from modules.payroll.domain.payroll_policy_spec import default_company_payroll_policy_fields

_Q = Decimal("0.0001")


def _money(value: Decimal) -> Decimal:
    return value.quantize(_Q, rounding=ROUND_HALF_UP)


def _dec(value) -> Decimal:
    return Decimal(str(value or 0))


def resolve_policy(policy: dict | None) -> dict:
    base = default_company_payroll_policy_fields()
    if not policy:
        return base
    merged = {**base, **{k: v for k, v in policy.items() if v is not None}}
    return merged


def split_earnings(gross: Decimal, policy: dict) -> tuple[Decimal, Decimal, Decimal]:
    g = _money(gross)
    basic_pct = _dec(policy.get("basic_percent", "0.6"))
    hra_on_basic = _dec(policy.get("hra_percent_of_basic", "0.5"))
    basic = _money(g * basic_pct)
    hra = _money(basic * hra_on_basic)
    special = _money(g - basic - hra)
    return basic, hra, special


def compute_pf(
    policy: dict,
    *,
    gross: Decimal,
    basic: Decimal,
    special: Decimal | None = None,
    paid_days: Decimal | None = None,
    period_days: Decimal | None = None,
    period_start=None,
    period_end=None,
    hra: Decimal | None = None,
    telephone: Decimal | None = None,
    overtime_wages: Decimal | None = None,
) -> dict:
    """Statutory PF/ESI when policy is percent-based; else legacy fixed amounts.

    Always prefers FY 2026-27 guide math (`calculate_pf` / `calculate_esi`) for
    statutory_percent / percentage modes so stale fixed ₹1800/₹1900 never wins.
    """
    from datetime import date as _date

    from modules.payroll.domain.excel_statutory_math import (
        calculate_esi,
        calculate_pf,
        compute_code_wages_sec2_88,
        pf_wage_limit_used_compat,
    )

    mode = policy.get("pf_mode") or PfDeductionMode.FIXED_SPLIT.value
    # Treat legacy fixed_split with ceiling/percent intent as statutory when
    # employer amount looks like the old 1800/1900 placeholder.
    force_statutory = mode in {
        PfDeductionMode.STATUTORY_PERCENT.value,
        PfDeductionMode.PERCENTAGE.value,
    } or (
        mode == PfDeductionMode.FIXED_SPLIT.value
        and _dec(policy.get("pf_employer_amount")) in {Decimal("1800"), Decimal("1900"), Decimal("0")}
    )

    special_d = _dec(special)
    hra_d = _dec(hra)
    tel_d = _dec(telephone)
    code_wages_full, _addback = compute_code_wages_sec2_88(
        basic=basic,
        special=special_d,
        excluded_allowances=hra_d + tel_d,
    )
    pf_wage_base = code_wages_full if code_wages_full > 0 else (_money(basic + special_d) if special is not None else basic)
    paid = _dec(paid_days if paid_days is not None else period_days or 30)
    period = _dec(period_days if period_days is not None else 30)
    start = period_start or _date.today().replace(day=1)
    end = period_end or start

    if force_statutory:
        pf = calculate_pf(
            pf_wage_base,
            start,
            end,
            paid,
            is_eps_eligible=True,
            is_pf_applicable=True,
            pf_restricted_to_ceiling=True,
        )
        # Earned code wages for ESI = full code wages × paid/N
        earned_code = _money(pf_wage_base * paid / period) if period > 0 else _money(0)
        esi = calculate_esi(
            full_month_code_wages=pf_wage_base,
            earned_code_wages=earned_code,
            paid_days=paid,
            is_covered_at_period_start=False,
            overtime_wages=_dec(overtime_wages),
        )
        return {
            "pf_employee": pf.ee_pf,
            "pf_employer": pf.er_total_excel_13pct,
            "pf_total": _money(pf.ee_pf + pf.er_total_excel_13pct),
            "pf_wage": pf.epf_wage,
            "epf_wage": pf.epf_wage,
            "eps_wage": pf.eps_wage,
            "edli_wage": pf.edli_wage,
            "vpf": pf.vpf,
            "pf_employer_eps": pf.er_eps,
            "pf_employer_epf": pf.er_epf,
            "pf_employer_edli": pf.er_edli,
            "pf_employer_admin": pf.er_admin,
            "pf_employer_ecr_total": pf.er_total_ecr,
            "esi_employee": esi.ee_esi,
            "esi_employer": esi.er_esi,
            "esi_applies": esi.is_applicable,
            "professional_tax": Decimal("0.0000"),
            "code_wages_full": code_wages_full,
        }

    # Explicit fixed modes only (custom company packages).
    ee = _money(_dec(policy.get("pf_employee_amount")))
    er = _money(_dec(policy.get("pf_employer_amount")))
    total = _money(_dec(policy.get("pf_total_amount")))
    if mode == PfDeductionMode.FIXED_TOTAL.value:
        if total <= 0:
            total = ee + er
        if ee <= 0 and er <= 0:
            ee = total
            er = Decimal("0.0000")
    elif ee + er <= 0 and total > 0:
        ee = total
        er = Decimal("0.0000")

    used = pf_wage_limit_used_compat(
        pf_wage_base, paid, period, period_start=start, period_end=end
    )
    return {
        "pf_employee": ee,
        "pf_employer": er,
        "pf_total": _money(ee + er),
        "pf_wage": used,
        "esi_employee": Decimal("0.0000"),
        "esi_employer": Decimal("0.0000"),
        "professional_tax": Decimal("0.0000"),
        "esi_applies": False,
    }


def compute_net_and_deductions(
    gross: Decimal,
    statutory: dict,
    policy: dict,
    *,
    deduction_adjustments: Decimal,
) -> tuple[Decimal, Decimal, Decimal]:
    """Returns (total_deductions, net_pay, employer_contribution).

    Run-line Net uses ``net_pay_formula`` (India default: gross − EE PF / ESI / PT).
    Month TDS is NOT applied here — ``PayslipService`` folds TDS into slip
    ``total_deductions`` / ``net_pay`` and the PDF Deduction (B) / Net Payable so
    list, API, and PDF share one Tax-inclusive Net for India slips.
    """
    ee = _money(_dec(statutory.get("pf_employee")))
    er = _money(_dec(statutory.get("pf_employer")))
    esi_ee = _money(_dec(statutory.get("esi_employee")))
    pt = _money(_dec(statutory.get("professional_tax")))
    ded_adj = _money(deduction_adjustments)

    formula = policy.get("net_pay_formula") or NetPayFormula.GROSS_MINUS_FIXED_PF_TOTAL.value
    pf_mode = policy.get("pf_mode") or PfDeductionMode.FIXED_SPLIT.value

    if pf_mode in {PfDeductionMode.FIXED_SPLIT.value, PfDeductionMode.FIXED_TOTAL.value}:
        if formula == NetPayFormula.GROSS_MINUS_FIXED_PF_TOTAL.value:
            pf_deduct = _money(ee + er)
            total_deductions = _money(pf_deduct + ded_adj)
            net_pay = _money(gross - total_deductions)
            employer_contribution = er
            return total_deductions, net_pay, employer_contribution

        total_deductions = _money(ee + esi_ee + pt + ded_adj)
        net_pay = _money(gross - total_deductions)
        employer_contribution = _money(er + _dec(statutory.get("esi_employer")))
        return total_deductions, net_pay, employer_contribution

    total_deductions = _money(ee + esi_ee + pt + ded_adj)
    net_pay = _money(gross - total_deductions)
    employer_contribution = _money(er + _dec(statutory.get("esi_employer")))
    return total_deductions, net_pay, employer_contribution
