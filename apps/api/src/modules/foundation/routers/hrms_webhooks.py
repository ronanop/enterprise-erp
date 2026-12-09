"""Public HRMS → ERP webhook ingress (HMAC; no employee JWT)."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from core.exceptions import AppException
from database.session import get_db
from modules.foundation.hrms_contract import SIGNATURE_HEADER, TENANT_HEADER, TIMESTAMP_HEADER
from modules.foundation.service.hrms_webhook_service import HrmsWebhookService
from shared.schemas import APIResponse

router = APIRouter(prefix="/hrms/webhooks", tags=["HRMS Webhooks"])


class HrmsWebhookEnvelope(BaseModel):
    event_id: str = Field(min_length=1, max_length=120)
    event_type: str = Field(min_length=1, max_length=80)
    occurred_at: str | None = None
    employee_code: str | None = Field(default=None, max_length=50)
    tenant_id: UUID | None = None
    resource: dict[str, Any] = Field(default_factory=dict)
    # Legacy alias — prefer `resource` (FREEZE §0).
    payload: dict[str, Any] | None = None


@router.post("/events", response_model=APIResponse[dict])
async def receive_hrms_event(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    x_tenant_id: Annotated[str | None, Header(alias=TENANT_HEADER)] = None,
    x_hrms_signature: Annotated[str | None, Header(alias=SIGNATURE_HEADER)] = None,
    x_hrms_timestamp: Annotated[str | None, Header(alias=TIMESTAMP_HEADER)] = None,
):
    raw = await request.body()
    try:
        envelope = HrmsWebhookEnvelope.model_validate_json(raw)
    except Exception as exc:  # noqa: BLE001
        raise AppException(f"Invalid webhook JSON: {exc}") from exc

    tenant_raw = x_tenant_id or (str(envelope.tenant_id) if envelope.tenant_id else "")
    if not tenant_raw:
        raise AppException("X-Tenant-Id header or tenant_id in body is required")
    try:
        tenant_id = UUID(tenant_raw)
    except ValueError as exc:
        raise AppException("Invalid tenant id") from exc

    svc = HrmsWebhookService(db)
    svc.verify_signature(
        tenant_id=tenant_id,
        body=raw,
        signature_header=x_hrms_signature,
        timestamp_header=x_hrms_timestamp,
    )
    result = svc.process_event(
        tenant_id=tenant_id,
        envelope=envelope.model_dump(mode="json"),
    )
    db.commit()
    return APIResponse(message="Webhook processed", data=result)
