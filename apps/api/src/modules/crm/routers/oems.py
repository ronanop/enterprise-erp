"""CRM OEM partner master REST endpoints."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from modules.crm.dependencies import (
    extract_update_fields,
    get_db,
)
from modules.crm.schemas import OemCreate, OemResponse, OemUpdate
from modules.crm.service.oem_service import OemService
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

oems_router = APIRouter(prefix="/oems", tags=["CRM - OEMs"])


class OemSeedRequest(BaseModel):
    names: list[str] = Field(default_factory=list)
    company_id: UUID | None = None


class OemSeedResult(BaseModel):
    created: int
    skipped: int


@oems_router.get("", response_model=APIResponse[list[OemResponse]])
def list_oems(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    active_only: bool = False,
):
    # Full master catalog — pagination was truncating past 200 and hiding new OEMs.
    rows = OemService(db).list(ctx, company_id, active_only=active_only)
    return APIResponse(message="OK", data=rows)


@oems_router.get("/names", response_model=APIResponse[list[str]])
def list_oem_names(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
):
    """Active OEM name list for lead forms (tenant-scoped, deduped)."""
    return APIResponse(message="OK", data=OemService(db).list_active_names(ctx, company_id))


@oems_router.post("/seed-stock", response_model=APIResponse[OemSeedResult])
def seed_oem_stock(
    body: OemSeedRequest,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:create"))],
    db: Annotated[Session, Depends(get_db)],
):
    result = OemService(db).seed_stock(ctx, body.names, body.company_id)
    return APIResponse(message="OK", data=OemSeedResult(**result))


@oems_router.post("", response_model=APIResponse[OemResponse])
def create_oem(
    body: OemCreate,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:create"))],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=OemService(db).create(ctx, **body.model_dump()))


@oems_router.get("/{oem_id}", response_model=APIResponse[OemResponse])
def get_oem(
    oem_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=OemService(db).get(ctx, oem_id))


@oems_router.patch("/{oem_id}", response_model=APIResponse[OemResponse])
def update_oem(
    oem_id: UUID,
    body: OemUpdate,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="OK",
        data=OemService(db).update(ctx, oem_id, **extract_update_fields(body)),
    )


@oems_router.delete("/{oem_id}", response_model=APIResponse[None])
def delete_oem(
    oem_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    OemService(db).soft_delete(ctx, oem_id)
    return APIResponse(message="OK", data=None)
