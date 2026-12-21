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


def test_scenario_a_joining_mid_fy_projection_starts_at_joining():
    """Employee joined 11 Aug 2026 — projection is Aug–Mar, not Apr–Mar, not ×12."""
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
    # Remaining Dec–Mar (4 months) still drives the TDS spreading schedule.
    assert summary["projection"]["balance_months"] == 4
    assert summary["projection"]["earnings"] == ytd + 197_000 * 4
    assert summary["projection"]["start_month"] == "2026-08"
    assert summary["projection"]["months"] == 8  # Aug–Mar
    assert summary["projection_label"] == "August 2026 – March 2027"


def test_june_joiner_projection_starts_june_not_full_fy():
    """Joined June, ₹78,000/month → Jun–Mar = 10 months = ₹7,80,000 (not Apr–Mar)."""
    posted = tuple(
        _month(f"2026-{m:02d}", gross=78_000, net=74_200, deductions=3_800)
        for m in range(6, 12)
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 6, 1),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("78000"),
            recurring_deductions_ex_tds=Decimal("3800"),
        )
    )
    assert summary["ytd"]["earnings"] == 78_000 * 6
    assert summary["projection"]["earnings"] == 780_000  # Jun–Mar, 10 months
    assert summary["projection"]["earnings"] != 78_000 * 12  # not full FY annualised
    assert summary["tax"]["annual_gross"] == 780_000
    assert summary["projection"]["months"] == 10
    assert summary["projection_label"] == "June 2026 – March 2027"
    assert summary["ytd_label"] == "June 2026 – November 2026"


def test_june_joiner_projection_counts_missing_months_from_june():
    """Posting started in Oct — YTD gap-fills Jun–Sep; projection still Jun–Mar."""
    posted = (
        _month("2026-10", gross=78_000, net=74_200, deductions=3_800),
        _month("2026-11", gross=78_000, net=74_200, deductions=3_800),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 6, 1),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("78000"),
            recurring_deductions_ex_tds=Decimal("3800"),
        )
    )
    # YTD = 2 posted + 4 gap months at full recurring earnings + EE deductions.
    assert summary["ytd"]["earnings"] == 78_000 * 6
    # Posted (3800×2) + gap (3800×4) + current-month estimated TDS folded into deductions.
    assert summary["ytd"]["deductions"] == 3_800 * 6 + summary["ytd"]["tds"]
    assert summary["ytd"]["net"] == 74_200 * 2 + (78_000 - 3_800) * 4 - summary["ytd"]["tds"]
    assert summary["ytd"]["months"] == 6
    assert summary["projection"]["missing_months"] == 4  # Jun–Sep
    assert summary["projection"]["earnings"] == 780_000


def test_aug_joiner_nov_only_ytd_gap_fills_aug_sep_oct():
    """Navin-like: join Aug, only Nov posted → YTD includes Aug–Oct at full pay."""
    posted = (
        _month("2026-11", gross=197_000, net=194_000, deductions=3_000, pf=3_000),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("3000"),
        )
    )
    assert summary["projection"]["missing_months"] == 3
    assert summary["ytd"]["earnings"] == 197_000 * 4
    # Gap months add recurring EE deductions (PF); current-month estimated TDS still folds in.
    assert summary["ytd"]["deductions"] == 3_000 + 3_000 * 3 + summary["ytd"]["tds"]
    assert summary["ytd"]["net"] == 194_000 + (197_000 - 3_000) * 3 - summary["ytd"]["tds"]
    assert summary["ytd"]["pf_employee"] == 3_000 * 4
    assert summary["projection"]["earnings"] == 197_000 * 8  # Aug–Mar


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
    # YTD = Nov (LOP-reduced) + Aug–Oct gap at full recurring earn/ded; LOP not subtracted again.
    assert summary["ytd"]["earnings"] == 193_717 + 197_000 * 3
    assert summary["ytd"]["deductions"] == 5_083 + 1_800 * 3 + summary["ytd"]["tds"]
    # Canonical: Net = Earnings − Deductions (B).
    assert summary["ytd"]["net"] == summary["ytd"]["earnings"] - summary["ytd"]["deductions"]
    assert summary["ytd"]["lop"] == 3_283
    assert summary["projection"]["earnings"] == summary["ytd"]["earnings"] + 197_000 * 4
    assert summary["projection"]["earnings"] != summary["ytd"]["earnings"] + 197_000 * 4 - 3_283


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
    # Remaining TDS schedule totals Balance TDS exactly (no ceil×n drift).
    assert summary["projection"]["remaining_tds_total"] == summary["tax"]["balance_tds"]
    assert summary["projection"]["next_month_tds"] >= 0
    if summary["tax"]["balance_tds"] > 0:
        assert (
            summary["projection"]["next_month_tds"] * 4
            >= summary["tax"]["balance_tds"] - 3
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


def test_projection_is_joining_to_fy_end_not_annualised():
    """Projection must not annualise a mid-FY joiner to a full 12 months."""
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
    # Aug–Oct have no slip at all (3 missing), Nov posted, Dec–Mar remaining (4).
    assert summary["projection"]["earnings"] == 193_717 + 197_000 * (4 + 3)
    assert summary["projection"]["earnings"] != 197_000 * 12
    annual = summary["projection"]["earnings"]
    assert summary["tax"]["estimated_annual_tax"] == int(tds_for_the_year(Decimal(annual)))


def _sept_posted():
    return tuple(
        _month(k, gross=196995, net=195195, deductions=1800, pf=1800)
        for k in ("2026-04", "2026-05", "2026-06", "2026-07", "2026-08")
    ) + (_month("2026-09", gross=13133, net=12037, deductions=1096, pf=1096),)


def test_low_pay_month_has_zero_tds_and_defers_balance():
    """Sept slip: net before TDS 12,037 < 20,000 -> this month TDS 0; prior months keep reconstructed TDS."""
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-09",
            fiscal_start_month=4,
            posted=_sept_posted(),
            recurring_earnings=Decimal("196995"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    annual = summary["tax"]["estimated_annual_tax"]
    assert annual > 0
    assert summary["projection"]["month_tds"] == 0
    # Apr–Aug had no Tax line but full pay — reconstruct so YTD does not stay 0.
    assert summary["tax"]["ytd_tds"] > 0
    assert summary["tax"]["balance_tds"] == annual - summary["tax"]["ytd_tds"]
    assert summary["projection"]["carry_forward_shortfall"] == 0
    bal = summary["tax"]["balance_tds"]
    assert summary["projection"]["next_month_tds"] == -(-bal // 6)


def test_month_tds_income_share_when_net_at_or_above_threshold():
    from modules.payroll.domain.payslip_projection_calculator import monthly_tds_by_income_share

    # Full-pay month == balance / (months left + 1).
    tds, shortfall = monthly_tds_by_income_share(
        balance_tax=Decimal("70000"),
        current_month_gross=Decimal("100000"),
        future_gross_pool=Decimal("600000"),
        mandatory_deductions=Decimal("1800"),
    )
    assert tds == Decimal("10000")
    assert shortfall == 0
    # User's demo: June, 25k gross, net before TDS 23,200 >= 20k -> income share.
    demo, demo_short = monthly_tds_by_income_share(
        balance_tax=Decimal("91000"),
        current_month_gross=Decimal("25000"),
        future_gross_pool=Decimal("1350000"),
        mandatory_deductions=Decimal("1800"),
    )
    assert demo == Decimal("1655")
    assert demo_short == 0
    # Exactly 20,000 net is NOT below the threshold.
    edge, _ = monthly_tds_by_income_share(
        balance_tax=Decimal("91000"),
        current_month_gross=Decimal("21800"),
        future_gross_pool=Decimal("1350000"),
        mandatory_deductions=Decimal("1800"),
    )
    assert edge > 0
    # Nothing owed -> nothing deducted.
    assert monthly_tds_by_income_share(
        balance_tax=Decimal("0"),
        current_month_gross=Decimal("25000"),
        future_gross_pool=Decimal("1350000"),
        mandatory_deductions=Decimal("0"),
    ) == (Decimal("0"), Decimal("0"))


def test_low_pay_month_below_20k_is_zero_but_last_month_recovers_balance():
    from modules.payroll.domain.payslip_projection_calculator import monthly_tds_by_income_share

    low, low_short = monthly_tds_by_income_share(
        balance_tax=Decimal("50000"),
        current_month_gross=Decimal("20000"),
        future_gross_pool=Decimal("600000"),
        mandatory_deductions=Decimal("1800"),
    )
    assert (low, low_short) == (Decimal("0"), Decimal("0"))

    # Last month (March): low-pay rule off; whole balance, capped at gross - mandatory.
    march, march_short = monthly_tds_by_income_share(
        balance_tax=Decimal("50000"),
        current_month_gross=Decimal("20000"),
        future_gross_pool=Decimal("0"),
        mandatory_deductions=Decimal("1800"),
        is_last_month=True,
    )
    assert march == Decimal("18200")
    assert march_short == Decimal("31800")

    full_march, full_short = monthly_tds_by_income_share(
        balance_tax=Decimal("39220"),
        current_month_gross=Decimal("196995"),
        future_gross_pool=Decimal("0"),
        mandatory_deductions=Decimal("1800"),
        is_last_month=True,
    )
    assert full_march == Decimal("39220")
    assert full_short == 0


def test_march_recovers_full_balance_on_actual_income():
    """March slip: tax on actual full-year income minus TDS already deducted."""
    months = [f"2026-{m:02d}" for m in range(4, 13)] + ["2027-01", "2027-02"]
    posted = tuple(
        _month(k, gross=196995, net=190000, deductions=1800 + 30000, tds=30000, pf=1800)
        for k in months
    ) + (_month("2027-03", gross=196995, net=195195, deductions=1800, pf=1800),)
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2027-03",
            fiscal_start_month=4,
            posted=posted,
            recurring_earnings=Decimal("196995"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    annual = summary["tax"]["estimated_annual_tax"]
    deducted = 30000 * 11
    assert summary["projection"]["balance_months"] == 0
    assert summary["projection"]["month_tds"] == max(0, annual - deducted)
    assert summary["tax"]["balance_tds"] == 0


def test_tax_label_counts_in_ytd_tds_snapshot():
    """Renamed slip label 'Tax' must roll into YTD TDS (not dropped)."""
    from modules.payroll.domain.payslip_projection_calculator import snapshot_from_payslip_payload

    snap = snapshot_from_payslip_payload(
        month_key="2026-10",
        status="issued",
        gross=Decimal("197000"),
        net=Decimal("175000"),
        total_deductions=Decimal("22000"),
        payslip_json={
            "earnings": [{"label": "Basic", "amount": 120000}],
            "deductions": [
                {"code": "pf_employee", "label": "Employee PF", "amount": 3000},
                {"code": "tds", "label": "Tax", "amount": 19000},
            ],
        },
    )
    assert snap.tds == Decimal("19000")
    assert snap.pf_employee == Decimal("3000")


def test_remaining_tds_equals_balance_no_ceil_drift():
    posted = (
        _month("2026-11", gross=197_000, net=194_000, deductions=3_000, pf=3_000, tds=20_000),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("3000"),
            current_month_tds=Decimal("20000"),
        )
    )
    assert summary["projection"]["remaining_tds_total"] == summary["tax"]["balance_tds"]


def test_projected_pf_capped_after_lop_unscale():
    """LOP-month PF unscale must not project above statutory ₹3,000 post Sep-2026."""
    posted = (
        _month("2026-11", gross=100_000, net=97_500, deductions=2_500, pf=2_500),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-11",
            joining_date=date(2026, 8, 1),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            # Simulated unscaled PF above ceiling (would be wrong without cap).
            recurring_deductions_ex_tds=Decimal("4500"),
        )
    )
    # 4 remaining months × ₹3,000 cap (not × ₹4,500).
    rem = summary["projection"]["deductions"] - summary["ytd"]["deductions"] - summary["tax"]["balance_tds"]
    assert rem == 3000 * 4


def test_vpl5381_aug_dec_ytd_tds_cumulative():
    """FY Aug–Dec 2026: YTD TDS is cumulative across slips, including 'Tax' label months."""
    posted = (
        _month("2026-08", gross=131_333, net=129_533, deductions=1_800, pf=1_800, tds=0),
        _month("2026-09", gross=197_000, net=185_045, deductions=11_955, pf=1_955, tds=10_000),
        _month("2026-10", gross=197_000, net=174_000, deductions=23_000, pf=3_000, tds=20_000),
        _month("2026-11", gross=197_000, net=174_000, deductions=23_000, pf=3_000, tds=20_000),
        _month("2026-12", gross=197_000, net=174_000, deductions=23_000, pf=3_000, tds=20_000),
    )
    summary = compute_fy_summary(
        ProjectionInput(
            current_month="2026-12",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=posted,
            recurring_earnings=Decimal("197000"),
            recurring_deductions_ex_tds=Decimal("3000"),
            current_month_tds=Decimal("20000"),
        )
    )
    # Aug had no Tax line — reconstruct estimates it so it is not dropped from Dec YTD.
    posted_only = 10_000 + 20_000 * 3
    assert summary["ytd"]["tds"] >= posted_only
    assert summary["ytd"]["tds"] > posted_only  # Aug reconstructed > 0
    assert summary["ytd"]["months"] == 5
    assert summary["tax"]["balance_tds"] == max(
        0, summary["tax"]["estimated_annual_tax"] - summary["ytd"]["tds"]
    )
    assert summary["projection"]["remaining_tds_total"] == summary["tax"]["balance_tds"]


def test_aug_estimated_tds_rolls_into_sep_ytd():
    """Aug display Tax must not vanish from Sep YTD when Sep posts Tax."""
    aug = _month("2026-08", gross=66_600, net=64_800, deductions=1_800, pf=1_800, tds=0)
    sep = _month(
        "2026-09",
        gross=222_000,
        net=203_429,
        deductions=18_571,
        pf=1_955,
        tds=16_616,
    )
    aug_only = compute_fy_summary(
        ProjectionInput(
            current_month="2026-08",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=(aug,),
            recurring_earnings=Decimal("222000"),
            recurring_deductions_ex_tds=Decimal("1800"),
        )
    )
    sep_fy = compute_fy_summary(
        ProjectionInput(
            current_month="2026-09",
            joining_date=date(2026, 8, 11),
            tax_regime="new",
            posted=(aug, sep),
            recurring_earnings=Decimal("222000"),
            recurring_deductions_ex_tds=Decimal("1955"),
        )
    )
    aug_tds = aug_only["ytd"]["tds"]
    assert aug_tds > 0
    # Aug had no Tax line — entire YTD TDS is estimated (audit / Form 26AS flag).
    assert aug_only["ytd"]["tds_estimated"] == aug_tds
    assert aug_only["ytd"]["tds_includes_estimated"] is True
    assert aug_only["tax"]["ytd_tds_estimated"] == aug_tds
    assert aug_only["tax"]["ytd_tds_includes_estimated"] is True
    assert sep_fy["ytd"]["tds"] == aug_tds + 16_616
    # Sep still carries Aug's estimated portion for reconciliation labeling.
    assert sep_fy["ytd"]["tds_estimated"] == aug_tds
    assert sep_fy["ytd"]["tds_includes_estimated"] is True
    assert sep_fy["ytd"]["deductions"] == 1_800 + aug_tds + 18_571
    assert sep_fy["ytd"]["net"] == sep_fy["ytd"]["earnings"] - sep_fy["ytd"]["deductions"]


def test_snapshot_recovers_residual_tds_from_totals():
    from modules.payroll.domain.payslip_projection_calculator import snapshot_from_payslip_payload

    snap = snapshot_from_payslip_payload(
        month_key="2026-12",
        status="issued",
        gross=Decimal("207200"),
        net=Decimal("177360"),
        total_deductions=Decimal("29840"),
        payslip_json={
            "earnings": [{"label": "Basic", "amount": 114000}],
            "deductions": [
                {"code": "pf_employee", "label": "Employee PF", "amount": 3000},
            ],
        },
    )
    assert snap.tds == Decimal("26840")
    assert snap.employee_deductions == Decimal("29840")


def test_snapshot_does_not_fold_phantom_lop_into_ytd_deductions():
    """Full-month CTC + low payable days must not invent LOP cash deduction (Navin Aug)."""
    from modules.payroll.domain.payslip_projection_calculator import (
        recurring_from_payslip_json,
        snapshot_from_payslip_payload,
    )

    payload = {
        "earnings": [
            {"label": "Basic", "amount": 40500},
            {"label": "HRA", "amount": 20250},
            {"label": "Special Allowance", "amount": 5850},
        ],
        "deductions": [
            {"code": "pf_employee", "label": "Employee PF", "amount": 1800},
            {"code": "tds", "label": "Tax", "amount": 4780},
        ],
        "attendance": {
            "period_days": 30,
            "payable_days": 9,
            "lop_days": 21,
        },
        "component_breakdown": {
            "monthly_ctc": 68400,
            "structure_employer_contribution": 1800,
            "paid_days": 9,
            "period_days": 30,
        },
        "employer_contribution": 1800,
    }
    snap = snapshot_from_payslip_payload(
        month_key="2026-08",
        status="issued",
        gross=Decimal("66600"),
        net=Decimal("60020"),
        total_deductions=Decimal("6580"),
        payslip_json=payload,
    )
    assert snap.employee_deductions == Decimal("6580")
    assert snap.tds == Decimal("4780")
    assert snap.net == Decimal("60020")
    # Informational LOP only — not folded into employee_deductions.
    assert snap.lop == Decimal("46620")  # 66600/30*21

    recurring, ded_ex_tds, *_rest = recurring_from_payslip_json(payload, Decimal("66600"))
    assert recurring == Decimal("66600")
    assert ded_ex_tds == Decimal("1800")
