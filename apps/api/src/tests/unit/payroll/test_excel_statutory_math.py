"""FY 2026-27 statutory math — Vyuha Dec audit + guide."""

from datetime import date
from decimal import Decimal

from modules.payroll.domain.excel_statutory_math import (
    calculate_esi,
    calculate_pf,
    compute_code_wages_sec2_88,
    earned_salary,
    employer_pf_amount,
    employee_pf_amount,
    pf_wage_limit_used,
    round_tax_nearest_10,
)


def test_code_wages_default_structure_no_addback():
    code, addback = compute_code_wages_sec2_88(
        basic=Decimal("18000"),
        special=Decimal("3000"),
        excluded_allowances=Decimal("9000"),  # HRA
    )
    # base 21000, total rem 30000, 50% of 30000=15000, exclusions 9000 < 15000 → addback 0
    assert addback == Decimal("0")
    assert code == Decimal("21000")


def test_dec_anil_lop_1_5_of_31():
    used = pf_wage_limit_used(
        Decimal("21000"),
        date(2026, 12, 1),
        date(2026, 12, 31),
        Decimal("29.5"),
    )
    assert round(used, 2) == Decimal("19983.87096774193548387096774") or abs(
        float(used) - 19983.87
    ) < 0.02
    pf = calculate_pf(Decimal("21000"), date(2026, 12, 1), date(2026, 12, 31), Decimal("29.5"))
    assert pf.ee_pf == Decimal("2398")
    assert pf.er_total_excel_13pct == Decimal("2598")
    assert earned_salary(30000, Decimal("29.5"), 31) == Decimal("28548.39")


def test_navin_ceiling_caps_at_25000():
    pf = calculate_pf(Decimal("137000"), date(2026, 12, 1), date(2026, 12, 31), Decimal("29.5"))
    assert pf.ee_pf == Decimal("3000")
    assert pf.er_total_excel_13pct == Decimal("3250")
    assert pf.er_eps == Decimal("2083")  # 25000 * 8.33%
    assert pf.er_epf == Decimal("917")  # 3000 - 2083


def test_kapil_one_lop_day():
    pf = calculate_pf(Decimal("17500"), date(2026, 12, 1), date(2026, 12, 31), Decimal("30"))
    assert pf.ee_pf == Decimal("2032")
    assert pf.er_total_excel_13pct == Decimal("2202")


def test_old_ceiling_before_sep_17():
    pf = calculate_pf(Decimal("21000"), date(2026, 8, 1), date(2026, 8, 31), Decimal("31"))
    assert pf.ee_pf == Decimal("1800")
    assert employer_pf_amount(15000) == Decimal("1950")


def test_sep_2026_ceiling_blend():
    used = pf_wage_limit_used(
        Decimal("21000"),
        date(2026, 9, 1),
        date(2026, 9, 30),
        Decimal("30"),
    )
    assert abs(float(used) - 17800) < 0.02
    assert employee_pf_amount(used) == Decimal("2136")


def test_sep_2026_cycle_span_21_to_20_boundary():
    """Payroll cycle 21 Aug–20 Sep 2026 spans PF ceiling change on 2026-09-17."""
    cycle_start, cycle_end = date(2026, 8, 21), date(2026, 9, 20)
    cal_start, cal_end = date(2026, 9, 1), date(2026, 9, 30)
    wage = Decimal("137000")
    paid = Decimal("30")
    cycle_pf = calculate_pf(wage, cycle_start, cycle_end, paid)
    cal_pf = calculate_pf(wage, cal_start, cal_end, paid)
    # Cycle vs calendar month must not silently reuse Sep 1–30 for a 21→20 period.
    assert cycle_pf.ee_pf != cal_pf.ee_pf or cycle_pf.er_total_excel_13pct != cal_pf.er_total_excel_13pct
    # EE 12% and ER 13% share the same capped wage base for the cycle.
    assert cycle_pf.ee_pf == employee_pf_amount(cycle_pf.epf_wage)
    assert cycle_pf.er_total_excel_13pct == employer_pf_amount(cycle_pf.epf_wage)
    # Post-change days exist inside the cycle (17–20 Sep).
    assert cycle_pf.ee_pf > Decimal("1800")
    assert cycle_pf.ee_pf < Decimal("3000")


def test_esi_not_applicable_above_ceiling():
    esi = calculate_esi(
        full_month_code_wages=Decimal("25000"),
        earned_code_wages=Decimal("25000"),
        paid_days=Decimal("30"),
    )
    assert esi.is_applicable is False
    assert esi.ee_esi == Decimal("0")


def test_tax_round_nearest_10():
    assert round_tax_nearest_10(Decimal("97855")) == Decimal("97860")
    assert round_tax_nearest_10(107819.4) == Decimal("107820")
