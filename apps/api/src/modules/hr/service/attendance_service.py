"""Attendance service."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.adapters.master_data_port import HrMasterDataAdapter
from modules.hr.domain.enums import AttendanceRecordStatus
from modules.hr.repository.attendance_punch_event_repository import (
    AttendancePunchEventRepository,
)
from modules.hr.repository.attendance_repository import AttendanceRepository
from modules.hr.service.attendance_policy_apply import AttendancePolicyApplyService
from modules.hr.service.engines import AttendanceEngine
from modules.hr.service.hr_scope_validator import HrScopeValidator
from modules.platform.compat.audit_facade import PlatformAuditFacade


class AttendanceService:
    def __init__(self, db: Session) -> None:
        self._repo = AttendanceRepository(db)
        self._punch_events = AttendancePunchEventRepository(db)
        self._scope = HrScopeValidator(db)
        self._engine = AttendanceEngine()
        self._master = HrMasterDataAdapter(db)
        self._audit = PlatformAuditFacade(db)
        self._policy = AttendancePolicyApplyService(db)

    def list(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        employee_id: UUID | None = None,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid, employee_id=employee_id)

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Attendance not found")
        return row

    def create(
        self,
        ctx: TenantContext,
        *,
        branch_id: UUID,
        employee_id: UUID,
        company_id: UUID | None = None,
        **fields,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        self._master.get_employee(ctx, employee_id)
        record_status = fields.pop("status", AttendanceRecordStatus.RECORDED.value)
        fields = self._policy.apply_to_fields(ctx, cid, employee_id, fields)
        return self._repo.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            employee_id=employee_id,
            status=record_status,
            **fields,
        )

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        row = self.get(ctx, row_id)
        if row.status == AttendanceRecordStatus.LOCKED.value:
            from modules.hr.domain.exceptions import InvalidAttendanceState

            raise InvalidAttendanceState("Locked attendance cannot be adjusted")
        merged = {
            "check_in_at": fields.get("check_in_at", row.check_in_at),
            "check_out_at": fields.get("check_out_at", row.check_out_at),
            "total_hours": fields.get("total_hours", row.total_hours),
            "attendance_status": fields.get("attendance_status", row.attendance_status),
            "shift_id": fields.get("shift_id", row.shift_id),
            "early_leave_minutes": fields.get("early_leave_minutes", row.early_leave_minutes),
        }
        applied = self._policy.apply_to_fields(ctx, row.company_id, row.employee_id, merged)
        for key in (
            "attendance_status",
            "late_minutes",
            "total_hours",
            "check_in_at",
            "check_out_at",
        ):
            if key in applied and applied[key] is not None:
                fields[key] = applied[key]
        self._engine.adjust(row)
        return self._repo.update(
            ctx, row_id, status=AttendanceRecordStatus.ADJUSTED.value, **fields
        )

    def lock(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.lock(row)
        updated = self._repo.update(ctx, row_id, status=row.status)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hr_attendance",
            entity_id=row_id,
            operation="lock",
            performed_by=ctx.user_id,
        )
        return updated

    def record_punch_event(
        self,
        ctx: TenantContext,
        *,
        branch_id: UUID,
        employee_id: UUID,
        company_id: UUID,
        attendance_id: UUID | None,
        punch_action: str,
        punched_at: datetime,
        latitude: float | Decimal | None = None,
        longitude: float | Decimal | None = None,
        client_platform: str | None = None,
        client_channel: str = "ess_app",
        capture_mode: str = "none",
        face_match_score: Decimal | None = None,
        source: str = "mobile",
    ):
        """Append one punch history row (GPS + platform). Does not mutate day totals."""
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        self._master.get_employee(ctx, employee_id)
        action = (punch_action or "").strip().lower()
        if action not in {"check_in", "check_out", "punch"}:
            raise ValueError("punch_action must be check_in, check_out, or punch")
        platform = (client_platform or "").strip().lower() or None
        if platform is not None and platform not in {"ios", "android", "web"}:
            platform = "web" if platform in {"pwa", "browser"} else None
        mode = (capture_mode or "none").strip().lower()
        if mode not in {"face_match", "none"}:
            mode = "none"
        lat = Decimal(str(latitude)) if latitude is not None else None
        lng = Decimal(str(longitude)) if longitude is not None else None
        return self._punch_events.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            employee_id=employee_id,
            attendance_id=attendance_id,
            punch_action=action,
            punched_at=punched_at,
            latitude=lat,
            longitude=lng,
            client_platform=platform,
            client_channel=(client_channel or "ess_app")[:30],
            capture_mode=mode,
            face_match_score=face_match_score,
            source=(source or "mobile")[:30],
        )

    def list_punch_events(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        employee_id: UUID,
        from_date: date | None = None,
        to_date: date | None = None,
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._punch_events.list_for_employee(
            ctx,
            company_id=cid,
            employee_id=employee_id,
            from_date=from_date,
            to_date=to_date,
        )
