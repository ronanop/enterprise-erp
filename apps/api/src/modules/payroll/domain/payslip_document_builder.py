"""Build concise payslip JSON + plain-text export (Phase 5)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any


def _f(value) -> float:
    return float(Decimal(str(value or 0)))


def _earning_rows(bd: dict, gross: float) -> list[dict[str, Any]]:
    """List posted components. Variable pay is a separate line only when it is not already inside the split."""
    rows: list[dict[str, Any]] = [
        {"code": "basic", "label": "Basic", "amount": _f(bd.get("basic"))},
        {"code": "hra", "label": "HRA", "amount": _f(bd.get("hra"))},
        {"code": "special", "label": "Special Allowance", "amount": _f(bd.get("special_allowance"))},
    ]
    telephone = _f(bd.get("telephone_allowance"))
    if telephone > 0:
        rows.append({"code": "telephone", "label": "Telephone Allowance", "amount": telephone})
    room = gross - sum(row["amount"] for row in rows)
    for code, label, key in (
        ("ot", "Overtime", "overtime_pay"),
        ("bonus", "Bonus", "bonus"),
        ("arrears", "Arrears", "arrears"),
        ("incentive", "Performance Incentive", "incentives"),
    ):
        amount = _f(bd.get(key))
        if amount > 0 and room + 0.05 >= amount:
            rows.append({"code": code, "label": label, "amount": amount})
            room -= amount
    return rows


def _inr(value) -> str:
    n = Decimal(str(value or 0)).quantize(Decimal("0.01"))
    return f"₹{n:,.2f}"


def build_payslip_document(
    *,
    period_code: str,
    period_name: str,
    period_start: date,
    period_end: date,
    employee_id: str,
    employee_code: str | None,
    employee_name: str | None,
    payroll_run_id: str,
    payroll_run_line_id: str,
    paid_days: Decimal | float,
    period_days: Decimal | float,
    lop_days: Decimal | float,
    leave_days: Decimal | float,
    gross_earnings: Decimal | float,
    total_deductions: Decimal | float,
    net_pay: Decimal | float,
    employer_contribution: Decimal | float,
    component_breakdown: dict | None,
    day_summary: dict | None,
    tds_amount: Decimal | float | None = None,
) -> dict[str, Any]:
    bd = component_breakdown or {}
    day = day_summary or bd.get("day_summary") or {}
    counts = day.get("counts") if isinstance(day, dict) else {}

    earnings = _earning_rows(bd, _f(gross_earnings or bd.get("gross")))

    # Employee-facing slip: show employee PF only (no employer PF / PF total break-up).
    deductions = [
        {"code": "pf_employee", "label": "Employee PF", "amount": _f(bd.get("pf_employee"))},
    ]
    if _f(bd.get("esi_employee")) > 0:
        deductions.append({"code": "esi", "label": "ESI", "amount": _f(bd.get("esi_employee"))})
    if _f(bd.get("professional_tax")) > 0:
        deductions.append({"code": "pt", "label": "Professional Tax", "amount": _f(bd.get("professional_tax"))})
    tds = _f(tds_amount if tds_amount is not None else bd.get("tds"))
    if tds > 0:
        deductions.append({"code": "tds", "label": "Income Tax (TDS)", "amount": tds})
    if _f(bd.get("deduction_adjustments")) > 0:
        deductions.append(
            {
                "code": "adj",
                "label": "Other Deductions",
                "amount": _f(bd.get("deduction_adjustments")),
            }
        )

    paid = _f(paid_days or bd.get("paid_days"))
    period_n = _f(period_days or bd.get("period_days"))
    lop_n = _f(lop_days)
    # Surface LOP as its own deduction row for YTD / projection (earnings stay prorated).
    if lop_n > 0 and paid > 0 and period_n > paid:
        gross_f = _f(gross_earnings or bd.get("gross"))
        # Reconstruct full-month gross from payable factor, then LOP = full − paid gross.
        factor = paid / period_n if period_n > 0 else 1.0
        if factor > 0 and factor < 0.999:
            full_gross = gross_f / factor
            lop_amount = max(0.0, round(full_gross - gross_f, 2))
            if lop_amount > 0:
                deductions.append(
                    {"code": "lop", "label": "LOP Deduction", "amount": lop_amount}
                )
    attendance = {
        "period_days": period_n,
        "paid_days": paid,
        "payable_days": paid,
        "lop_days": lop_n,
        "leave_days": _f(leave_days),
        "scheduled_working": _f(counts.get("scheduled_working") if counts else 0),
        "paid_leave": _f(counts.get("paid_leave") if counts else 0),
        "unpaid_leave": _f(counts.get("unpaid_leave") if counts else 0),
        # Present = attendance punches only — never invent from payable days.
        "present": _f(counts.get("present") if counts else 0),
        "absent": _f(counts.get("absent") if counts else 0),
        "half_day": _f(counts.get("half_day") if counts else 0),
        "week_off": _f(counts.get("week_off") if counts else 0),
        "holiday": _f(counts.get("holiday") if counts else 0),
        "sandwich_lop": _f(counts.get("sandwich_lop") if counts else 0),
    }
    attendance["late_count"] = _f(counts.get("late") if counts else 0)
    attendance["half_day"] = _f(counts.get("half_day") if counts else 0)
    attendance["sandwich_lop"] = _f(counts.get("sandwich_lop") if counts else 0)

    doc: dict[str, Any] = {
        "version": 1,
        "period": {
            "code": period_code,
            "name": period_name,
            "start": period_start.isoformat(),
            "end": period_end.isoformat(),
        },
        "employee": {
            "id": employee_id,
            "code": employee_code,
            "name": employee_name,
        },
        "payroll_run_id": payroll_run_id,
        "payroll_run_line_id": payroll_run_line_id,
        "attendance": attendance,
        "earnings": earnings,
        "deductions": deductions,
        "summary": {
            "gross": _f(gross_earnings or bd.get("gross")),
            "total_deductions": _f(total_deductions),
            "net_pay": _f(net_pay),
            "employer_contribution": _f(employer_contribution),
            "net_pay_formula": bd.get("net_pay_formula"),
            "pf_mode": bd.get("pf_mode"),
        },
        "component_breakdown": bd,
    }
    doc["export_text"] = format_payslip_text(doc)
    return doc


def format_payslip_text(doc: dict[str, Any]) -> str:
    period = doc.get("period") or {}
    emp = doc.get("employee") or {}
    att = doc.get("attendance") or {}
    summary = doc.get("summary") or {}
    lines = [
        "=" * 42,
        "           EMPLOYEE PAYSLIP",
        "=" * 42,
        f"Period:   {period.get('name') or period.get('code')}",
        f"Dates:    {period.get('start')} to {period.get('end')}",
        f"Employee: {emp.get('name') or '-'} ({emp.get('code') or emp.get('id')})",
        "-" * 42,
        "ATTENDANCE (payroll cycle)",
        f"  Period days       {att.get('period_days', 30)}",
        f"  Payable days      {att.get('payable_days', att.get('paid_days', 0))}",
        f"  Scheduled working {att.get('scheduled_working', 0)}",
        f"  Present           {att.get('present', 0)}",
        f"  Absent            {att.get('absent', 0)}",
        f"  Half day          {att.get('half_day', 0)}",
        f"  Paid leave        {att.get('paid_leave', 0)}",
        f"  Unpaid leave      {att.get('unpaid_leave', 0)}",
        f"  LOP days          {att.get('lop_days', 0)}",
        f"  Sandwich LOP      {att.get('sandwich_lop', 0)}",
        f"  Weekly off        {att.get('week_off', 0)}",
        f"  Holiday           {att.get('holiday', 0)}",
        f"  Late count        {att.get('late_count', 0)}",
        "-" * 42,
        "EARNINGS",
    ]
    for row in doc.get("earnings") or []:
        lines.append(f"  {str(row.get('label', '')).ljust(22)} {_inr(row.get('amount'))}")
    lines.append(f"  {'Gross'.ljust(22)} {_inr(summary.get('gross'))}")
    lines.extend(["-" * 42, "DEDUCTIONS"])
    for row in doc.get("deductions") or []:
        lines.append(f"  {str(row.get('label', '')).ljust(22)} {_inr(row.get('amount'))}")
    lines.append(f"  {'Total Deductions'.ljust(22)} {_inr(summary.get('total_deductions'))}")
    lines.extend(
        [
            "-" * 42,
            f"  {'NET PAY'.ljust(22)} {_inr(summary.get('net_pay'))}",
            "-" * 42,
            f"  Employer Contribution {_inr(summary.get('employer_contribution'))}",
            "=" * 42,
        ]
    )
    return "\n".join(lines)
