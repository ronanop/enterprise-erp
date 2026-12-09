"""Project PrjResourcePlan repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.project.models import PrjResourcePlan
from modules.project.repository.base import PrjScopedRepository, utcnow


class ResourcePlanRepository(PrjScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> PrjResourcePlan | None:
        stmt = select(PrjResourcePlan).where(
            PrjResourcePlan.id == row_id, PrjResourcePlan.is_deleted.is_(False)
        )
        stmt = self.apply_prj_filter(stmt, PrjResourcePlan, ctx, branch_scoped=False)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(PrjResourcePlan).where(
            PrjResourcePlan.is_deleted.is_(False),
        )
        stmt = self.apply_optional_company_filter(stmt, PrjResourcePlan, company_id)
        stmt = self.apply_prj_filter(stmt, PrjResourcePlan, ctx, branch_scoped=False)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> PrjResourcePlan:
        row = PrjResourcePlan(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> PrjResourcePlan | None:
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
