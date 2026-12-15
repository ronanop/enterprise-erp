"""Asset → HRMS integration APIs (API key with TTL)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from modules.asset.dependencies import get_db, get_tenant_context
from modules.asset.service.asset_module_admin import AssetModuleAdminService
from modules.asset.service.integration_service import AssetIntegrationService
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

asset_integration_router = APIRouter(
    prefix="/integration", tags=["Asset — Integration"]
)


class RotateKeyBody(BaseModel):
    ttl_days: int | None = Field(
        default=None,
        description="Key lifetime in days: 7, 30, 90, 180, or 365 (default 90).",
    )


def _tenant_from_key(
    db: Annotated[Session, Depends(get_db)],
    x_asset_integration_key: Annotated[
        str | None, Header(alias="X-Asset-Integration-Key")
    ] = None,
    x_tenant_id: Annotated[UUID | None, Header(alias="X-Tenant-Id")] = None,
) -> UUID:
    return AssetIntegrationService(db).resolve_tenant_id(
        x_asset_integration_key, tenant_hint=x_tenant_id
    )


KeyTenantDep = Annotated[UUID, Depends(_tenant_from_key)]


def _ensure_asset_admin(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> TenantContext:
    AssetModuleAdminService(db).ensure_admin(ctx)
    return ctx


AdminCtx = Annotated[TenantContext, Depends(_ensure_asset_admin)]


@asset_integration_router.get("/settings", response_model=APIResponse[dict])
def get_integration_settings(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=AssetIntegrationService(db).get_settings(ctx))


@asset_integration_router.post("/rotate-key", response_model=APIResponse[dict])
def rotate_integration_key(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    body: RotateKeyBody | None = None,
):
    ttl = body.ttl_days if body else None
    return APIResponse(
        message="Created",
        data=AssetIntegrationService(db).rotate_key(ctx, ttl_days=ttl),
    )


@asset_integration_router.post("/test", response_model=APIResponse[dict])
def test_integration(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=AssetIntegrationService(db).test_key(ctx))


@asset_integration_router.get("/health", response_model=APIResponse[dict])
def integration_health(
    tenant_id: KeyTenantDep,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=AssetIntegrationService(db).health(tenant_id))


@asset_integration_router.get("/assigned-it-assets", response_model=APIResponse[dict])
def integration_assigned_it_assets(
    tenant_id: KeyTenantDep,
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=500)] = 100,
    updated_since: datetime | None = None,
    employee_code: str | None = None,
):
    return APIResponse(
        message="OK",
        data=AssetIntegrationService(db).list_assigned_it_assets(
            tenant_id,
            page=page,
            page_size=page_size,
            updated_since=updated_since,
            employee_code=employee_code,
        ),
    )
