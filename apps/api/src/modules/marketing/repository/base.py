"""Marketing repository base utilities."""

from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.org_data_scope import (
    apply_org_scope_filter,
)
from modules.foundation.domain.org_data_scope import (
    resolve_list_company_id as shared_resolve_list_company_id,
)
from modules.foundation.domain.org_data_scope import (
    resolve_write_company_id as shared_resolve_write_company_id,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.organization.repository.base import OrgScopedRepository

MODULE_KEY = "marketing"


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class MktScopedRepository(OrgScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    @staticmethod
    def apply_mkt_filter(stmt, model, ctx: TenantContext, *, branch_scoped: bool = False):
        stmt = MktScopedRepository.apply_tenant_filter(stmt, model, ctx)
        return apply_org_scope_filter(
            stmt, model, ctx, module_key=MODULE_KEY, branch_scoped=branch_scoped
        )

    def get_by_id(self, model, ctx: TenantContext, row_id: UUID, *, branch_scoped: bool = False):
        stmt = select(model).where(model.id == row_id, model.is_deleted.is_(False))
        stmt = self.apply_mkt_filter(stmt, model, ctx, branch_scoped=branch_scoped)
        return self.db.scalar(stmt)

    def list_by_company(
        self,
        model,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        branch_scoped: bool = False,
    ):
        """List rows for one company, or all visible companies when company_id is None.

        Module admins / platform admins resolve list company as None (tenant-wide).
        Never use ``company_id == None`` SQL — that hides every real row.
        """
        stmt = select(model).where(model.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(model.company_id == company_id)
        stmt = self.apply_mkt_filter(stmt, model, ctx, branch_scoped=branch_scoped)
        return list(self.db.scalars(stmt).all())

    def create_row(self, model, ctx: TenantContext, **fields):
        row = model(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update_row(self, model, ctx: TenantContext, row_id: UUID, **fields):
        row = self.get_by_id(model, ctx, row_id)
        if row is None:
            return None
        for key, value in fields.items():
            if value is not None:
                setattr(row, key, value)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete_row(self, model, ctx: TenantContext, row_id: UUID):
        row = self.get_by_id(model, ctx, row_id)
        if row is None:
            return None
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    @staticmethod
    def resolve_list_company_id(ctx: TenantContext, company_id: UUID | None) -> UUID | None:
        """Optional company filter for list/read APIs (never session-pin alone)."""
        if company_id is not None:
            MktScopedRepository.ensure_company_access(ctx, company_id, module_key=MODULE_KEY)
        return shared_resolve_list_company_id(ctx, company_id, module_key=MODULE_KEY)

    @staticmethod
    def resolve_company_id(ctx: TenantContext, company_id: UUID | None) -> UUID:
        """Concrete company for create/update - always requires a single company."""
        if company_id is not None:
            MktScopedRepository.ensure_company_access(ctx, company_id, module_key=MODULE_KEY)
            return company_id
        return shared_resolve_write_company_id(ctx, None)
