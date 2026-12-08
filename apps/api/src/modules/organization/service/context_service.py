"""Organization context switching service."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException, NotFoundException
from core.redis import SessionStore
from modules.foundation.domain.org_data_scope import (
    has_module_wide_data_access,
    has_tenant_wide_data_access,
    is_platform_admin,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.organization.repository.company_repository import CompanyRepository
from modules.organization.repository.org_scope_repository import OrgScopeRepository
from modules.organization.service.org_scope_validator import OrgScopeValidator

ORGANIZATION_MODULE_KEY = "organization"


class OrgContextService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._scopes = OrgScopeRepository(db)
        self._companies = CompanyRepository(db)
        self._validator = OrgScopeValidator(db)
        self._audit = PlatformAuditFacade(db)
        self._store = SessionStore()

    def get_context(self, ctx: TenantContext) -> dict:
        return {
            "tenant_id": str(ctx.tenant_id),
            "user_id": str(ctx.user_id),
            "company_id": str(ctx.company_id) if ctx.company_id else None,
            "branch_id": str(ctx.branch_id) if ctx.branch_id else None,
            "user_type": ctx.user_type,
            "all_companies": ctx.all_companies,
        }

    def list_accessible_companies(self, ctx: TenantContext):
        elevated = (
            is_platform_admin(ctx)
            or has_module_wide_data_access(ctx, ORGANIZATION_MODULE_KEY)
            or has_module_wide_data_access(ctx, "hr")
            or self._is_hr_admin(ctx)
        )
        if elevated:
            return self._companies.list_companies(ctx)

        scopes = self._scopes.list_user_scopes(ctx.user_id, ctx.tenant_id)
        company_ids = {s.company_id for s in scopes}
        if not company_ids:
            return self._companies.list_permitted_companies(ctx)

        companies = []
        seen: set[UUID] = set()
        for company_id in company_ids:
            if company_id in seen:
                continue
            company = self._companies.get_by_id(ctx, company_id)
            if company is not None:
                companies.append(company)
                seen.add(company_id)
        # Stale scopes (company wiped/re-imported) must not leave the entity dropdown empty.
        if not companies:
            return self._companies.list_permitted_companies(ctx)
        return companies

    def list_accessible_branches(self, ctx: TenantContext, company_id: UUID):
        from modules.organization.repository.branch_repository import BranchRepository

        self._validator.validate_company_access(ctx, company_id)
        return BranchRepository(self._db).list_branches(ctx, company_id=company_id)

    def _persist_session_org_context(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None,
        branch_id: UUID | None,
        all_companies: bool,
    ) -> None:
        """Entity switch is Redis-backed; fail loudly if the write does not stick."""
        from core.exceptions import RedisUnavailableException

        if not ctx.session_id:
            raise RedisUnavailableException(
                "No active session for entity switch. Sign in again."
            )
        payload = {
            "user_id": str(ctx.user_id),
            "tenant_id": str(ctx.tenant_id),
            "company_id": str(company_id) if company_id else None,
            "branch_id": str(branch_id) if branch_id else None,
            "all_companies": bool(all_companies),
        }
        self._store.set_session(ctx.session_id, payload)
        cached = self._store.get_session(ctx.session_id)
        if cached is None:
            raise RedisUnavailableException(
                "Entity switch needs Redis. Start local Redis on port 6379, then try again."
            )
        if bool(cached.get("all_companies")) != bool(all_companies):
            raise RedisUnavailableException(
                "Entity switch did not save. Start local Redis on port 6379, then try again."
            )
        if not all_companies:
            cached_company = cached.get("company_id")
            if str(cached_company or "") != str(company_id or ""):
                raise RedisUnavailableException(
                    "Entity switch did not save. Start local Redis on port 6379, then try again."
                )

    def switch_context(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        branch_id: UUID | None = None,
        all_companies: bool = False,
    ) -> dict:
        if all_companies:
            self._assert_can_use_all_companies(ctx)
            self._persist_session_org_context(
                ctx,
                company_id=None,
                branch_id=None,
                all_companies=True,
            )
            self._audit.log_security_event(
                tenant_id=ctx.tenant_id,
                event_type="auth.context_switch",
                user_id=ctx.user_id,
                details_json={"all_companies": True},
            )
            return {"company_id": None, "branch_id": None, "all_companies": True}

        if company_id is None:
            raise NotFoundException("Company not found")
        company = self._companies.get_by_id(ctx, company_id)
        if company is None:
            raise NotFoundException("Company not found")
        self._validator.validate_company_access(ctx, company_id)
        if branch_id is None:
            from modules.foundation.service.org_context_service import OrgContextService

            branch_id = OrgContextService(self._db).resolve_branch_for_company(
                user_id=ctx.user_id,
                tenant_id=ctx.tenant_id,
                company_id=company_id,
            )
        if branch_id:
            self._validator.validate_branch_access(ctx, branch_id)

        self._persist_session_org_context(
            ctx,
            company_id=company_id,
            branch_id=branch_id,
            all_companies=False,
        )
        self._audit.log_security_event(
            tenant_id=ctx.tenant_id,
            event_type="auth.context_switch",
            user_id=ctx.user_id,
            details_json={
                "company_id": str(company_id),
                "branch_id": str(branch_id) if branch_id else None,
                "all_companies": False,
            },
        )
        return {
            "company_id": str(company_id),
            "branch_id": str(branch_id) if branch_id else None,
            "all_companies": False,
        }

    def _is_hr_admin(self, ctx: TenantContext) -> bool:
        from modules.hr.service.hr_module_admin import HrModuleAdminService

        return HrModuleAdminService(self._db).has_hr_admin_role(ctx.tenant_id, ctx.user_id)

    def _assert_can_use_all_companies(self, ctx: TenantContext) -> None:
        """All-entities mode is for elevated users or members with 2+ assigned entities."""
        if is_platform_admin(ctx) or has_tenant_wide_data_access(ctx):
            return
        if ctx.admin_module_keys:
            return
        company_ids = {row.company_id for row in self._scopes.list_user_scopes(ctx.user_id, ctx.tenant_id)}
        if len(company_ids) >= 2:
            return
        raise ForbiddenException(
            "All entities is only available when you are assigned more than one company"
        )
