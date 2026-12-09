"""CRM sales target endpoints (admin-only)."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from modules.crm.dependencies import get_db
from modules.crm.schemas import (
    SalesTargetBulkUpsert,
    SalesTargetComparisonRow,
    SalesTargetResponse,
    SalesTargetUpsert,
)
from modules.crm.service.sales_target_service import SalesTargetService, current_fiscal_year
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

sales_targets_router = APIRouter(prefix="/sales-targets", tags=["CRM - Sales Targets"])


@sales_targets_router.get("", response_model=APIResponse[list[SalesTargetResponse]])
def list_sales_targets(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.report:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    fiscal_year: int | None = None,
    quarter: str | None = None,
):
    rows = SalesTargetService(db).list(
        ctx, company_id, fiscal_year=fiscal_year, quarter=quarter
    )
    return APIResponse(message="OK", data=rows)


@sales_targets_router.get(
    "/comparison",
    response_model=APIResponse[list[SalesTargetComparisonRow]],
)
def sales_target_comparison(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.report:read"))],
    db: Annotated[Session, Depends(get_db)],
    fiscal_year: int | None = Query(default=None),
    quarter: str = Query(default="Q1"),
    company_id: UUID | None = None,
):
    fy = fiscal_year or current_fiscal_year()
    rows = SalesTargetService(db).comparison(
        ctx, fiscal_year=fy, quarter=quarter, company_id=company_id
    )
    return APIResponse(message="OK", data=rows)


@sales_targets_router.put("", response_model=APIResponse[SalesTargetResponse])
def upsert_sales_target(
    body: SalesTargetUpsert,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.report:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    row = SalesTargetService(db).upsert(ctx, **body.model_dump())
    return APIResponse(message="OK", data=row)


@sales_targets_router.post("/bulk", response_model=APIResponse[list[SalesTargetResponse]])
def bulk_upsert_sales_targets(
    body: SalesTargetBulkUpsert,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.report:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    rows = SalesTargetService(db).bulk_upsert(
        ctx,
        [item.model_dump() for item in body.items],
    )
    return APIResponse(message="OK", data=rows)


@sales_targets_router.delete("/{target_id}", response_model=APIResponse[dict[str, str]])
def delete_sales_target(
    target_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.report:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    SalesTargetService(db).delete(ctx, target_id)
    return APIResponse(message="OK", data={"id": str(target_id)})
