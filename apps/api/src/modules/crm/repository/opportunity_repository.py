"""CRM CrmOpportunity repository."""

from uuid import UUID, uuid4

from sqlalchemy import or_, true, select
from sqlalchemy.orm import Session

from modules.crm.models import CrmOpportunity
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.crm.service.list_filters import apply_list_filters
from modules.foundation.domain.value_objects import TenantContext


def _escape_like(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class OpportunityRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID, *, branch_scoped: bool = True) -> CrmOpportunity | None:
        stmt = select(CrmOpportunity).where(CrmOpportunity.id == row_id, CrmOpportunity.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmOpportunity, ctx, branch_scoped=branch_scoped)
        row = self.db.scalar(stmt)
        if row is None:
            row = self.my_jobs_tenant_row(CrmOpportunity, row_id, ctx)
        return row

    def list_opportunities(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        opportunity_ids: list[UUID] | None = None,
        company_account_id: UUID | None = None,
        q: str | None = None,
        filters: list | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        stmt = select(CrmOpportunity).where(
            (CrmOpportunity.company_id == company_id if company_id is not None else true()),
            CrmOpportunity.is_deleted.is_(False),
        )
        if opportunity_ids is not None:
            if not opportunity_ids:
                return []
            stmt = stmt.where(CrmOpportunity.id.in_(opportunity_ids))
        if company_account_id is not None:
            stmt = stmt.where(CrmOpportunity.company_account_id == company_account_id)
        needle = (q or "").strip()
        if needle:
            pattern = f"%{_escape_like(needle)}%"
            stmt = stmt.where(
                or_(
                    CrmOpportunity.opportunity_code.ilike(pattern, escape="\\"),
                    CrmOpportunity.opportunity_name.ilike(pattern, escape="\\"),
                    CrmOpportunity.project_title.ilike(pattern, escape="\\"),
                )
            )
        stmt = apply_list_filters(stmt, CrmOpportunity, filters)
        stmt = self.apply_crm_filter(stmt, CrmOpportunity, ctx, branch_scoped=True)
        stmt = stmt.order_by(CrmOpportunity.created_at.desc())
        if offset is not None:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmOpportunity:
        row = CrmOpportunity(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmOpportunity | None:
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
        self.db.flush()
        return True
