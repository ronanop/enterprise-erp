"""Salary-month key for a payslip (PAY-YYYY-MM / period end)."""

from __future__ import annotations

import re
from typing import Any


def month_key_for_payslip(row: Any, period_row: Any | None = None) -> str:
    meta = row.payslip_json if isinstance(getattr(row, "payslip_json", None), dict) else {}
    period_meta = meta.get("period") if isinstance(meta.get("period"), dict) else {}
    coded = re.match(r"^PAY-(\d{4})-(\d{2})$", str(period_meta.get("code") or ""))
    if coded:
        return f"{coded.group(1)}-{coded.group(2)}"
    if period_row is not None and getattr(period_row, "payroll_year", None) and getattr(
        period_row, "payroll_month", None
    ):
        return f"{period_row.payroll_year}-{int(period_row.payroll_month):02d}"
    end = str(period_meta.get("end") or "")[:7]
    if len(end) == 7 and end[4] == "-":
        return end
    start = str(period_meta.get("start") or "")[:7]
    if len(start) == 7 and start[4] == "-":
        return start
    return ""
