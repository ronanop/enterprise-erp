"""Locked payroll policy definitions (Phase 0).

Calculation engines in later phases must read company policy from PayPayrollPolicy
(or these defaults) rather than hard-coded constants.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any, TypedDict

from modules.payroll.domain.enums import (
    LeaveBalanceCreditTiming,
    NetPayFormula,
    PayrollCycleType,
    PayrollPeriodDayDenominator,
    PfDeductionMode,
    PfOnLopMode,
    SalaryProrationMode,
    SandwichOffBecomes,
    SandwichTrigger,
)


class AttendancePayRules(TypedDict, total=False):
    """How attendance statuses affect paid vs LOP days (payroll cycle only)."""

    lop_attendance_statuses: list[str]
    half_lop_attendance_statuses: list[str]
    paid_attendance_statuses: list[str]
    lop_from_unpaid_leave_when_no_attendance_row: bool


DEFAULT_ATTENDANCE_PAY_RULES: AttendancePayRules = {
    "lop_attendance_statuses": ["absent"],
    "half_lop_attendance_statuses": ["half_day"],
    "paid_attendance_statuses": [
        "present",
        "work_from_home",
        "holiday",
        "week_off",
        "on_duty",
        "late",
        "miss_punch",
    ],
    "lop_from_unpaid_leave_when_no_attendance_row": True,
}


def default_company_payroll_policy_fields() -> dict[str, Any]:
    """Excel-aligned statutory package (Vyuha Dec-2026 audit formulas)."""
    return {
        "policy_code": "DEFAULT",
        "policy_name": "Standard monthly payroll (Excel statutory)",
        "status": "active",
        "payroll_cycle_type": PayrollCycleType.DAY_20_TO_20.value,
        "payroll_cycle_start_day": 21,
        "leave_cycle_type": PayrollCycleType.CALENDAR_MONTH.value,
        "leave_balance_credit_timing": LeaveBalanceCreditTiming.AFTER_CALENDAR_MONTH_END.value,
        "salary_proration_mode": SalaryProrationMode.PER_DAY_X_OVER_N.value,
        # Payslip / proration basis: fixed 30 (not calendar 28–31).
        "period_day_denominator": PayrollPeriodDayDenominator.FIXED_30.value,
        "lop_source": "attendance",
        "basic_percent": Decimal("0.6000"),
        "hra_percent_of_basic": Decimal("0.5000"),
        "pf_mode": PfDeductionMode.STATUTORY_PERCENT.value,
        "pf_employee_amount": Decimal("1800.0000"),
        "pf_employer_amount": Decimal("1900.0000"),
        "pf_total_amount": Decimal("3700.0000"),
        "pf_employee_percent": Decimal("0.1200"),
        "pf_employer_percent": Decimal("0.1300"),
        "pf_wage_ceiling": Decimal("25000.0000"),
        "pf_on_lop": PfOnLopMode.PERCENTAGE_OF_PF_WAGE.value,
        "net_pay_formula": NetPayFormula.GROSS_MINUS_EMPLOYEE_PF_ONLY.value,
        "sandwich_enabled": True,
        "sandwich_off_becomes": SandwichOffBecomes.LOP.value,
        "sandwich_triggers": SandwichTrigger.BOTH.value,
        "attendance_rules_json": dict(DEFAULT_ATTENDANCE_PAY_RULES),
        "notes": (
            "Gross X: Basic=60%×X, HRA=50%×Basic, Special=remainder. "
            "Period N = calendar days in cycle. Payable = N − LOP; earned = X×(paid/N). "
            "Employee PF = ROUND(MIN((Basic+Special)×paid/N, ceiling)×12%). "
            "Employer PF+admin = 13% of same PF wage (not deducted from net). "
            "Ceiling 15k before 17-Sep-2026, 25k after (mid-period blend). "
            "Sandwich ON: week-off/holiday between leave or unauthorized absence → LOP."
        ),
    }


def merge_attendance_rules(rules: dict | None) -> AttendancePayRules:
    base: dict[str, Any] = dict(DEFAULT_ATTENDANCE_PAY_RULES)
    if rules:
        base.update(rules)
    return base  # type: ignore[return-value]
