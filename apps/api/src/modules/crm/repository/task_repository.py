"""CRM CrmTask repository."""

from uuid import UUID, uuid4

from sqlalchemy import select, true
from sqlalchemy.orm import Session

from modules.crm.models import CrmTask
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.foundation.domain.value_objects import TenantContext


class TaskRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmTask | None:
        stmt = select(CrmTask).where(CrmTask.id == row_id, CrmTask.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmTask, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_tasks(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        opportunity_id: UUID | None = None,
    ):
        stmt = select(CrmTask).where(
            (CrmTask.company_id == company_id if company_id is not None else true()),
            CrmTask.is_deleted.is_(False),
        )
        if opportunity_id is not None:
            stmt = stmt.where(CrmTask.opportunity_id == opportunity_id)
        stmt = stmt.order_by(CrmTask.created_at.desc())
        stmt = self.apply_crm_filter(stmt, CrmTask, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmTask:
        row = CrmTask(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmTask | None:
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
