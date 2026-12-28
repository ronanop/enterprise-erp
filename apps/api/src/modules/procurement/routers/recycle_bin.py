"""Procurement / SCM recycle bin REST endpoints."""

from io import BytesIO
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.retention import RECYCLE_BIN_DAYS
from modules.procurement.dependencies import get_db
from modules.procurement.service.recycle_bin_service import (
    SCM_ENTITY_TYPES,
    ProcurementRecycleBinService,
)
from shared.schemas import APIResponse

recycle_bin_router = APIRouter(prefix="/recycle-bin", tags=["Procurement - Recycle Bin"])

EntityType = Literal["attachment", "order"]


class RecycleBinItemResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    entity_type: str
    display_name: str
    company_id: UUID | None = None
    deleted_at: str | None = None
    deleted_by: UUID | None = None
    days_remaining: int = 0
    meta: dict | None = None


class RecycleBinListResponse(BaseModel):
    items: list[RecycleBinItemResponse]
    retention_days: int = RECYCLE_BIN_DAYS
    entity_types: list[str] = list(SCM_ENTITY_TYPES)


class RecycleBinPreviewResponse(BaseModel):
    item: RecycleBinItemResponse
    fields: list[dict[str, str]]
    lines: list[dict[str, str]]
    attachments: list[dict[str, Any]]
    parent: dict[str, Any] | None = None


def _attachment_file_response(download):
    from shared.upload_safety import content_disposition_type

    media = download.content_type or "application/octet-stream"
    disposition = content_disposition_type(download.file_name, download.content_type)
    headers = {"X-Content-Type-Options": "nosniff"}
    if download.path is not None:
        return FileResponse(
            path=download.path,
            filename=download.file_name,
            media_type=media,
            content_disposition_type=disposition,
            headers=headers,
        )
    return StreamingResponse(
        BytesIO(download.content or b""),
        media_type=media,
        headers={
            **headers,
            "Content-Disposition": f'{disposition}; filename="{download.file_name}"',
        },
    )


@recycle_bin_router.get("", response_model=APIResponse[RecycleBinListResponse])
def list_recycle_bin(
    ctx: Annotated[TenantContext, Depends(require_permission("procurement.order:read"))],
    db: Annotated[Session, Depends(get_db)],
    entity_type: EntityType | None = None,
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=200, ge=1, le=500),
):
    items = ProcurementRecycleBinService(db).list_items(
        ctx, entity_type=entity_type, q=q, limit=limit
    )
    return APIResponse(message="OK", data=RecycleBinListResponse(items=items))


@recycle_bin_router.get("/attachment/{row_id}/content")
def download_recycle_bin_attachment(
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("procurement.order:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    download = ProcurementRecycleBinService(db).resolve_attachment_download(ctx, row_id)
    return _attachment_file_response(download)


@recycle_bin_router.get(
    "/{entity_type}/{row_id}",
    response_model=APIResponse[RecycleBinPreviewResponse],
)
def get_recycle_bin_item(
    entity_type: EntityType,
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("procurement.order:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    preview = ProcurementRecycleBinService(db).get_preview(ctx, entity_type, row_id)
    return APIResponse(message="OK", data=preview)


@recycle_bin_router.post(
    "/{entity_type}/{row_id}/restore",
    response_model=APIResponse[RecycleBinItemResponse],
)
def restore_recycle_bin_item(
    entity_type: EntityType,
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("procurement.order:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    item = ProcurementRecycleBinService(db).restore(ctx, entity_type, row_id)
    return APIResponse(message="Restored", data=item)


@recycle_bin_router.delete("/{entity_type}/{row_id}", response_model=APIResponse[dict])
def permanent_delete_recycle_bin_item(
    entity_type: EntityType,
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("procurement.order:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    ProcurementRecycleBinService(db).permanent_delete(ctx, entity_type, row_id)
    return APIResponse(
        message="Permanently removed",
        data={"id": str(row_id), "entity_type": entity_type},
    )
