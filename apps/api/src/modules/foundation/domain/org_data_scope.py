"""Shared org-scope helpers for platform vs module-admin vs member data visibility.

Rules:
- Platform admin (super_admin / tenant_admin): entire tenant (no company/branch filter).
- Module admin (admin_module_keys): full read/write for that module across the tenant
  (all companies/branches). Entity scopes do not shrink module-admin elevation.
- Module member: scoped_company_ids / session company (+ session branch when branch_scoped).

List vs write company resolution:
- resolve_list_company_id  → None when the user can see multiple/all companies.
  Never pin list APIs to the parked session company alone (CDPL must not hide CT).
- resolve_write_company_id → always a concrete company for create/update.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import false

from core.exceptions import ForbiddenException
from modules.foundation.domain.erp_modules import ADMIN_USER_TYPES
from modules.foundation.domain.value_objects import TenantContext


def is_platform_admin(ctx: TenantContext) -> bool:
    return ctx.user_type in ADMIN_USER_TYPES


def has_module_wide_data_access(ctx: TenantContext, module_key: str) -> bool:
    """True when list/read/write for this module should span the whole tenant.

    Org-assigned module admins get full module data access (all companies), even if
    they also have SecUserOrgScope rows for other member workflows.
    """
    if is_platform_admin(ctx):
        return True
    key = (module_key or "").strip().lower()
    if key and key in ctx.admin_module_keys:
        return True
    # Legacy flags (migration / older tests).
    if key == "procurement" and ctx.procurement_tenant_wide:
        return True
    return bool(key == "hr" and ctx.tenant_wide)


def has_tenant_wide_data_access(ctx: TenantContext, module_key: str | None = None) -> bool:
    """Platform-wide, or module-admin elevation when module_key is provided.

    Without module_key, only platform admins are elevated (HR admin no longer
    bleeds into other modules via a shared tenant_wide flag).
    """
    if is_platform_admin(ctx):
        return True
    if module_key:
        return has_module_wide_data_access(ctx, module_key)
    return False


def has_procurement_tenant_wide_data_access(ctx: TenantContext) -> bool:
    """Compatibility wrapper - procurement module admin or platform."""
    return has_module_wide_data_access(ctx, "procurement")


def effective_company_ids(
    ctx: TenantContext,
    module_key: str | None = None,
) -> list[UUID] | None:
    """Company IDs visible to the user. None means no company filter (tenant-wide).

    Member rules (not elevated):
    - Active session company pins data to that entity (must be in assigned scope).
    - ``all_companies`` uses the full assigned allowlist (never the whole tenant).
    - No session company falls back to the assigned allowlist.
    """
    if module_key:
        if has_module_wide_data_access(ctx, module_key):
            return None
    elif is_platform_admin(ctx):
        return None

    scoped = list(ctx.scoped_company_ids) if ctx.scoped_company_ids else []

    if ctx.all_companies:
        return scoped

    if ctx.company_id is not None:
        if scoped and ctx.company_id not in scoped:
            return []
        if len(scoped) > 1 and ctx.tenant_wide:
            return scoped
        return [ctx.company_id]

    if scoped:
        return scoped
    return []


def resolve_list_company_id(
    ctx: TenantContext,
    company_id: UUID | None,
    *,
    module_key: str,
) -> UUID | None:
    """Optional company filter for list/read APIs.

    Returns None when the caller should see every company they can access for
    this module (platform admin, module-wide admin, or multi-entity org scope).
    Do not pin lists to the parked session company alone.
    """
    if company_id is not None:
        return company_id
    if has_module_wide_data_access(ctx, module_key):
        return None
    ids = effective_company_ids(ctx, module_key=module_key)
    if ids is None:
        return None
    if len(ids) == 0:
        return ctx.company_id
    if len(ids) == 1:
        return ids[0]
    return None


def resolve_write_company_id(
    ctx: TenantContext,
    company_id: UUID | None,
) -> UUID:
    """Concrete company for create/update - always requires a single company."""
    if company_id is not None:
        return company_id
    if ctx.company_id is None:
        raise ForbiddenException("Company context required")
    return ctx.company_id


def apply_company_scope(stmt, model, ctx: TenantContext, *, module_key: str | None = None):
    """Restrict a query to the user's companies unless module/platform elevated."""
    ids = effective_company_ids(ctx, module_key=module_key)
    if ids is None:
        return stmt
    if not ids:
        return stmt.where(false())
    company_col = model.company_id if hasattr(model, "company_id") else model.id
    if len(ids) == 1:
        return stmt.where(company_col == ids[0])
    return stmt.where(company_col.in_(ids))


def apply_branch_scope(
    stmt,
    model,
    ctx: TenantContext,
    *,
    module_key: str,
    branch_scoped: bool = False,
):
    """Apply session branch filter for single-company members only.

    Platform admins, module admins, and multi-entity assignments must not be pinned
    to the session branch — that branch belongs to one company and would hide the
    other assigned entities across HR/master lists.
    """
    if not branch_scoped or not ctx.branch_id or not hasattr(model, "branch_id"):
        return stmt
    if has_module_wide_data_access(ctx, module_key):
        return stmt
    key = (module_key or "").strip().lower()
    if key and key in ctx.admin_module_keys:
        return stmt
    if len(ctx.scoped_company_ids or ()) > 1:
        return stmt
    return stmt.where(model.branch_id == ctx.branch_id)


def apply_org_scope_filter(
    stmt,
    model,
    ctx: TenantContext,
    *,
    module_key: str,
    branch_scoped: bool = False,
):
    """Company + optional branch scope for a module list query (tenant filter separate)."""
    if hasattr(model, "company_id"):
        stmt = apply_company_scope(stmt, model, ctx, module_key=module_key)
    stmt = apply_branch_scope(stmt, model, ctx, module_key=module_key, branch_scoped=branch_scoped)
    return stmt
