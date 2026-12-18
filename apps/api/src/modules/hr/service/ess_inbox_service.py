"""Unified HR inbox for ESS-originated approvals (leave, comp off, attendance regularization, OT)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.adapters.master_data_port import HrMasterDataAdapter
from modules.hr.schemas import HrEssInboxItemResponse, strip_ess_remote_marker
from modules.hr.service.attendance_correction_service import AttendanceCorrectionService
from modules.hr.service.compoff_bio_service import CompoffRequestService
from modules.hr.service.hr_scope_validator import HrScopeValidator
from modules.hr.service.leave_service import LeaveRequestService
from modules.hr.service.on_duty_ot_service import OnDutyRequestService, OtAllotmentService
from modules.hr.service.wfh_service import WfhRequestService


def _fmt_qty(value: object) -> str:
    """Show 8.00 as 8, keep fractions like 0.5."""
    try:
        num = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return str(value)
    if num == int(num):
        return str(int(num))
    return f"{num:g}"


def _fmt_day(value: object) -> str:
    if hasattr(value, "strftime"):
        return value.strftime("%d %b %Y")  # type: ignore[union-attr]
    return str(value)


def _emp_name(master: HrMasterDataAdapter, ctx: TenantContext, employee_id: UUID) -> str:
    try:
        emp = master.get_employee(ctx, employee_id)
        parts = [getattr(emp, "first_name", None), getattr(emp, "last_name", None)]
        name = " ".join(p for p in parts if p).strip()
        code = getattr(emp, "employee_code", None)
        if name and code:
            return f"{name} ({code})"
        return name or str(code or employee_id)
    except Exception:
        return str(employee_id)


def _leave_actions(status: str) -> list[str]:
    st = status.lower()
    if st == "submitted":
        return ["manager-approve", "reject"]
    if st == "manager_approved":
        return ["approve", "reject"]
    return []


def _compoff_actions(status: str) -> list[str]:
    st = status.lower()
    if st == "submitted":
        return ["manager-approve", "reject"]
    if st == "manager_approved":
        return ["approve", "reject"]
    return []


def _correction_actions(status: str) -> list[str]:
    if status.lower() == "submitted":
        return ["approve", "reject"]
    return []


def _ot_actions(status: str) -> list[str]:
    if status.lower() in {"submitted", "pending"}:
        return ["approve", "reject"]
    return []


def _on_duty_actions(status: str) -> list[str]:
    if status.lower() == "submitted":
        return ["approve", "reject"]
    return []


def _wfh_actions(status: str) -> list[str]:
    if status.lower() == "submitted":
        return ["approve", "reject"]
    return []


def _ess_tag(reason: str | None) -> str:
    return " · ESS" if reason and "ess_remote_id:" in str(reason) else ""


class HrEssInboxService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scope = HrScopeValidator(db)
        self._master = HrMasterDataAdapter(db)
        self._leave = LeaveRequestService(db)
        self._compoff = CompoffRequestService(db)
        self._corrections = AttendanceCorrectionService(db)
        self._ot = OtAllotmentService(db)
        self._on_duty = OnDutyRequestService(db)
        self._wfh = WfhRequestService(db)

    def list_inbox(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        include_decided_days: int = 14,
    ) -> list[HrEssInboxItemResponse]:
        # Prefer explicit company; for tenant/module-wide HR admins list across companies
        # so ESS-imported leave requests are not hidden when the UI company filter is loose.
        cid = self._scope.resolve_company_id(ctx, company_id)
        if company_id is None and (ctx.all_companies or ctx.tenant_wide):
            cid = None
        cutoff = datetime.now(timezone.utc) - timedelta(days=include_decided_days)
        items: list[HrEssInboxItemResponse] = []

        for row in self._leave.list(ctx, cid):
            st = str(row.status).strip().lower()
            pending = st in {"submitted", "manager_approved", "pending"}
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            raw_reason = getattr(row, "reason", None)
            reason = strip_ess_remote_marker(raw_reason)
            ess_tag = _ess_tag(raw_reason)
            items.append(
                HrEssInboxItemResponse(
                    id=f"leave:{row.id}",
                    source_id=row.id,
                    category="leave",
                    status=st,
                    title=f"Leave request {row.document_number}{ess_tag}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=str(row.document_number),
                    occurred_at=occurred,
                    detail=(
                        f"{row.start_date} → {row.end_date} · "
                        f"{row.days_count} day(s)"
                        + (f" · {reason}" if reason else "")
                    ),
                    pending=pending,
                    available_actions=_leave_actions(st),
                    api_path="/hr/leave-requests",
                )
            )

        for row in self._compoff.list(ctx, cid):
            st = str(row.status)
            pending = st in {"submitted", "manager_approved"}
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            raw_reason = getattr(row, "reason", None)
            reason = strip_ess_remote_marker(raw_reason)
            items.append(
                HrEssInboxItemResponse(
                    id=f"compoff:{row.id}",
                    source_id=row.id,
                    category="compoff",
                    status=st,
                    title=f"Comp Off (overtime){_ess_tag(raw_reason)}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=None,
                    occurred_at=occurred,
                    detail=(
                        f"Worked {_fmt_qty(row.extra_hours)} overtime hours on "
                        f"{_fmt_day(row.earned_date)} — earns "
                        f"{_fmt_qty(row.requested_days)} Comp Off day(s)"
                        + (f". Note: {reason}" if reason else "")
                    ),
                    pending=pending,
                    available_actions=_compoff_actions(st),
                    api_path="/hr/compoff-requests",
                )
            )

        for row in self._corrections.list(ctx, cid):
            st = str(row.status)
            pending = st == "submitted"
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            raw_reason = getattr(row, "reason", None)
            reason = strip_ess_remote_marker(raw_reason)
            items.append(
                HrEssInboxItemResponse(
                    id=f"correction:{row.id}",
                    source_id=row.id,
                    category="attendance_correction",
                    status=st,
                    title=f"Attendance regularization{_ess_tag(raw_reason)}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=None,
                    occurred_at=occurred,
                    detail=(
                        f"{row.attendance_date} · {row.field_name} → {row.new_value}"
                        + (f" · {reason}" if reason else "")
                    ),
                    pending=pending,
                    available_actions=_correction_actions(st),
                    api_path="/hr/attendance-corrections",
                )
            )

        for row in self._ot.list(ctx, cid):
            st = str(row.status)
            pending = st == "submitted"
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            ot_type = getattr(row, "allotment_type", "overtime")
            items.append(
                HrEssInboxItemResponse(
                    id=f"ot:{row.id}",
                    source_id=row.id,
                    category="ot_allotment",
                    status=st,
                    title=f"OT / Overday - {ot_type}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=getattr(row, "document_number", None),
                    occurred_at=occurred,
                    detail=(
                        f"{getattr(row, 'allotment_date', '')} · "
                        f"{getattr(row, 'hours', '')}h"
                    ),
                    pending=pending,
                    available_actions=_ot_actions(st),
                    api_path="/hr/ot-allotments",
                )
            )

        for row in self._on_duty.list(ctx, cid):
            st = str(row.status)
            pending = st == "submitted"
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            raw_reason = getattr(row, "reason", None)
            reason = strip_ess_remote_marker(raw_reason)
            loc = getattr(row, "duty_location", None)
            purpose = getattr(row, "purpose", None)
            bits = [str(row.duty_date), str(row.portion)]
            if loc:
                bits.append(str(loc))
            if purpose:
                bits.append(str(purpose))
            if reason:
                bits.append(reason)
            items.append(
                HrEssInboxItemResponse(
                    id=f"onduty:{row.id}",
                    source_id=row.id,
                    category="on_duty",
                    status=st,
                    title=f"On duty request{_ess_tag(raw_reason)}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=None,
                    occurred_at=occurred,
                    detail=" · ".join(bits),
                    pending=pending,
                    available_actions=_on_duty_actions(st),
                    api_path="/hr/on-duty-requests",
                )
            )

        for row in self._wfh.list(ctx, cid):
            st = str(row.status)
            pending = st == "submitted"
            decided = getattr(row, "decided_at", None)
            created = getattr(row, "created_at", None) or decided
            if not pending:
                if decided is None or decided < cutoff:
                    continue
            occurred = decided or created or datetime.now(timezone.utc)
            raw_reason = getattr(row, "reason", None)
            reason = strip_ess_remote_marker(raw_reason)
            end_date = getattr(row, "end_date", None) or row.wfh_date
            items.append(
                HrEssInboxItemResponse(
                    id=f"wfh:{row.id}",
                    source_id=row.id,
                    category="wfh",
                    status=st,
                    title=f"WFH request{_ess_tag(raw_reason)}",
                    employee_id=row.employee_id,
                    employee_name=_emp_name(self._master, ctx, row.employee_id),
                    document_number=None,
                    occurred_at=occurred,
                    detail=(
                        f"{row.wfh_date} → {end_date} · {row.portion}"
                        + (f" · {reason}" if reason else "")
                    ),
                    pending=pending,
                    available_actions=_wfh_actions(st),
                    api_path="/hr/wfh-requests",
                )
            )

        items.sort(key=lambda x: (not x.pending, -x.occurred_at.timestamp()))
        return items
