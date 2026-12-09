"""User organization scope repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.org_data_scope import (
    has_tenant_wide_data_access,
    is_platform_admin,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUserOrgScope
from modules.organization.repository.base import utcnow


class OrgScopeRepository:
    def __init__(self, db: Session) -> None:
        self.db = db

    def list_user_scopes(self, user_id: UUID, tenant_id: UUID) -> list[SecUserOrgScope]:
        stmt = select(SecUserOrgScope).where(
            SecUserOrgScope.user_id == user_id,
            SecUserOrgScope.tenant_id == tenant_id,
        )
        return list(self.db.scalars(stmt).all())

    def get_default_scope(self, user_id: UUID, tenant_id: UUID) -> SecUserOrgScope | None:
        stmt = select(SecUserOrgScope).where(
            SecUserOrgScope.user_id == user_id,
            SecUserOrgScope.tenant_id == tenant_id,
            SecUserOrgScope.is_default.is_(True),
        )
        return self.db.scalar(stmt)

    def user_has_company_access(self, ctx: TenantContext, company_id: UUID) -> bool:
        # Platform admins see every company. Module admins without entity scopes keep
        # full company access for shared org APIs. Assigned scopes always win.
        if is_platform_admin(ctx) or has_tenant_wide_data_access(ctx):
            return True
        if ctx.scoped_company_ids:
            return company_id in ctx.scoped_company_ids
        if ctx.admin_module_keys:
            return True
        if ctx.company_id and ctx.company_id == company_id:
            return True
        stmt = select(SecUserOrgScope).where(
            SecUserOrgScope.user_id == ctx.user_id,
            SecUserOrgScope.tenant_id == ctx.tenant_id,
            SecUserOrgScope.company_id == company_id,
        )
        return self.db.scalar(stmt) is not None

    def user_has_branch_access(self, ctx: TenantContext, branch_id: UUID) -> bool:
        """Branch access follows company access — never the parked session branch.

        Cross-entity users must open CT/VAPL branches while Redis still holds
        a CDPL HQ session branch from HRMS entity switching.
        """
        if is_platform_admin(ctx) or ctx.user_type == "company_admin":
            return True
        # Module admins with no entity scopes keep full branch access.
        if ctx.admin_module_keys and not ctx.scoped_company_ids:
            return True
        # Explicit assignment to this branch
        stmt = select(SecUserOrgScope).where(
            SecUserOrgScope.user_id == ctx.user_id,
            SecUserOrgScope.tenant_id == ctx.tenant_id,
            SecUserOrgScope.branch_id == branch_id,
        )
        if self.db.scalar(stmt) is not None:
            return True
        from modules.organization.models.branch import OrgBranch

        branch = self.db.scalar(
            select(OrgBranch).where(
                OrgBranch.id == branch_id,
                OrgBranch.tenant_id == ctx.tenant_id,
                OrgBranch.is_deleted.is_(False),
            )
        )
        if branch is None:
            return False
        return self.user_has_company_access(ctx, branch.company_id)

    def assign_scope(
        self,
        ctx: TenantContext,
        *,
        user_id: UUID,
        company_id: UUID,
        branch_id: UUID | None = None,
        is_default: bool = False,
    ) -> SecUserOrgScope:
        row = SecUserOrgScope(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            user_id=user_id,
            company_id=company_id,
            branch_id=branch_id,
            is_default=is_default,
            assigned_at=utcnow(),
            assigned_by=ctx.user_id,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def delete_user_scopes(self, tenant_id: UUID, user_id: UUID) -> None:
        stmt = select(SecUserOrgScope).where(
            SecUserOrgScope.tenant_id == tenant_id,
            SecUserOrgScope.user_id == user_id,
        )
        for row in self.db.scalars(stmt).all():
            self.db.delete(row)
        self.db.flush()

    def replace_company_scopes(
        self,
        ctx: TenantContext,
        *,
        user_id: UUID,
        company_ids: list[UUID],
        default_company_id: UUID | None = None,
    ) -> list[UUID]:
        """Replace a user's org scopes with one company-level row per selected entity."""
        unique: list[UUID] = []
        seen: set[UUID] = set()
        for company_id in company_ids:
            if company_id in seen:
                continue
            seen.add(company_id)
            unique.append(company_id)
        self.delete_user_scopes(ctx.tenant_id, user_id)
        default_id = (
            default_company_id if default_company_id in seen else (unique[0] if unique else None)
        )
        for company_id in unique:
            self.assign_scope(
                ctx,
                user_id=user_id,
                company_id=company_id,
                branch_id=None,
                is_default=company_id == default_id,
            )
        return unique
