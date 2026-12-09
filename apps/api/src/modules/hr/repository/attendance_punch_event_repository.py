"""HR attendance punch-event repository."""

from datetime import date, datetime, time, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.attendance_punch_event import HrAttendancePunchEvent
from modules.hr.repository.base import HrScopedRepository, utcnow


class AttendancePunchEventRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def create(self, ctx: TenantContext, **fields) -> HrAttendancePunchEvent:
        now = utcnow()
        row = HrAttendancePunchEvent(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_at=now,
            updated_at=now,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            user_id=fields.pop("user_id", ctx.user_id),
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def list_for_employee(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        employee_id: UUID,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> list[HrAttendancePunchEvent]:
        stmt = select(HrAttendancePunchEvent).where(
            HrAttendancePunchEvent.is_deleted.is_(False),
            HrAttendancePunchEvent.company_id == company_id,
            HrAttendancePunchEvent.employee_id == employee_id,
        )
        stmt = self.apply_hr_filter(
            stmt, HrAttendancePunchEvent, ctx, branch_scoped=True
        )
        if from_date is not None:
            start = datetime.combine(from_date, time.min, tzinfo=timezone.utc)
            stmt = stmt.where(HrAttendancePunchEvent.punched_at >= start)
        if to_date is not None:
            end = datetime.combine(to_date, time.max, tzinfo=timezone.utc)
            stmt = stmt.where(HrAttendancePunchEvent.punched_at <= end)
        stmt = stmt.order_by(HrAttendancePunchEvent.punched_at.asc())
        return list(self.db.scalars(stmt).all())

    def touch(self, ctx: TenantContext, row: HrAttendancePunchEvent) -> None:
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
