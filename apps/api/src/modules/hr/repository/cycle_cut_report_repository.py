"""Read models for the HR cycle-cut report."""

from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import (
    HrAttendance,
    HrAttendanceCorrection,
    HrEmployeeProfile,
    HrLeaveBalance,
    HrLeaveRequest,
)
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.repository.base import HrScopedRepository
from modules.master_data.models.employee import MasterEmployee
from modules.organization.models.hierarchy import OrgDepartment


class CycleCutReportRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def list_employees(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
    ) -> list[MasterEmployee]:
        stmt = select(MasterEmployee).where(MasterEmployee.is_deleted.is_(False))
        if hasattr(MasterEmployee, "tenant_id"):
            stmt = stmt.where(MasterEmployee.tenant_id == ctx.tenant_id)
        if company_id is not None:
            stmt = stmt.where(MasterEmployee.company_id == company_id)
        return list(self.db.scalars(stmt).all())

    def department_names(self, department_ids: set[UUID]) -> dict[UUID, str]:
        if not department_ids:
            return {}
        rows = self.db.scalars(
            select(OrgDepartment).where(
                OrgDepartment.id.in_(list(department_ids)),
                OrgDepartment.is_deleted.is_(False),
            )
        ).all()
        return {row.id: row.department_name for row in rows}

    def profile_skills(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
    ) -> dict[UUID, object]:
        stmt = select(HrEmployeeProfile.employee_id, HrEmployeeProfile.skills_json).where(
            HrEmployeeProfile.is_deleted.is_(False)
        )
        if company_id is not None:
            stmt = stmt.where(HrEmployeeProfile.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrEmployeeProfile, ctx, branch_scoped=True)
        return {employee_id: skills for employee_id, skills in self.db.execute(stmt).all()}

    def attendance_marks(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        date_from: date,
        date_to: date,
    ) -> list[tuple[UUID, str, str | None]]:
        stmt = select(
            HrAttendance.employee_id,
            HrAttendance.attendance_status,
            HrAttendance.notes,
        ).where(
            HrAttendance.is_deleted.is_(False),
            HrAttendance.attendance_date >= date_from,
            HrAttendance.attendance_date <= date_to,
        )
        if company_id is not None:
            stmt = stmt.where(HrAttendance.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrAttendance, ctx, branch_scoped=True)
        return list(self.db.execute(stmt).all())

    def leave_requests(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        date_from: date,
        date_to: date,
    ) -> list[HrLeaveRequest]:
        stmt = select(HrLeaveRequest).where(
            HrLeaveRequest.is_deleted.is_(False),
            HrLeaveRequest.start_date <= date_to,
            HrLeaveRequest.end_date >= date_from,
        )
        if company_id is not None:
            stmt = stmt.where(HrLeaveRequest.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrLeaveRequest, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def leave_balances(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
    ) -> list[HrLeaveBalance]:
        stmt = select(HrLeaveBalance).where(HrLeaveBalance.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrLeaveBalance.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrLeaveBalance, ctx, branch_scoped=False)
        return list(self.db.scalars(stmt).all())

    def corrections(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        date_from: date,
        date_to: date,
    ) -> list[HrAttendanceCorrection]:
        stmt = select(HrAttendanceCorrection).where(
            HrAttendanceCorrection.is_deleted.is_(False),
            HrAttendanceCorrection.attendance_date >= date_from,
            HrAttendanceCorrection.attendance_date <= date_to,
        )
        if company_id is not None:
            stmt = stmt.where(HrAttendanceCorrection.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrAttendanceCorrection, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def on_duty(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        date_from: date,
        date_to: date,
    ) -> list[HrOnDutyRequest]:
        stmt = select(HrOnDutyRequest).where(
            HrOnDutyRequest.is_deleted.is_(False),
            HrOnDutyRequest.duty_date >= date_from,
            HrOnDutyRequest.duty_date <= date_to,
        )
        if company_id is not None:
            stmt = stmt.where(HrOnDutyRequest.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrOnDutyRequest, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())
