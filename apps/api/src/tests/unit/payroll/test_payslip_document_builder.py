from datetime import date
from decimal import Decimal

from modules.payroll.domain.payslip_document_builder import build_payslip_document, format_payslip_text


def test_payslip_document_and_text():
    doc = build_payslip_document(
        period_code="PAY-2026-02",
        period_name="Payroll Feb 2026",
        period_start=date(2026, 1, 20),
        period_end=date(2026, 2, 19),
        employee_id="emp-1",
        employee_code="E001",
        employee_name="Test User",
        payroll_run_id="run-1",
        payroll_run_line_id="line-1",
        paid_days=Decimal("30"),
        period_days=Decimal("30"),
        lop_days=Decimal("0"),
        leave_days=Decimal("2"),
        gross_earnings=Decimal("30000"),
        total_deductions=Decimal("1800"),
        net_pay=Decimal("28200"),
        employer_contribution=Decimal("1900"),
        component_breakdown={
            "basic": 18000,
            "hra": 9000,
            "special_allowance": 3000,
            "pf_employee": 1800,
            "pf_employer": 1900,
            "pf_total": 3700,
            "gross": 30000,
            "net_pay_formula": "gross_minus_employee_pf_only",
        },
        day_summary={
            "counts": {
                "scheduled_working": 22,
                "week_off": 8,
                "holiday": 0,
                "present": 22,
                "paid_leave": 2,
                "lop": 0,
            }
        },
    )
    assert doc["attendance"]["payable_days"] == 30.0
    assert doc["attendance"]["period_days"] == 30.0
    assert doc["attendance"]["total_working_days"] == 22.0
    assert doc["attendance"]["present"] == 22.0
    assert doc["attendance"]["net_payable_days"] == 30.0
    assert doc["attendance"]["late_count"] == 0.0
    assert doc["summary"]["net_pay"] == 28200.0
    deduction_codes = [row["code"] for row in doc["deductions"]]
    assert deduction_codes == ["pf_employee"]
    assert "Employer PF" not in doc["export_text"]
    assert "Employee PF" in doc["export_text"]
    assert "Employer Contribution" in doc["export_text"]
    assert "Net payable days" in doc["export_text"]
    assert "NET PAY" in doc["export_text"]
    assert "₹28,200.00" in doc["export_text"]
    assert format_payslip_text(doc) == doc["export_text"]


def test_payslip_persists_tds_and_present_fallback_without_punches():
    doc = build_payslip_document(
        period_code="PAY-2026-12",
        period_name="Payroll Dec 2026",
        period_start=date(2026, 12, 1),
        period_end=date(2026, 12, 31),
        employee_id="emp-1",
        employee_code="VPL5381",
        employee_name="Navin",
        payroll_run_id="run-1",
        payroll_run_line_id="line-1",
        paid_days=Decimal("30"),
        period_days=Decimal("30"),
        lop_days=Decimal("0"),
        leave_days=Decimal("0"),
        gross_earnings=Decimal("197000"),
        total_deductions=Decimal("23505"),
        net_pay=Decimal("173495"),
        employer_contribution=Decimal("3000"),
        component_breakdown={
            "basic": 120000,
            "hra": 60000,
            "special_allowance": 17000,
            "pf_employee": 3000,
            "gross": 197000,
        },
        day_summary={"counts": {"present": 0, "scheduled_working": 22}},
        tds_amount=Decimal("20505"),
    )
    codes = [row["code"] for row in doc["deductions"]]
    assert codes == ["pf_employee", "tds"]
    # Present stays 0 when no punches — do not invent from payable days.
    assert doc["attendance"]["present"] == 0.0
    assert doc["attendance"]["payable_days"] == 30.0
    assert "Income Tax (TDS)" in doc["export_text"]
    assert doc["summary"]["net_pay"] == 173495.0


def test_variable_pay_is_not_listed_twice_when_already_inside_the_split():
    doc = build_payslip_document(
        period_code="PAY-2026-02",
        period_name="Payroll Feb 2026",
        period_start=date(2026, 1, 20),
        period_end=date(2026, 2, 19),
        employee_id="emp-1",
        employee_code="E001",
        employee_name="Test User",
        payroll_run_id="run-1",
        payroll_run_line_id="line-1",
        paid_days=Decimal("30"),
        period_days=Decimal("30"),
        lop_days=Decimal("0"),
        leave_days=Decimal("0"),
        gross_earnings=Decimal("30000"),
        total_deductions=Decimal("1800"),
        net_pay=Decimal("28200"),
        employer_contribution=Decimal("1900"),
        component_breakdown={
            "basic": 18000,
            "hra": 9000,
            "special_allowance": 3000,
            "bonus": 5000,
            "gross": 30000,
        },
        day_summary={"counts": {"late": 1, "present": 20, "scheduled_working": 22}},
    )
    labels = [row["label"] for row in doc["earnings"]]
    assert "Bonus" not in labels
    assert doc["attendance"]["late_count"] == 1.0


def test_attendance_half_day_present_and_lop_and_fixed_30_basis():
    """November calendar has 31 days; slip pay basis stays 30; half-day = 0.5 present + 0.5 LOP."""
    doc = build_payslip_document(
        period_code="PAY-2026-11",
        period_name="Payroll Nov 2026",
        period_start=date(2026, 11, 1),
        period_end=date(2026, 11, 30),
        employee_id="emp-1",
        employee_code="E001",
        employee_name="Test User",
        payroll_run_id="run-1",
        payroll_run_line_id="line-1",
        paid_days=Decimal("21.5"),
        period_days=Decimal("31"),  # calendar length ignored for slip period_days
        lop_days=Decimal("0.5"),
        leave_days=Decimal("0"),
        gross_earnings=Decimal("30000"),
        total_deductions=Decimal("1800"),
        net_pay=Decimal("28200"),
        employer_contribution=Decimal("1900"),
        component_breakdown={
            "basic": 18000,
            "hra": 9000,
            "special_allowance": 3000,
            "pf_employee": 1800,
            "gross": 30000,
        },
        day_summary={
            "counts": {
                "scheduled_working": 22,
                "present": 21,
                "half_day": 1,
                "absent": 0,
                "unpaid_leave": 0,
                "paid_leave": 0,
                "week_off": 8,
                "holiday": 0,
                "late": 2,
            }
        },
    )
    att = doc["attendance"]
    assert att["period_days"] == 30.0
    assert att["total_working_days"] == 22.0
    assert att["present"] == 21.5
    assert att["present_full"] == 21.0
    assert att["half_day"] == 1.0
    assert att["lop_days"] == 0.5
    assert att["late_count"] == 2.0
    assert att["net_payable_days"] == 21.5
    assert "Paid leave" not in doc["export_text"]
    assert "Unpaid leave" not in doc["export_text"]
    # LOP days stay on attendance; never a Deduction (B) line.
    assert not any(row.get("code") == "lop" for row in doc["deductions"])
    assert "LOP Deduction" not in doc["export_text"]


def test_variable_pay_is_listed_when_it_is_outside_the_split():
    doc = build_payslip_document(
        period_code="PAY-2026-02",
        period_name="Payroll Feb 2026",
        period_start=date(2026, 1, 20),
        period_end=date(2026, 2, 19),
        employee_id="emp-1",
        employee_code="E001",
        employee_name="Test User",
        payroll_run_id="run-1",
        payroll_run_line_id="line-1",
        paid_days=Decimal("30"),
        period_days=Decimal("30"),
        lop_days=Decimal("0"),
        leave_days=Decimal("0"),
        gross_earnings=Decimal("35000"),
        total_deductions=Decimal("1800"),
        net_pay=Decimal("33200"),
        employer_contribution=Decimal("1900"),
        component_breakdown={
            "basic": 18000,
            "hra": 9000,
            "special_allowance": 3000,
            "bonus": 5000,
            "gross": 35000,
        },
        day_summary=None,
    )
    bonus = next(row for row in doc["earnings"] if row["label"] == "Bonus")
    assert bonus["amount"] == 5000.0
