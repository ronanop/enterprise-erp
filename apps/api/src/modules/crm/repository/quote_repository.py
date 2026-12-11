"""CRM CrmQuote / CrmQuoteLine repositories."""

from uuid import UUID, uuid4

from sqlalchemy import true, select
from sqlalchemy.orm import Session

from modules.crm.models import CrmQuote, CrmQuoteLine
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.foundation.domain.value_objects import TenantContext


class QuoteRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmQuote | None:
        stmt = select(CrmQuote).where(CrmQuote.id == row_id, CrmQuote.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmQuote, ctx, branch_scoped=True)
        row = self.db.scalar(stmt)
        if row is None:
            row = self.my_jobs_tenant_row(CrmQuote, row_id, ctx)
        return row

    def get_for_update(self, ctx: TenantContext, row_id: UUID) -> CrmQuote | None:
        """Lock the quote row so concurrent line recomputes cannot race on version."""
        stmt = (
            select(CrmQuote)
            .where(CrmQuote.id == row_id, CrmQuote.is_deleted.is_(False))
            .with_for_update()
        )
        stmt = self.apply_crm_filter(stmt, CrmQuote, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_quotes(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        opportunity_id: UUID | None = None,
        opportunity_ids: list[UUID] | None = None,
        created_by: UUID | None = None,
    ):
        stmt = select(CrmQuote).where(
            (CrmQuote.company_id == company_id if company_id is not None else true()),
            CrmQuote.is_deleted.is_(False),
        )
        if opportunity_id is not None:
            stmt = stmt.where(CrmQuote.opportunity_id == opportunity_id)
        if opportunity_ids is not None:
            if not opportunity_ids:
                return []
            stmt = stmt.where(CrmQuote.opportunity_id.in_(opportunity_ids))
        if created_by is not None:
            stmt = stmt.where(CrmQuote.created_by == created_by)
        stmt = self.apply_crm_filter(stmt, CrmQuote, ctx, branch_scoped=True)
        stmt = stmt.order_by(CrmQuote.created_at.desc())
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmQuote:
        row = CrmQuote(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmQuote | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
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


class QuoteLineRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmQuoteLine | None:
        stmt = select(CrmQuoteLine).where(CrmQuoteLine.id == row_id, CrmQuoteLine.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmQuoteLine, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_for_quote(self, ctx: TenantContext, quote_id: UUID):
        stmt = select(CrmQuoteLine).where(
            CrmQuoteLine.quote_id == quote_id,
            CrmQuoteLine.is_deleted.is_(False),
        ).order_by(CrmQuoteLine.line_no)
        stmt = self.apply_crm_filter(stmt, CrmQuoteLine, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmQuoteLine:
        row = CrmQuoteLine(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmQuoteLine | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def delete(self, ctx: TenantContext, row_id: UUID) -> bool:
        row = self.get(ctx, row_id)
        if row is None:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        self.db.flush()
        return True
