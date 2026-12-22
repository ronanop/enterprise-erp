"""HR HrAttendance repository."""

from datetime import date
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import HrAttendance
from modules.hr.repository.base import HrScopedRepository, utcnow


class AttendanceRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> HrAttendance | None:
        stmt = select(HrAttendance).where(HrAttendance.id == row_id, HrAttendance.is_deleted.is_(False))
        stmt = self.apply_hr_filter(stmt, HrAttendance, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_rows(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        employee_id: UUID | None = None,
        date_from: date | None = None,
        date_to: date | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        stmt = select(HrAttendance).where(HrAttendance.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrAttendance.company_id == company_id)
        if employee_id is not None:
            stmt = stmt.where(HrAttendance.employee_id == employee_id)
        if date_from is not None:
            stmt = stmt.where(HrAttendance.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrAttendance.attendance_date <= date_to)
        stmt = self.apply_hr_filter(stmt, HrAttendance, ctx, branch_scoped=True)
        stmt = stmt.order_by(HrAttendance.attendance_date.desc(), HrAttendance.id.desc())
        if offset:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def list_for_employee(
        self,
        ctx: TenantContext,
        *,
        employee_id: UUID,
        date_from: date | None = None,
        date_to: date | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        """Employee drill-down: ignore stamped company_id mismatches.

        Biometric / entity ingest can write attendance under a different company
        than hr_employment.company_id. Payroll / leave-adjust must still see punches.
        """
        stmt = select(HrAttendance).where(
            HrAttendance.is_deleted.is_(False),
            HrAttendance.employee_id == employee_id,
        )
        if date_from is not None:
            stmt = stmt.where(HrAttendance.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrAttendance.attendance_date <= date_to)
        stmt = self.apply_tenant_filter(stmt, HrAttendance, ctx)
        stmt = stmt.order_by(HrAttendance.attendance_date.desc(), HrAttendance.id.desc())
        if offset:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def list_for_employee_period(
        self,
        ctx: TenantContext,
        *,
        employee_id: UUID,
        date_from: date,
        date_to: date,
    ):
        return self.list_for_employee(
            ctx,
            employee_id=employee_id,
            date_from=date_from,
            date_to=date_to,
        )

    def list_for_tenant_period(
        self,
        ctx: TenantContext,
        *,
        date_from: date | None = None,
        date_to: date | None = None,
    ):
        """Tenant-wide attendance (no company filter) for payroll period calc."""
        stmt = select(HrAttendance).where(HrAttendance.is_deleted.is_(False))
        if date_from is not None:
            stmt = stmt.where(HrAttendance.attendance_date >= date_from)
        if date_to is not None:
            stmt = stmt.where(HrAttendance.attendance_date <= date_to)
        stmt = self.apply_tenant_filter(stmt, HrAttendance, ctx)
        stmt = stmt.order_by(HrAttendance.attendance_date.desc())
        return list(self.db.scalars(stmt).all())

    def get_for_employee_date(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        employee_id: UUID,
        attendance_date: date,
        include_deleted: bool = False,
    ) -> HrAttendance | None:
        stmt = select(HrAttendance).where(
            HrAttendance.employee_id == employee_id,
            HrAttendance.attendance_date == attendance_date,
            HrAttendance.tenant_id == ctx.tenant_id,
        )
        if company_id is not None:
            stmt = stmt.where(HrAttendance.company_id == company_id)
        if include_deleted:
            # Bypass apply_tenant_filter — it always forces is_deleted=false, which
            # hides soft-deleted rows that still hold uk_hr_att_emp_date.
            stmt = stmt.order_by(HrAttendance.is_deleted.asc(), HrAttendance.updated_at.desc())
            return self.db.scalars(stmt).first()
        stmt = stmt.where(HrAttendance.is_deleted.is_(False))
        stmt = self.apply_hr_filter(stmt, HrAttendance, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_for_employee_date(
        self,
        ctx: TenantContext,
        *,
        employee_id: UUID,
        attendance_date: date,
        include_deleted: bool = False,
    ) -> list[HrAttendance]:
        """All day rows for an employee (any company) — used to merge ESS/biometric duplicates."""
        stmt = select(HrAttendance).where(
            HrAttendance.employee_id == employee_id,
            HrAttendance.attendance_date == attendance_date,
            HrAttendance.tenant_id == ctx.tenant_id,
        )
        if not include_deleted:
            stmt = stmt.where(HrAttendance.is_deleted.is_(False))
        stmt = stmt.order_by(HrAttendance.updated_at.desc())
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> HrAttendance:
        row = HrAttendance(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> HrAttendance | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        return self.apply_update(ctx, row, **fields)

    def apply_update(self, ctx: TenantContext, row: HrAttendance, **fields) -> HrAttendance:
        """Update an already-loaded row (works across company_id mismatches)."""
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete_row(self, ctx: TenantContext, row: HrAttendance) -> None:
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
