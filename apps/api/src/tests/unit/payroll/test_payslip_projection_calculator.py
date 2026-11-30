"""Scenarios A–F for FY YTD / annual projection / tax summary."""

from datetime import date
from decimal import Decimal

from modules.payroll.domain.payslip_projection_calculator import (
    PostedPayslipMonth,
    ProjectionInput,
    compute_fy_summary,
    months_left_in_fy,
    remaining_month_keys,
    select_ytd_months,
)
from modules.payroll.domain.salary_structure_calculator import tds_for_the_year


def _month(
    key: str,
    *,
    gross: int,
    net: int,
    deductions: int,
    tds: int = 0,
    pf: int = 1800,
    lop: int = 0,
    status: str = "generated",
) -> PostedPayslipMonth:
    return PostedPayslipMonth(
        month_key=key,
        status=status,
        gross=Decimal(gross),
        net=Decimal(net),
        employee_deductions=Decimal(deductions),
        tds=Decimal(tds),
        pf_employee=Decimal(pf),
        professional_tax=Decimal(0),
        lop=Decimal(lop),
    )


def test_months_left_november_is_four():
    assert months_left_in_fy("2026-11", 4) == 4
    assert remaining_month_keys("2026-11", 4) == [
        "2026-12",
        "2027-01",
        "2027-02",
        "2027-03",
    ]


def test_scenario_a_joining_mid_fy_excludes_april_july():
    """Employee joined 11 Aug 2026 — April–July are not invented as earnings."""
    posted = (
        _month("2026-08", gross=131_333, net=129_533, deductions=1_800),
        _month("2026-09", gross=197_000, net=195_200, deductions=1_800),
        _month("2026-10", gross=197_000, net=195_200, deductions=1_800),
        _month("2026-11", gross=193_717, net=191_917, deductions=5_083, lop=3_283),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    ytd = summary["ytd"]["earnings"]
    assert ytd == 131_333 + 197_000 + 197_000 + 193_717
    # Remaining Dec–Mar only (4 months) — not Apr–Jul fill.
    assert summary["projection"]["balance_months"] == 4
    assert summary["projection"]["earnings"] == ytd + 197_000 * 4
    assert summary["projection"]["earnings"] < 197_000 * 12


def test_scenario_b_november_ytd_sums_processed_months_not_current_only():
    posted = (
        _month("2026-08", gross=197_000, net=195_200, deductions=1_800, tds=10_000),
        _month("2026-09", gross=197_000, net=185_200, deductions=11_800, tds=10_000),
        _month("2026-10", gross=197_000, net=185_200, deductions=11_800, tds=10_000),
        _month("2026-11", gross=193_717, net=135_459, deductions=58_258, tds=56_458, lop=3_283),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
            current_month_tds=Decimal("56458"),
        )
    )
    assert summary["ytd"]["earnings"] == 197_000 * 3 + 193_717
    assert summary["ytd"]["months"] == 4
    assert summary["ytd"]["tds"] == 10_000 * 3 + 56_458
    assert summary["ytd"]["earnings"] != 193_717


def test_scenario_c_lop_counted_once_in_projection():
    posted = (
        _month("2026-11", gross=193_717, net=191_917, deductions=5_083, lop=3_283, pf=1_800),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    # YTD uses LOP-reduced gross; remaining months use full recurring — no second LOP subtract.
    assert summary["ytd"]["earnings"] == 193_717
    assert summary["ytd"]["lop"] == 3_283
    assert summary["projection"]["earnings"] == 193_717 + 197_000 * 4
    assert summary["projection"]["earnings"] != 193_717 + 197_000 * 4 - 3_283


def test_scenario_d_tds_balance_and_remaining_schedule():
    posted = (
        _month("2026-11", gross=193_717, net=191_917, deductions=1_800, pf=1_800),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    annual = summary["projection"]["earnings"]
    assert summary["tax"]["estimated_annual_tax"] == int(tds_for_the_year(Decimal(annual)))
    assert summary["tax"]["balance_tds"] == max(
        0, summary["tax"]["estimated_annual_tax"] - summary["tax"]["ytd_tds"]
    )
    assert summary["projection"]["balance_months"] == 4
    assert len(summary["projection"]["next_months"]) == 4
    assert summary["projection"]["remaining_tds_total"] == (
        summary["projection"]["next_month_tds"] * 4
    )


def test_scenario_e_historical_salary_preserved():
    """Prior months keep saved gross; future uses current recurring structure."""
    posted = (
        _month("2026-08", gross=100_000, net=98_200, deductions=1_800),
        _month("2026-09", gross=100_000, net=98_200, deductions=1_800),
        _month("2026-10", gross=100_000, net=98_200, deductions=1_800),
        _month("2026-11", gross=193_717, net=191_917, deductions=1_800),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 1),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    assert summary["ytd"]["earnings"] == 100_000 * 3 + 193_717
    assert summary["projection"]["earnings"] == summary["ytd"]["earnings"] + 197_000 * 4


def test_scenario_f_draft_and_void_excluded_from_ytd():
    posted = (
        _month("2026-08", gross=197_000, net=195_200, deductions=1_800, status="generated"),
        _month("2026-09", gross=197_000, net=195_200, deductions=1_800, status="void"),
        _month("2026-10", gross=197_000, net=195_200, deductions=1_800, status="draft"),
        _month("2026-11", gross=193_717, net=191_917, deductions=1_800, status="issued"),
    )
    pool = select_ytd_months(
        posted,
        current_month="2026-11",
        fiscal_start_month=4,
        joining_date=date(2026, 8, 11),
    )
    assert [row.month_key for row in pool] == ["2026-08", "2026-11"]
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    assert summary["ytd"]["earnings"] == 197_000 + 193_717
    assert summary["ytd"]["months"] == 2


def test_does_not_hardcode_previous_wrong_projection():
    """Regression: must not reproduce the buggy 23,60,717 / 2,82,286 path."""
    posted = (
        _month("2026-11", gross=193_717, net=191_917, deductions=1_800),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    assert summary["projection"]["earnings"] != 2_360_717
    assert summary["tax"]["estimated_annual_tax"] != 282_286
    assert summary["projection"]["earnings"] == 193_717 + 197_000 * 4
