"""Superadmin Asset Data routes — external Asset API sync + browse."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.dependencies import get_db
from modules.hr.routers.superadmin import require_hr_superadmin_access
from modules.hr.schemas import (
    HrAssetDataListResponse,
    HrAssetDataStatusResponse,
    HrAssetSyncRunRecord,
)
from modules.hr.service.asset_data_service import AssetDataService
from shared.schemas import APIResponse

superadmin_asset_data_router = APIRouter(
    prefix="/superadmin/asset-data",
    tags=["HR - Superadmin Asset Data"],
)


@superadmin_asset_data_router.get("/status", response_model=APIResponse[HrAssetDataStatusResponse])
def asset_data_status(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=AssetDataService(db).status(ctx))


@superadmin_asset_data_router.post("/sync", response_model=APIResponse[HrAssetSyncRunRecord])
def asset_data_sync(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    run = AssetDataService(db).sync(ctx)
    return APIResponse(message="Asset data synced", data=run)


@superadmin_asset_data_router.get("/assets", response_model=APIResponse[HrAssetDataListResponse])
def asset_data_assets(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
    employee_code: Annotated[str | None, Query()] = None,
    search: Annotated[str | None, Query()] = None,
    active_only: Annotated[bool, Query()] = True,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
):
    data = AssetDataService(db).list_assets(
        ctx,
        employee_code=employee_code,
        search=search,
        active_only=active_only,
        page=page,
        page_size=page_size,
    )
    return APIResponse(message="OK", data=data)
