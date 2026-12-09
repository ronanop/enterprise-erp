"""ERP hub Integration write APIs — create/cancel leave, OD, WFH, corrections.

Reuses existing HR services (same path as ESS/UI). Additive; no UI changes required.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException, ForbiddenException, NotFoundException, ValidationException
from modules.ess.integration.employee_resolve import append_remote_marker, extract_remote_id
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.erp_webhook import emit_erp_event
from modules.hr.erp_webhook import events as ev
from modules.hr.integration_catalog import WRITE_ENDPOINT_IDS
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.integration_api_key import HrIntegrationApiKey
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.leave_type import HrLeaveType
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.hr.service.attendance_correction_service import AttendanceCorrectionService
from modules.hr.service.leave_service import LeaveRequestService
from modules.hr.service.on_duty_ot_service import OnDutyRequestService
from modules.hr.service.wfh_service import WfhRequestService
from modules.master_data.service.employee_service import EmployeeService

_CANCELLABLE = frozenset({"draft", "submitted"})


def _system_ctx(key: HrIntegrationApiKey) -> TenantContext:
    actor = getattr(key, "created_by", None) or key.id
    return TenantContext(
        tenant_id=key.tenant_id,
        user_id=actor,
        user_type="super_admin",
        all_companies=True,
        tenant_wide=True,
        admin_module_keys=frozenset({"hr"}),
    )


def _require_write(key: HrIntegrationApiKey, endpoint_id: str) -> None:
    if endpoint_id not in WRITE_ENDPOINT_IDS:
        raise AppException(f"Unknown write endpoint '{endpoint_id}'")
    if endpoint_id not in (key.endpoints or []):
        raise ForbiddenException(f"This API key cannot access {endpoint_id}")


def _company_ok(key: HrIntegrationApiKey, company_id: UUID | None) -> bool:
    allowed = [UUID(str(x)) for x in (key.company_ids or []) if str(x).strip()]
    if not allowed:
        return True
    return company_id in allowed if company_id else False


class HrIntegrationWriteService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._employees = EmployeeService(db)
        self._leave = LeaveRequestService(db)
        self._on_duty = OnDutyRequestService(db)
        self._wfh = WfhRequestService(db)
        self._corrections = AttendanceCorrectionService(db)

    def _resolve_employee(self, ctx: TenantContext, key: HrIntegrationApiKey, employee_code: str):
        code = (employee_code or "").strip().upper()
        if not code:
            raise ValidationException("employee_code is required")
        emp = self._employees.resolve_by_machine_code(ctx, None, code)
        if emp is None:
            raise NotFoundException(f"Employee not found for employee_code={code}")
        if not _company_ok(key, emp.company_id):
            raise ForbiddenException("Employee company is outside this API key scope")
        return emp

    def _find_by_external_id(
        self,
        model,
        *,
        tenant_id: UUID,
        employee_id: UUID,
        external_id: str,
    ):
        rid = (external_id or "").strip()
        if not rid:
            return None
        try:
            as_uuid = UUID(rid)
            row = self._db.get(model, as_uuid)
            if (
                row is not None
                and getattr(row, "tenant_id", None) == tenant_id
                and getattr(row, "employee_id", None) == employee_id
                and not getattr(row, "is_deleted", False)
            ):
                return row
        except (ValueError, TypeError):
            pass
        stmt = select(model).where(
            model.tenant_id == tenant_id,
            model.employee_id == employee_id,
            model.is_deleted.is_(False),
            model.reason.ilike(f"%ess_remote_id:{rid}%"),
        )
        return self._db.scalar(stmt)

    def _resolve_leave_type(
        self, ctx: TenantContext, *, company_id: UUID, leave_type_code: str
    ) -> HrLeaveType:
        code = (leave_type_code or "").strip().upper()
        if not code:
            raise ValidationException("leave_type_code is required")
        stmt = select(HrLeaveType).where(
            HrLeaveType.tenant_id == ctx.tenant_id,
            HrLeaveType.company_id == company_id,
            HrLeaveType.is_deleted.is_(False),
            HrLeaveType.leave_type_code == code,
        )
        row = self._db.scalar(stmt)
        if row is None:
            # Tenant-wide types (company_id null) fallback
            stmt2 = select(HrLeaveType).where(
                HrLeaveType.tenant_id == ctx.tenant_id,
                HrLeaveType.company_id.is_(None),
                HrLeaveType.is_deleted.is_(False),
                HrLeaveType.leave_type_code == code,
            )
            row = self._db.scalar(stmt2)
        if row is None:
            raise ValidationException(
                f"Unknown leave_type_code '{code}' for employee company"
            )
        if str(getattr(row, "status", "")).lower() != "active":
            raise ValidationException(f"Leave type '{code}' is not active")
        return row

    @staticmethod
    def _request_payload(row, *, request_type: str, external_id: str | None) -> dict[str, Any]:
        start = getattr(row, "start_date", None) or getattr(row, "duty_date", None) or getattr(
            row, "wfh_date", None
        ) or getattr(row, "attendance_date", None)
        end = getattr(row, "end_date", None) or start
        return {
            "id": str(row.id),
            "external_id": external_id or extract_remote_id(getattr(row, "reason", None)),
            "document_number": getattr(row, "document_number", None),
            "employee_code": None,  # filled by caller when known
            "status": str(row.status or ""),
            "request_type": request_type,
            "start_date": start.isoformat() if hasattr(start, "isoformat") else start,
            "end_date": end.isoformat() if hasattr(end, "isoformat") else end,
            "days_count": float(row.days_count) if getattr(row, "days_count", None) is not None else None,
            "portion": getattr(row, "portion", None),
            "field_name": getattr(row, "field_name", None),
            "new_value": getattr(row, "new_value", None),
        }

    def _emit_status(
        self,
        *,
        event_type: str,
        employee_code: str,
        row,
        request_type: str,
        previous_status: str | None,
        external_id: str | None,
    ) -> None:
        emit_erp_event(
            event_type=event_type,
            employee_code=employee_code,
            resource={
                "hrms_request_id": str(row.id),
                "id": str(row.id),
                "external_id": external_id or extract_remote_id(getattr(row, "reason", None)),
                "request_type": request_type,
                "status": str(row.status or ""),
                "previous_status": previous_status,
                "document_number": getattr(row, "document_number", None),
                "start_date": (
                    (getattr(row, "start_date", None) or getattr(row, "duty_date", None)
                     or getattr(row, "wfh_date", None) or getattr(row, "attendance_date", None))
                ),
                "end_date": getattr(row, "end_date", None),
            },
        )

    # ── Leave ────────────────────────────────────────────────────────────

    def create_leave(
        self,
        key: HrIntegrationApiKey,
        *,
        employee_code: str,
        leave_type_code: str,
        start_date: date,
        end_date: date,
        days_count: Decimal | float | None = None,
        reason: str | None = None,
        external_id: str | None = None,
        idempotency_key: str | None = None,
        submit: bool = True,
    ) -> dict[str, Any]:
        _require_write(key, "leave_requests_write")
        ctx = _system_ctx(key)
        emp = self._resolve_employee(ctx, key, employee_code)
        ext = (external_id or idempotency_key or "").strip() or None
        if ext:
            existing = self._find_by_external_id(
                HrLeaveRequest, tenant_id=key.tenant_id, employee_id=emp.id, external_id=ext
            )
            if existing is not None:
                out = self._request_payload(existing, request_type="leave", external_id=ext)
                out["employee_code"] = emp.employee_code
                return out

        lt = self._resolve_leave_type(ctx, company_id=emp.company_id, leave_type_code=leave_type_code)
        marked_reason = append_remote_marker(reason, ext)
        row = self._leave.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            leave_type_id=lt.id,
            start_date=start_date,
            end_date=end_date,
            days_count=Decimal(str(days_count)) if days_count is not None else Decimal("1"),
            reason=marked_reason,
        )
        if submit:
            row = self._leave.submit(ctx, row.id)
        self._db.commit()
        self._emit_status(
            event_type=ev.LEAVE_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=row,
            request_type="leave",
            previous_status="draft" if submit else None,
            external_id=ext,
        )
        out = self._request_payload(row, request_type="leave", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    def cancel_leave(
        self,
        key: HrIntegrationApiKey,
        row_id: UUID,
        *,
        reason: str | None = None,
    ) -> dict[str, Any]:
        _require_write(key, "leave_requests_write")
        ctx = _system_ctx(key)
        row = self._leave.get(ctx, row_id)
        if not _company_ok(key, row.company_id):
            raise ForbiddenException("Request outside API key company scope")
        prev = str(row.status or "")
        if prev not in _CANCELLABLE:
            raise ValidationException(
                f"Only draft|submitted leave can be cancelled (current={prev})"
            )
        emp = self._employees.get_employee(ctx, row.employee_id)
        updated = self._leave.cancel(ctx, row_id)
        if reason:
            # Best-effort annotate; cancel already applied.
            try:
                self._db.refresh(updated)
            except Exception:
                pass
            _ = reason  # reason accepted for contract parity; status is source of truth
        self._db.commit()
        ext = extract_remote_id(getattr(updated, "reason", None))
        self._emit_status(
            event_type=ev.LEAVE_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=updated,
            request_type="leave",
            previous_status=prev,
            external_id=ext,
        )
        out = self._request_payload(updated, request_type="leave", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    # ── On duty ──────────────────────────────────────────────────────────

    def create_on_duty(
        self,
        key: HrIntegrationApiKey,
        *,
        employee_code: str,
        duty_date: date,
        end_date: date | None = None,
        portion: str = "full_day",
        duty_location: str | None = None,
        purpose: str | None = None,
        reason: str | None = None,
        external_id: str | None = None,
        idempotency_key: str | None = None,
        submit: bool = True,
    ) -> dict[str, Any]:
        _require_write(key, "on_duty_requests_write")
        ctx = _system_ctx(key)
        emp = self._resolve_employee(ctx, key, employee_code)
        ext = (external_id or idempotency_key or "").strip() or None
        if ext:
            existing = self._find_by_external_id(
                HrOnDutyRequest, tenant_id=key.tenant_id, employee_id=emp.id, external_id=ext
            )
            if existing is not None:
                out = self._request_payload(existing, request_type="on_duty", external_id=ext)
                out["employee_code"] = emp.employee_code
                return out
        marked = append_remote_marker(reason, ext)
        row = self._on_duty.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            duty_date=duty_date,
            end_date=end_date,
            portion=portion or "full_day",
            duty_location=duty_location,
            purpose=purpose,
            reason=marked,
            status="draft",
        )
        if submit:
            row = self._on_duty.submit(ctx, row.id)
        self._db.commit()
        self._emit_status(
            event_type=ev.ON_DUTY_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=row,
            request_type="on_duty",
            previous_status="draft" if submit else None,
            external_id=ext,
        )
        out = self._request_payload(row, request_type="on_duty", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    def cancel_on_duty(
        self, key: HrIntegrationApiKey, row_id: UUID, *, reason: str | None = None
    ) -> dict[str, Any]:
        _require_write(key, "on_duty_requests_write")
        ctx = _system_ctx(key)
        row = self._on_duty.get(ctx, row_id)
        if not _company_ok(key, row.company_id):
            raise ForbiddenException("Request outside API key company scope")
        prev = str(row.status or "")
        if prev not in _CANCELLABLE:
            raise ValidationException(
                f"Only draft|submitted on-duty can be cancelled (current={prev})"
            )
        emp = self._employees.get_employee(ctx, row.employee_id)
        updated = self._on_duty.cancel(ctx, row_id, reason=reason)
        self._db.commit()
        ext = extract_remote_id(getattr(updated, "reason", None))
        self._emit_status(
            event_type=ev.ON_DUTY_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=updated,
            request_type="on_duty",
            previous_status=prev,
            external_id=ext,
        )
        out = self._request_payload(updated, request_type="on_duty", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    # ── WFH ──────────────────────────────────────────────────────────────

    def create_wfh(
        self,
        key: HrIntegrationApiKey,
        *,
        employee_code: str,
        wfh_date: date,
        end_date: date | None = None,
        portion: str = "full_day",
        reason: str | None = None,
        external_id: str | None = None,
        idempotency_key: str | None = None,
        submit: bool = True,
    ) -> dict[str, Any]:
        _require_write(key, "wfh_requests_write")
        ctx = _system_ctx(key)
        emp = self._resolve_employee(ctx, key, employee_code)
        ext = (external_id or idempotency_key or "").strip() or None
        if ext:
            existing = self._find_by_external_id(
                HrWfhRequest, tenant_id=key.tenant_id, employee_id=emp.id, external_id=ext
            )
            if existing is not None:
                out = self._request_payload(existing, request_type="wfh", external_id=ext)
                out["employee_code"] = emp.employee_code
                return out
        marked = append_remote_marker(reason, ext)
        row = self._wfh.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            wfh_date=wfh_date,
            end_date=end_date,
            portion=portion or "full_day",
            reason=marked,
            status="draft",
        )
        if submit:
            row = self._wfh.submit(ctx, row.id)
        self._db.commit()
        self._emit_status(
            event_type=ev.WFH_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=row,
            request_type="wfh",
            previous_status="draft" if submit else None,
            external_id=ext,
        )
        out = self._request_payload(row, request_type="wfh", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    def cancel_wfh(
        self, key: HrIntegrationApiKey, row_id: UUID, *, reason: str | None = None
    ) -> dict[str, Any]:
        _require_write(key, "wfh_requests_write")
        ctx = _system_ctx(key)
        row = self._wfh.get(ctx, row_id)
        if not _company_ok(key, row.company_id):
            raise ForbiddenException("Request outside API key company scope")
        prev = str(row.status or "")
        if prev not in _CANCELLABLE:
            raise ValidationException(
                f"Only draft|submitted WFH can be cancelled (current={prev})"
            )
        emp = self._employees.get_employee(ctx, row.employee_id)
        updated = self._wfh.cancel(ctx, row_id, reason=reason)
        self._db.commit()
        ext = extract_remote_id(getattr(updated, "reason", None))
        self._emit_status(
            event_type=ev.WFH_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=updated,
            request_type="wfh",
            previous_status=prev,
            external_id=ext,
        )
        out = self._request_payload(updated, request_type="wfh", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    # ── Attendance correction ────────────────────────────────────────────

    def create_correction(
        self,
        key: HrIntegrationApiKey,
        *,
        employee_code: str,
        attendance_date: date,
        field_name: str,
        new_value: str,
        old_value: str | None = None,
        reason: str | None = None,
        external_id: str | None = None,
        idempotency_key: str | None = None,
        submit: bool = True,
    ) -> dict[str, Any]:
        _require_write(key, "attendance_corrections_write")
        ctx = _system_ctx(key)
        emp = self._resolve_employee(ctx, key, employee_code)
        ext = (external_id or idempotency_key or "").strip() or None
        if ext:
            existing = self._find_by_external_id(
                HrAttendanceCorrection,
                tenant_id=key.tenant_id,
                employee_id=emp.id,
                external_id=ext,
            )
            if existing is not None:
                out = self._request_payload(
                    existing, request_type="attendance_correction", external_id=ext
                )
                out["employee_code"] = emp.employee_code
                return out
        marked = append_remote_marker(reason, ext)
        row = self._corrections.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            attendance_date=attendance_date,
            field_name=field_name,
            new_value=new_value,
            old_value=old_value,
            reason=marked,
            status="draft",
        )
        if submit:
            row = self._corrections.submit(ctx, row.id)
        self._db.commit()
        self._emit_status(
            event_type=ev.ATTENDANCE_CORRECTION_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=row,
            request_type="attendance_correction",
            previous_status="draft" if submit else None,
            external_id=ext,
        )
        out = self._request_payload(row, request_type="attendance_correction", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out

    def cancel_correction(
        self, key: HrIntegrationApiKey, row_id: UUID, *, reason: str | None = None
    ) -> dict[str, Any]:
        _require_write(key, "attendance_corrections_write")
        ctx = _system_ctx(key)
        row = self._corrections.get(ctx, row_id)
        if not _company_ok(key, row.company_id):
            raise ForbiddenException("Request outside API key company scope")
        prev = str(row.status or "")
        if prev not in _CANCELLABLE:
            raise ValidationException(
                f"Only draft|submitted corrections can be cancelled (current={prev})"
            )
        emp = self._employees.get_employee(ctx, row.employee_id)
        updated = self._corrections.cancel(ctx, row_id, reason=reason)
        self._db.commit()
        ext = extract_remote_id(getattr(updated, "reason", None))
        self._emit_status(
            event_type=ev.ATTENDANCE_CORRECTION_STATUS_CHANGED,
            employee_code=str(emp.employee_code),
            row=updated,
            request_type="attendance_correction",
            previous_status=prev,
            external_id=ext,
        )
        out = self._request_payload(updated, request_type="attendance_correction", external_id=ext)
        out["employee_code"] = emp.employee_code
        return out
