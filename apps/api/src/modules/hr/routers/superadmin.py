"""HRMS Superadmin Panel API ΓÇö assign employees as HR Admins."""

from collections.abc import Callable
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException
from modules.foundation.dependencies import get_tenant_context
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.service.rbac_service import RBACService
from modules.hr.dependencies import get_db
from modules.hr.permissions import HR_SUPERADMIN_PERMISSION
from modules.hr.schemas import (
    HrAccessRoleRecord,
    HrAccessRoleUpdateRequest,
    HrAccessRoleUpsertRequest,
    HrActivityLogRecord,
    HrAdminAccessRoleRequest,
    HrAdminAssignRequest,
    HrAdminEntitiesRequest,
    HrAdminEntityOption,
    HrAdminNavRequest,
    HrAdminPasswordResponse,
    HrAdminRecord,
    HrDataSourcesStatusResponse,
    HrNavAccessRecord,
)
from modules.hr.service.access_role_service import AccessRoleService
from modules.hr.service.hr_module_admin import HrModuleAdminService
from modules.hr.service.superadmin_service import HrSuperadminService
from shared.schemas import APIResponse

superadmin_router = APIRouter(prefix="/superadmin", tags=["HR - Superadmin"])
hr_nav_access_router = APIRouter(tags=["HR - Nav"])


def require_hr_superadmin_access() -> Callable:
    """Allow HR module admins or users with hr.superadmin:manage."""

    def _checker(
        ctx: Annotated[TenantContext, Depends(get_tenant_context)],
        db: Annotated[Session, Depends(get_db)],
    ) -> TenantContext:
        if HrModuleAdminService(db).is_admin(ctx):
            return ctx
        rbac = RBACService(db)
        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return ctx
        if ctx.user_id is not None and rbac.has_permission(
            ctx.user_id, ctx.tenant_id, HR_SUPERADMIN_PERMISSION
        ):
            return ctx
        raise ForbiddenException("HR superadmin or HR module admin access required")

    return _checker


@hr_nav_access_router.get("/nav-access", response_model=APIResponse[HrNavAccessRecord])
def get_my_hr_nav_access(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=HrSuperadminService(db).my_nav_access(ctx))


@superadmin_router.get("/admins", response_model=APIResponse[list[HrAdminRecord]])
def list_hr_admins(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=HrSuperadminService(db).list_admins(ctx))


@superadmin_router.get("/entities", response_model=APIResponse[list[HrAdminEntityOption]])
def list_hr_entities(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=HrSuperadminService(db).list_entities(ctx))


@superadmin_router.get("/access-roles/catalog", response_model=APIResponse[dict])
def access_role_catalog(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    _ = ctx
    return APIResponse(message="OK", data=AccessRoleService(db).catalog())


@superadmin_router.get("/access-roles", response_model=APIResponse[list[HrAccessRoleRecord]])
def list_access_roles(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=AccessRoleService(db).list_roles(ctx))


@superadmin_router.post("/access-roles", response_model=APIResponse[HrAccessRoleRecord])
def create_access_role(
    body: HrAccessRoleUpsertRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = AccessRoleService(db).create(
        ctx,
        role_name=body.role_name,
        description=body.description,
        area_actions=body.area_actions,
        nav_keys=body.nav_keys,
    )
    return APIResponse(message="Access role created", data=data)


@superadmin_router.patch(
    "/access-roles/{role_id}",
    response_model=APIResponse[HrAccessRoleRecord],
)
def update_access_role(
    role_id: UUID,
    body: HrAccessRoleUpdateRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = AccessRoleService(db).update(
        ctx,
        role_id,
        role_name=body.role_name,
        description=body.description,
        area_actions=body.area_actions,
        nav_keys=body.nav_keys,
    )
    return APIResponse(message="Access role updated", data=data)


@superadmin_router.delete("/access-roles/{role_id}", response_model=APIResponse[None])
def delete_access_role(
    role_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    AccessRoleService(db).delete(ctx, role_id)
    return APIResponse(message="Access role deleted", data=None)


@superadmin_router.post("/admins", response_model=APIResponse[HrAdminRecord])
def assign_hr_admin(
    body: HrAdminAssignRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrSuperadminService(db).assign(
        ctx,
        body.employee_id,
        body.company_ids,
        access_role_id=body.access_role_id,
    )
    return APIResponse(message="Employee assigned as HR Admin", data=data)


@superadmin_router.patch("/admins/{employee_id}/entities", response_model=APIResponse[HrAdminRecord])
def set_hr_admin_entities(
    employee_id: UUID,
    body: HrAdminEntitiesRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrSuperadminService(db).set_entities(ctx, employee_id, body.company_ids)
    return APIResponse(message="HR Admin entities updated", data=data)


@superadmin_router.patch("/admins/{employee_id}/nav", response_model=APIResponse[HrAdminRecord])
def set_hr_admin_nav(
    employee_id: UUID,
    body: HrAdminNavRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrSuperadminService(db).set_nav_keys(ctx, employee_id, body.nav_keys)
    return APIResponse(message="HR Admin sidebar menus updated", data=data)


@superadmin_router.patch(
    "/admins/{employee_id}/access-role",
    response_model=APIResponse[HrAdminRecord],
)
def set_hr_admin_access_role(
    employee_id: UUID,
    body: HrAdminAccessRoleRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrSuperadminService(db).set_access_role(ctx, employee_id, body.access_role_id)
    return APIResponse(message="Access role applied", data=data)


@superadmin_router.post(
    "/admins/{employee_id}/reset-password",
    response_model=APIResponse[HrAdminPasswordResponse],
)
def reset_hr_admin_password(
    employee_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrSuperadminService(db).reset_password(ctx, employee_id)
    return APIResponse(message="HR Admin login password generated", data=data)


@superadmin_router.delete("/admins/{employee_id}", response_model=APIResponse[None])
def revoke_hr_admin(
    employee_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    HrSuperadminService(db).revoke(ctx, employee_id)
    return APIResponse(message="HR Admin access revoked", data=None)


@superadmin_router.get("/activity-logs", response_model=APIResponse[list[HrActivityLogRecord]])
def list_activity_logs(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
):
    return APIResponse(message="OK", data=HrSuperadminService(db).list_activity(ctx, limit=limit))


@superadmin_router.get(
    "/data-sources/status",
    response_model=APIResponse[HrDataSourcesStatusResponse],
)
def data_sources_status(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    """Live connectivity for API, DB, Redis, storage, queue, ESS, biometric bridge."""
    _ = ctx
    _ = db
    from modules.hr.service.data_sources_status_service import build_data_sources_status

    return APIResponse(message="OK", data=HrDataSourcesStatusResponse(**build_data_sources_status()))


@superadmin_router.post(
    "/data-sources/biometric-bridge/pull",
    response_model=APIResponse[dict],
)
def biometric_bridge_pull_now(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
    force_full: Annotated[bool, Query()] = True,
):
    """Manually pull punches from the external biometric bridge into local attendance."""
    _ = ctx
    from modules.hr.biometric_bridge.pull_service import BiometricBridgePullService

    try:
        data = BiometricBridgePullService(db).pull(force_full=force_full)
        db.commit()
    except Exception as exc:
        db.rollback()
        return APIResponse(
            message="Biometric bridge pull failed",
            data={"status": "error", "message": str(exc)[:400], "errors": [str(exc)[:240]]},
        )
    return APIResponse(message="OK", data=data)
