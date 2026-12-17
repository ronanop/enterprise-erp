"""My Jobs - team-routed approval task REST endpoints."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from modules.crm.dependencies import PaginationParams, get_db, get_pagination, paginate
from modules.crm.schemas import (
    ApprovalTaskDecisionRequest,
    ApprovalTaskRespondRequest,
    ApprovalTaskResponse,
    CrmApprovalUserOption,
)
from modules.crm.service import ApprovalTaskService
from core.exceptions import ForbiddenException
from modules.foundation.dependencies import (
    _module_assignment_unlocks,
    get_tenant_context,
    require_permission,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.service.rbac_service import RBACService
from shared.schemas import APIResponse

my_jobs_router = APIRouter(prefix="/my-jobs", tags=["CRM - My Jobs"])

_ADMIN_TYPES = frozenset({"super_admin", "tenant_admin"})


def _has_my_jobs_permission(db: Session, ctx: TenantContext, code: str) -> bool:
    if ctx.user_type in _ADMIN_TYPES:
        return True
    if RBACService(db).has_permission(ctx.user_id, ctx.tenant_id, code):
        return True
    return _module_assignment_unlocks(db, ctx, code)


@my_jobs_router.get("/approval-users", response_model=APIResponse[list[CrmApprovalUserOption]])
def list_approval_users(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.my_jobs:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    rows = ApprovalTaskService(db).list_approval_user_options(ctx)
    return APIResponse(
        message="OK",
        data=[CrmApprovalUserOption(**row) for row in rows],
    )


@my_jobs_router.get("/inbox", response_model=APIResponse[list[dict]])
def list_approval_inbox(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
):
    """Any signed-in user may load their own CRM approval inbox (cross-module My Jobs)."""
    rows = ApprovalTaskService(db).list_inbox_for_user(ctx, limit=limit)
    return APIResponse(message="OK", data=rows)


@my_jobs_router.get("", response_model=APIResponse[list[ApprovalTaskResponse]])
def list_my_jobs(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
    pagination: Annotated[PaginationParams, Depends(get_pagination)],
    company_id: UUID | None = None,
    team_role: Annotated[str | None, Query(max_length=50)] = None,
    status: Annotated[str | None, Query(max_length=40)] = None,
    mine: bool = True,
    entity_type: Annotated[str | None, Query(max_length=50)] = None,
    entity_id: UUID | None = None,
):
    """List CRM My Jobs.

    Cross-module: any authenticated user can list *their own* assigned tasks
    (``mine=true``). Tenant-wide browse requires CRM/ERP admin (not merely a
    CRM module member) — otherwise company-scoped browse returns empty for
    assignees who have no sales-account grants.
    """
    from modules.crm.service.crm_module_admin import CrmModuleAdminService

    privileged = _has_my_jobs_permission(db, ctx, "crm.my_jobs:read")
    is_crm_admin = CrmModuleAdminService(db).is_admin(ctx)
    if mine:
        my_tasks_only = True
    elif is_crm_admin:
        my_tasks_only = False
    elif privileged:
        # Module members asking for the full inbox get their personal queue
        # instead of an empty company-scoped browse.
        my_tasks_only = True
    else:
        raise ForbiddenException("Missing permission: crm.my_jobs:read")
    svc = ApprovalTaskService(db)
    rows = svc.list(
        ctx,
        company_id=company_id,
        team_role=team_role,
        status=status,
        my_tasks_only=my_tasks_only,
        entity_type=entity_type,
        entity_id=entity_id,
    )
    return APIResponse(message="OK", data=paginate(svc.serialize_tasks(rows), pagination))


@my_jobs_router.get("/{task_id}", response_model=APIResponse[ApprovalTaskResponse])
def get_my_job(
    task_id: UUID,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    """Assignees can open their task without a CRM module assignment."""
    svc = ApprovalTaskService(db)
    return APIResponse(message="OK", data=svc.serialize_task(svc.get(ctx, task_id)))


@my_jobs_router.post("/{task_id}/respond", response_model=APIResponse[ApprovalTaskResponse])
def respond_my_job(
    task_id: UUID,
    body: ApprovalTaskRespondRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    """BOQ/SOW: confirm within 1 hour whether the document can be submitted."""
    svc = ApprovalTaskService(db)
    row = svc.respond(ctx, task_id, can_submit=body.can_submit, reason=body.reason)
    return APIResponse(message="Response recorded", data=svc.serialize_task(row))


@my_jobs_router.post("/{task_id}/decide", response_model=APIResponse[ApprovalTaskResponse])
def decide_my_job(
    task_id: UUID,
    body: ApprovalTaskDecisionRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    """Decide an assigned job. Service enforces assignee / admin rules."""
    svc = ApprovalTaskService(db)
    row = svc.decide(
        ctx,
        task_id,
        decision=body.decision,
        remark=body.remark,
        freight=body.freight,
        freight_medium=body.freight_medium,
        freight_weight_kg=body.freight_weight_kg,
        freight_insurance=body.freight_insurance,
        supporting_items=body.supporting_items,
        service_plan=body.service_plan,
        file_name=body.file_name,
        content_base64=body.content_base64,
        content_type=body.content_type,
        file_path=body.file_path,
        files=body.files,
    )
    return APIResponse(message="OK", data=svc.serialize_task(row))
