"""Admin Approval Settings — configurable SLA windows per approval type."""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from database.session import get_db
from modules.foundation.dependencies import get_tenant_context
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.schemas import (
    ApprovalSlaItemResponse,
    ApprovalSlaReplaceRequest,
)
from modules.foundation.service.approval_sla_service import ApprovalSlaService
from shared.schemas import APIResponse

router = APIRouter(prefix="/approval-sla", tags=["Approval Settings"])


@router.get("", response_model=APIResponse[list[ApprovalSlaItemResponse]])
def list_approval_sla(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[list[ApprovalSlaItemResponse]]:
    rows = ApprovalSlaService(db).list_effective(ctx, require_admin=True)
    return APIResponse(
        message="OK",
        data=[ApprovalSlaItemResponse.model_validate(row) for row in rows],
    )


@router.put("", response_model=APIResponse[list[ApprovalSlaItemResponse]])
def replace_approval_sla(
    body: ApprovalSlaReplaceRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[list[ApprovalSlaItemResponse]]:
    rows = ApprovalSlaService(db).replace_all(
        ctx, [item.model_dump() for item in body.items]
    )
    db.commit()
    return APIResponse(
        message="Approval Settings saved",
        data=[ApprovalSlaItemResponse.model_validate(row) for row in rows],
    )


@router.post("/reset", response_model=APIResponse[list[ApprovalSlaItemResponse]])
def reset_approval_sla(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[list[ApprovalSlaItemResponse]]:
    rows = ApprovalSlaService(db).reset_defaults(ctx)
    db.commit()
    return APIResponse(
        message="Approval Settings reset to defaults",
        data=[ApprovalSlaItemResponse.model_validate(row) for row in rows],
    )
