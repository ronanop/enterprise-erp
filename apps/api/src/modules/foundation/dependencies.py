"""FastAPI dependencies for foundation module."""

from collections.abc import Callable
from typing import Annotated
from uuid import UUID

import redis
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException, UnauthorizedException
from core.redis import SessionStore
from database.session import get_db
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser
from modules.foundation.repository.session_repository import SessionRepository
from modules.foundation.service.rbac_service import RBACService
from security.jwt import JWTService

bearer_scheme = HTTPBearer(auto_error=False)


def get_tenant_context(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    db: Annotated[Session, Depends(get_db)],
) -> TenantContext:
    from modules.foundation.auth_cookies import ACCESS_COOKIE

    token: str | None = None
    if credentials is not None and credentials.credentials:
        token = credentials.credentials
    elif request.cookies.get(ACCESS_COOKIE):
        token = request.cookies.get(ACCESS_COOKIE)
    if not token:
        raise UnauthorizedException("Missing authentication token")
    jwt_service = JWTService()
    payload = jwt_service.decode_token(token, expected_type="access")
    session_id = UUID(payload["session_id"])
    session_repo = SessionRepository(db)
    session = session_repo.get_active(session_id)
    if session is None:
        raise UnauthorizedException("Session expired or revoked")
    store = SessionStore()
    try:
        cached = store.get_session(session_id)
    except redis.RedisError:
        cached = None

    # Access-token session binding on every request (VAPT 7.1.6).
    from core.config import settings

    if settings.access_bind_user_agent:
        issued_ua = (session.user_agent or "").strip()
        current_ua = (request.headers.get("User-Agent") or "").strip()
        if issued_ua and current_ua and issued_ua != current_ua:
            session_repo.revoke(session_id, revoked_by=UUID(payload["sub"]))
            SessionStore().delete_session(session_id)
            raise UnauthorizedException("Session binding mismatch — please sign in again")
    if settings.access_bind_ip:
        issued_ip = (session.ip_address or "").strip()
        current_ip = get_client_ip(request) or ""
        if issued_ip and current_ip and issued_ip != current_ip:
            session_repo.revoke(session_id, revoked_by=UUID(payload["sub"]))
            SessionStore().delete_session(session_id)
            raise UnauthorizedException("Session binding mismatch — please sign in again")

    store = SessionStore()
    cached = store.get_session(session_id)
    if cached is None:
        # Rehydrate Redis from the active DB session instead of hard-failing
        # when the cache TTL elapsed while the JWT/session are still valid.
        cached = {
            "user_id": str(payload["sub"]),
            "tenant_id": str(payload["tenant_id"]),
        }
        try:
            store.set_session(session_id, cached)
        except redis.RedisError:
            pass
    else:
        try:
            store.touch_session(session_id)
        except redis.RedisError:
            pass
    company_id = UUID(cached["company_id"]) if cached.get("company_id") else None
    branch_id = UUID(cached["branch_id"]) if cached.get("branch_id") else None
    all_companies = bool(cached.get("all_companies"))
    user_id = UUID(payload["sub"])
    tenant_id = UUID(payload["tenant_id"])
    user_type = str(payload["user_type"])
    user_row = db.get(SecUser, user_id)
    if user_row is not None and user_row.user_type:
        user_type = user_row.user_type

    if not company_id and not all_companies:
        from modules.foundation.service.org_context_service import OrgContextService

        org_ctx = OrgContextService(db)
        resolved_company, resolved_branch = org_ctx.resolve_company_and_branch(
            user_id=user_id,
            tenant_id=tenant_id,
            user_type=user_type,
        )
        if resolved_company:
            company_id = resolved_company
            branch_id = resolved_branch
            cached = {
                **cached,
                "company_id": str(company_id),
                "branch_id": str(branch_id) if branch_id else None,
            }
            store.set_session(session_id, cached)

    # Company without branch (common after company-only context switch) - fill default branch.
    if company_id and not branch_id:
        from modules.foundation.service.org_context_service import OrgContextService

        resolved_branch = OrgContextService(db).resolve_branch_for_company(
            user_id=user_id,
            tenant_id=tenant_id,
            company_id=company_id,
        )
        if resolved_branch:
            branch_id = resolved_branch
            cached = {
                **cached,
                "company_id": str(company_id),
                "branch_id": str(branch_id),
            }
            store.set_session(session_id, cached)

    from modules.foundation.repository.user_module_repository import UserModuleRepository
    from modules.organization.repository.org_scope_repository import OrgScopeRepository

    scope_rows = OrgScopeRepository(db).list_user_scopes(user_id, tenant_id)
    scoped_company_ids = tuple(sorted({row.company_id for row in scope_rows}))

    admin_module_keys = frozenset(
        UserModuleRepository(db).list_admin_keys_for_user(tenant_id, user_id)
    )
    # Legacy compatibility flags (prefer admin_module_keys + has_module_wide_data_access).
    procurement_tenant_wide = "procurement" in admin_module_keys
    tenant_wide = "hr" in admin_module_keys

    return TenantContext(
        tenant_id=tenant_id,
        user_id=user_id,
        user_type=user_type,
        session_id=session_id,
        company_id=company_id,
        branch_id=branch_id,
        admin_module_keys=admin_module_keys,
        tenant_wide=tenant_wide,
        procurement_tenant_wide=procurement_tenant_wide,
        scoped_company_ids=scoped_company_ids,
        all_companies=all_companies,
    )


def get_current_user(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> SecUser:
    from sqlalchemy import select

    stmt = select(SecUser).where(
        SecUser.id == ctx.user_id,
        SecUser.tenant_id == ctx.tenant_id,
        SecUser.is_deleted.is_(False),
    )
    user = db.scalar(stmt)
    if user is None:
        raise UnauthorizedException("User not found")
    return user


def _module_assignment_unlocks(
    db: Session,
    ctx: TenantContext,
    permission_code: str,
) -> bool:
    """True when the user has a sec_user_module row that unlocks this permission."""
    from sqlalchemy import select

    from modules.foundation.domain.erp_modules import (
        assignment_module_keys_for_permission,
        resolve_erp_module_key,
    )
    from modules.foundation.models.security import SecPermission
    from modules.foundation.repository.user_module_repository import UserModuleRepository

    keys = assignment_module_keys_for_permission(permission_code)
    if not keys:
        # Seeded permission.module when the code prefix is not an ERP module key.
        perm = db.scalar(
            select(SecPermission).where(SecPermission.permission_code == permission_code)
        )
        if perm is not None:
            resolved = resolve_erp_module_key(perm.module)
            if resolved is not None:
                keys = assignment_module_keys_for_permission(f"{resolved}.resource:action")

    # Only module-admin assignments unlock APIs without an explicit SecRole grant.
    # Module members (Give access / custom access roles) must rely on role permissions
    # so Superadmin can restrict Finance / Recruitment / etc.
    from modules.foundation.domain.erp_modules import MODULE_ROLE_ADMIN

    modules = UserModuleRepository(db)
    for module_key in keys:
        row = modules.get_assignment(ctx.tenant_id, ctx.user_id, module_key)
        if row is not None and (row.role or "member") == MODULE_ROLE_ADMIN:
            return True
    return False


def require_permission(permission_code: str) -> Callable:
    def _checker(
        ctx: Annotated[TenantContext, Depends(get_tenant_context)],
        db: Annotated[Session, Depends(get_db)],
    ) -> TenantContext:
        rbac = RBACService(db)
        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return ctx
        if rbac.has_permission(ctx.user_id, ctx.tenant_id, permission_code):
            return ctx

        # Module assignment (member/admin) unlocks that module's APIs so non-ERP-admins
        # can use the modules they were given without a separate role matrix.
        # HR assignment also covers nested HRMS modules (organization / payroll / …).
        if _module_assignment_unlocks(db, ctx, permission_code):
            return ctx

        raise ForbiddenException(f"Missing permission: {permission_code}")

    return _checker


def require_any_permission(*permission_codes: str) -> Callable:
    """Allow access if the user has at least one of the given permissions."""

    def _checker(
        ctx: Annotated[TenantContext, Depends(get_tenant_context)],
        db: Annotated[Session, Depends(get_db)],
    ) -> TenantContext:
        rbac = RBACService(db)
        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return ctx

        for permission_code in permission_codes:
            if rbac.has_permission(ctx.user_id, ctx.tenant_id, permission_code):
                return ctx
            if _module_assignment_unlocks(db, ctx, permission_code):
                return ctx

        codes = ", ".join(permission_codes)
        raise ForbiddenException(f"Missing permission: one of {codes}")

    return _checker


def get_client_ip(request: Request) -> str | None:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return None
