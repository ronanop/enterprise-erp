"""Cycle-cut report: one payload for the 21st snapshot and month-end close."""

from __future__ import annotations

import re
from datetime import date
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.repository.cycle_cut_report_repository import CycleCutReportRepository
from modules.hr.service.hr_scope_validator import HrScopeValidator

_DEMO_EMP_CODE_RE = re.compile(
    r"^(EMP-\d{3}|EMP-T\d{2}|EMP-ESS-\d+|EMP-E\d{2}|EMP-O\d{2}|MGR-ENG|MGR-SAL)$",
    re.IGNORECASE,
)
_PRESENT = {"present", "late", "work_from_home", "early_exit"}
_ABSENT = {"absent", "missed_punch", "miss_punch"}


def _status_bucket(status: str) -> str:
    value = (status or "").lower()
    if value in {"approved", "manager_approved"}:
        return "approved"
    if value in {"rejected", "cancelled"}:
        return "rejected"
    if value in {"draft", "submitted", "pending"}:
        return "pending"
    return "other"


def _display_status(api_status: str, notes: str | None) -> str:
    raw = (api_status or "present").lower()
    if raw == "week_off":
        return "weekend"
    if raw == "miss_punch":
        return "missed_punch"
    if raw == "absent" and notes and re.search(r"leave", notes, re.IGNORECASE):
        return "leave"
    return raw


def _tags_from_skills(skills: object) -> list[str]:
    if not isinstance(skills, dict):
        return []
    raw = skills.get("tags")
    values: list[str] = []
    if isinstance(raw, list):
        values = [str(item) for item in raw]
    elif isinstance(raw, str) and raw.strip():
        values = [raw]
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        tag = item.strip().lower()
        if tag and tag not in seen:
            seen.add(tag)
            out.append(tag)
    return out


def _empty_row(employee_id: str, code: str, name: str, department: str, tags: list[str]) -> dict:
    return {
        "employee_id": employee_id,
        "employee_code": code or "—",
        "employee_name": name or code or employee_id,
        "department": department or "—",
        "tags": tags,
        "opening_leave_bal": 0.0,
        "closing_leave_bal": 0.0,
        "leave_applied": 0,
        "leave_applied_days": 0.0,
        "leave_approved": 0,
        "leave_approved_days": 0.0,
        "leave_rejected": 0,
        "leave_pending": 0,
        "leave_pending_days": 0.0,
        "regularization_applied": 0,
        "regularization_approved": 0,
        "regularization_rejected": 0,
        "regularization_pending": 0,
        "present": 0,
        "half": 0,
        "od": 0,
        "leave_days": 0,
        "absent": 0,
        "payable_like": 0.0,
    }


class CycleCutReportService:
    def __init__(self, db: Session) -> None:
        self._repo = CycleCutReportRepository(db)
        self._scope = HrScopeValidator(db)

    def build(
        self,
        ctx: TenantContext,
        *,
        date_from: date,
        date_to: date,
        company_id: UUID | None = None,
    ) -> dict:
        if date_from > date_to:
            raise ValidationException("date_from must be on or before date_to")
        cid = self._scope.resolve_company_id(ctx, company_id)
        employees = [
            emp
            for emp in self._repo.list_employees(ctx, cid)
            if not _DEMO_EMP_CODE_RE.match(str(emp.employee_code or "").strip())
        ]
        dept_names = self._repo.department_names(
            {emp.department_id for emp in employees if emp.department_id}
        )
        skills = self._repo.profile_skills(ctx, cid)
        rows: dict[str, dict] = {}
        for emp in employees:
            code = str(emp.employee_code or "")
            if emp.is_deleted and "-DEL-" in code:
                code = code.split("-DEL-", 1)[0]
            name = f"{(emp.first_name or '').strip()} {(emp.last_name or '').strip()}".strip()
            dept = dept_names.get(emp.department_id) or "—"
            rows[str(emp.id)] = _empty_row(
                str(emp.id),
                code,
                name,
                dept,
                _tags_from_skills(skills.get(emp.id)),
            )

        for employee_id, status, notes in self._repo.attendance_marks(ctx, cid, date_from, date_to):
            row = rows.get(str(employee_id))
            if row is None:
                continue
            display = _display_status(str(status or ""), notes)
            if display in _PRESENT:
                row["present"] += 1
            elif display == "half_day":
                row["half"] += 1
            elif display == "on_duty":
                row["od"] += 1
            elif display == "leave":
                row["leave_days"] += 1
            elif display in _ABSENT:
                row["absent"] += 1

        for req in self._repo.leave_requests(ctx, cid, date_from, date_to):
            row = rows.get(str(req.employee_id))
            if row is None:
                continue
            days = float(req.days_count or 0)
            row["leave_applied"] += 1
            row["leave_applied_days"] += days
            bucket = _status_bucket(str(req.status or ""))
            if bucket == "approved":
                row["leave_approved"] += 1
                row["leave_approved_days"] += days
            elif bucket == "rejected":
                row["leave_rejected"] += 1
            elif bucket == "pending":
                row["leave_pending"] += 1
                row["leave_pending_days"] += days

        for bal in self._repo.leave_balances(ctx, cid):
            row = rows.get(str(bal.employee_id))
            if row is None:
                continue
            opening = float(bal.opening_balance or 0)
            accrued = float(bal.accrued or 0)
            row["closing_leave_bal"] += float(bal.closing_balance or 0)
            row["opening_leave_bal"] += opening + accrued

        od_from_attendance = {emp_id for emp_id, row in rows.items() if row["od"] > 0}
        for duty in self._repo.on_duty(ctx, cid, date_from, date_to):
            emp_id = str(duty.employee_id)
            row = rows.get(emp_id)
            if row is None or emp_id in od_from_attendance:
                continue
            if _status_bucket(str(duty.status or "")) == "approved":
                row["od"] += 1

        for corr in self._repo.corrections(ctx, cid, date_from, date_to):
            row = rows.get(str(corr.employee_id))
            if row is None:
                continue
            row["regularization_applied"] += 1
            bucket = _status_bucket(str(corr.status or ""))
            if bucket == "approved":
                row["regularization_approved"] += 1
            elif bucket == "rejected":
                row["regularization_rejected"] += 1
            elif bucket == "pending":
                row["regularization_pending"] += 1

        out = []
        for row in rows.values():
            row["opening_leave_bal"] = round(row["opening_leave_bal"] * 10) / 10
            row["closing_leave_bal"] = round(row["closing_leave_bal"] * 10) / 10
            row["leave_applied_days"] = round(row["leave_applied_days"] * 10) / 10
            row["leave_approved_days"] = round(row["leave_approved_days"] * 10) / 10
            row["leave_pending_days"] = round(row["leave_pending_days"] * 10) / 10
            row["payable_like"] = round((row["present"] + row["half"] * 0.5 + row["leave_days"]) * 10) / 10
            out.append(row)
        out.sort(key=lambda item: str(item["employee_name"]).lower())
        return {"rows": out}
