"""HR HrHolidayCalendar repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import HrHolidayCalendar
from modules.hr.repository.base import HrScopedRepository, utcnow


class HolidayCalendarRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> HrHolidayCalendar | None:
        stmt = select(HrHolidayCalendar).where(
            HrHolidayCalendar.id == row_id, HrHolidayCalendar.is_deleted.is_(False)
        )
        stmt = self.apply_hr_filter(stmt, HrHolidayCalendar, ctx, branch_scoped=False)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(HrHolidayCalendar).where(HrHolidayCalendar.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrHolidayCalendar.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrHolidayCalendar, ctx, branch_scoped=False)
        return list(self.db.scalars(stmt).all())

    def list_published_for_tenant(self, ctx: TenantContext):
        """All published calendars in the tenant (ignore company stamp).

        Holiday calendars are often created under one entity while employees
        sit on another; attendance / leave-adjust must still apply them.
        """
        from modules.hr.domain.enums import HolidayCalendarStatus

        stmt = select(HrHolidayCalendar).where(
            HrHolidayCalendar.is_deleted.is_(False),
            HrHolidayCalendar.status == HolidayCalendarStatus.PUBLISHED.value,
        )
        stmt = self.apply_tenant_filter(stmt, HrHolidayCalendar, ctx)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> HrHolidayCalendar:
        row = HrHolidayCalendar(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> HrHolidayCalendar | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row_id: UUID) -> bool:
        row = self.get(ctx, row_id)
        if row is None:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return True
