"""Project PrjTimesheetEntry repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.project.models import PrjTimesheetEntry
from modules.project.repository.base import PrjScopedRepository, utcnow


class TimesheetEntryRepository(PrjScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> PrjTimesheetEntry | None:
        stmt = select(PrjTimesheetEntry).where(
            PrjTimesheetEntry.id == row_id, PrjTimesheetEntry.is_deleted.is_(False)
        )
        stmt = self.apply_prj_filter(stmt, PrjTimesheetEntry, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(PrjTimesheetEntry).where(
            PrjTimesheetEntry.is_deleted.is_(False),
        )
        stmt = self.apply_optional_company_filter(stmt, PrjTimesheetEntry, company_id)
        stmt = self.apply_prj_filter(stmt, PrjTimesheetEntry, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> PrjTimesheetEntry:
        row = PrjTimesheetEntry(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> PrjTimesheetEntry | None:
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
