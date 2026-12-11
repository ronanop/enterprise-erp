"""Management report aggregations for Attendance / OT / Leave dashboards."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.attendance import HrAttendance
from modules.hr.models.leave_balance import HrLeaveBalance
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.leave_type import HrLeaveType
from modules.hr.models.ot_allotment import HrOtAllotment
from modules.hr.service.hr_scope_validator import HrScopeValidator
from modules.master_data.published import EmployeeRead


def _f(n: Decimal | float | int | None) -> float:
    try:
        return float(n or 0)
    except (TypeError, ValueError):
        return 0.0


def _top(counter: dict[str, float], limit: int = 8) -> list[dict]:
    items = sorted(counter.items(), key=lambda x: x[1], reverse=True)[:limit]
    return [{"label": k or "Unassigned", "value": round(v, 1)} for k, v in items]


class ManagementReportService:
    def __init__(self, db: Session) -> None:
        self.db = db
        self.scope = HrScopeValidator(db)

    def _company_id(self, ctx: TenantContext, company_id: UUID | None) -> UUID:
        return self.scope.resolve_write_company_id(ctx, company_id)

    def attendance_dashboard(
        self,
        ctx: TenantContext,
        *,
        date_from: date | None = None,
        date_to: date | None = None,
        company_id: UUID | None = None,
        department_id: UUID | None = None,
        branch_id: UUID | None = None,
        employee_id: UUID | None = None,
    ) -> dict:
        cid = self._company_id(ctx, company_id)
        today = date.today()
        date_from = date_from or today.replace(day=1)
        date_to = date_to or today

        q = select(HrAttendance).where(
            HrAttendance.tenant_id == ctx.tenant_id,
            HrAttendance.company_id == cid,
            HrAttendance.is_deleted.is_(False),
            HrAttendance.attendance_date >= date_from,
            HrAttendance.attendance_date <= date_to,
        )
        if employee_id:
            q = q.where(HrAttendance.employee_id == employee_id)
        if branch_id:
            q = q.where(HrAttendance.branch_id == branch_id)

        rows = list(self.db.scalars(q).all())

        # Optional department filter via employee master
        if department_id:
            emp_ids = {
                e.id
                for e in self.db.scalars(
                    select(EmployeeRead).where(
                        EmployeeRead.tenant_id == ctx.tenant_id,
                        EmployeeRead.department_id == department_id,
                        EmployeeRead.is_deleted.is_(False),
                    )
                ).all()
            }
            rows = [r for r in rows if r.employee_id in emp_ids]

        present_set = {"present", "late", "on_duty"}
        present = sum(1 for r in rows if r.attendance_status in present_set)
        absent = sum(1 for r in rows if r.attendance_status == "absent")
        # leave status may be named differently in DB
        on_leave = sum(1 for r in rows if r.attendance_status in {"leave", "on_leave"})
        wfh = sum(1 for r in rows if r.attendance_status == "work_from_home")
        late = sum(
            1
            for r in rows
            if r.attendance_status == "late" or (r.late_minutes or 0) > 0
        )
        early = sum(1 for r in rows if (r.early_leave_minutes or 0) > 0)
        missing = sum(1 for r in rows if r.attendance_status in {"miss_punch", "missed_punch"})
        denom = present + absent + on_leave + wfh
        pct = round((present / denom) * 100, 1) if denom else 0.0
        total_hours = sum(_f(r.total_hours) for r in rows)
        emp_ids = {r.employee_id for r in rows}
        avg_hours = round(total_hours / len(emp_ids), 1) if emp_ids else 0.0
        extra = sum((r.overtime_minutes or 0) / 60.0 for r in rows)

        by_day: dict[str, float] = defaultdict(float)
        for r in rows:
            if r.attendance_status in present_set | {"work_from_home"}:
                key = r.attendance_date.isoformat()[5:]
                by_day[key] += 1

        status_mix = [
            {"label": "Present", "value": present},
            {"label": "Absent", "value": absent},
            {"label": "Leave", "value": on_leave},
            {"label": "WFH", "value": wfh},
            {"label": "Late", "value": late},
        ]

        return {
            "kpis": {
                "activeEmployees": len(emp_ids),
                "present": present,
                "absent": absent,
                "onLeave": on_leave,
                "wfh": wfh,
                "late": late,
                "earlyCheckout": early,
                "missingPunch": missing,
                "attendancePct": pct,
                "totalHours": round(total_hours, 1),
                "avgHours": avg_hours,
                "shortfallHours": 0.0,
                "extraHours": round(extra, 1),
            },
            "dailyTrend": [
                {"label": k, "value": v}
                for k, v in sorted(by_day.items(), key=lambda x: x[0])
            ],
            "deptPct": [],
            "statusMix": status_mix,
            "records": [],
            "generatedAt": datetime.now(timezone.utc).isoformat(),
        }

    def overtime_dashboard(
        self,
        ctx: TenantContext,
        *,
        date_from: date | None = None,
        date_to: date | None = None,
        company_id: UUID | None = None,
        employee_id: UUID | None = None,
    ) -> dict:
        cid = self._company_id(ctx, company_id)
        today = date.today()
        date_from = date_from or today.replace(day=1)
        date_to = date_to or today

        q = select(HrOtAllotment).where(
            HrOtAllotment.tenant_id == ctx.tenant_id,
            HrOtAllotment.company_id == cid,
            HrOtAllotment.is_deleted.is_(False),
            HrOtAllotment.allotment_date >= date_from,
            HrOtAllotment.allotment_date <= date_to,
        )
        if employee_id:
            q = q.where(HrOtAllotment.employee_id == employee_id)
        rows = list(self.db.scalars(q).all())

        def hours(r: HrOtAllotment) -> float:
            return _f(r.hours)

        total = sum(hours(r) for r in rows)
        approved = sum(hours(r) for r in rows if r.status == "approved")
        pending = sum(hours(r) for r in rows if r.status in {"draft", "submitted"})
        rejected = sum(1 for r in rows if r.status == "rejected")
        emps = {r.employee_id for r in rows}

        by_status: dict[str, float] = defaultdict(float)
        by_month: dict[str, float] = defaultdict(float)
        for r in rows:
            by_status[r.status] += 1
            by_month[r.allotment_date.isoformat()[:7]] += hours(r)

        return {
            "kpis": {
                "totalHours": round(total, 1),
                "employeeCount": len(emps),
                "approvedHours": round(approved, 1),
                "pendingHours": round(pending, 1),
                "rejectedCount": rejected,
                "avgHours": round(total / len(emps), 1) if emps else 0.0,
            },
            "byDept": [],
            "byStatus": _top(by_status),
            "monthlyTrend": [
                {"label": k, "value": round(v, 1)}
                for k, v in sorted(by_month.items(), key=lambda x: x[0])
            ],
            "rows": [
                {
                    "id": str(r.id),
                    "employee_id": str(r.employee_id),
                    "status": r.status,
                    "allotment_date": r.allotment_date.isoformat(),
                    "allotment_type": r.allotment_type,
                    "hours": _f(r.hours),
                    "reason": r.reason,
                    "approved_by": str(r.approved_by) if r.approved_by else None,
                }
                for r in rows
            ],
            "names": {},
            "generatedAt": datetime.now(timezone.utc).isoformat(),
        }

    def leaves_dashboard(
        self,
        ctx: TenantContext,
        *,
        date_from: date | None = None,
        date_to: date | None = None,
        company_id: UUID | None = None,
        employee_id: UUID | None = None,
    ) -> dict:
        cid = self._company_id(ctx, company_id)
        today = date.today()
        date_from = date_from or today.replace(day=1)
        date_to = date_to or today

        q = select(HrLeaveRequest).where(
            HrLeaveRequest.tenant_id == ctx.tenant_id,
            HrLeaveRequest.company_id == cid,
            HrLeaveRequest.is_deleted.is_(False),
            HrLeaveRequest.start_date >= date_from,
            HrLeaveRequest.start_date <= date_to,
        )
        if employee_id:
            q = q.where(HrLeaveRequest.employee_id == employee_id)
        requests = list(self.db.scalars(q).all())

        types = {
            t.id: t
            for t in self.db.scalars(
                select(HrLeaveType).where(
                    HrLeaveType.tenant_id == ctx.tenant_id,
                    HrLeaveType.is_deleted.is_(False),
                )
            ).all()
        }

        def st(r: HrLeaveRequest) -> str:
            return (r.status or "").lower()

        approved = sum(1 for r in requests if st(r) == "approved")
        pending = sum(
            1 for r in requests if st(r) in {"draft", "submitted", "manager_approved"}
        )
        rejected = sum(1 for r in requests if st(r) == "rejected")
        cancelled = sum(1 for r in requests if st(r) == "cancelled")
        total_days = sum(_f(r.days_count) for r in requests)
        emps = {r.employee_id for r in requests}
        currently = sum(
            1
            for r in requests
            if st(r) == "approved" and r.start_date <= today <= r.end_date
        )

        balances = list(
            self.db.scalars(
                select(HrLeaveBalance).where(
                    HrLeaveBalance.tenant_id == ctx.tenant_id,
                    HrLeaveBalance.company_id == cid,
                    HrLeaveBalance.is_deleted.is_(False),
                )
            ).all()
        )
        entitlement = sum(_f(b.opening_balance) + _f(b.accrued) for b in balances)
        availed = sum(_f(b.used) for b in balances)
        balance_total = sum(_f(b.closing_balance) for b in balances)

        by_type: dict[str, float] = defaultdict(float)
        by_status: dict[str, float] = defaultdict(float)
        by_month: dict[str, float] = defaultdict(float)
        for r in requests:
            lt = types.get(r.leave_type_id)
            name = getattr(lt, "leave_type_name", None) or getattr(lt, "name", None) or "Other"
            by_type[str(name)] += 1
            by_status[st(r) or "draft"] += 1
            by_month[r.start_date.isoformat()[:7]] += _f(r.days_count)

        return {
            "kpis": {
                "totalRequests": len(requests),
                "approved": approved,
                "pending": pending,
                "rejected": rejected,
                "cancelled": cancelled,
                "totalDays": round(total_days, 1),
                "avgDays": round(total_days / len(emps), 1) if emps else 0.0,
                "currentlyOnLeave": currently,
                "entitlement": round(entitlement, 1),
                "availed": round(availed, 1),
                "balance": round(balance_total, 1),
                "zeroBalanceEmployees": 0,
            },
            "byType": _top(by_type),
            "byDept": [],
            "byStatus": _top(by_status),
            "monthly": [
                {"label": k, "value": round(v, 1)}
                for k, v in sorted(by_month.items(), key=lambda x: x[0])
            ],
            "requests": [],
            "generatedAt": datetime.now(timezone.utc).isoformat(),
        }
