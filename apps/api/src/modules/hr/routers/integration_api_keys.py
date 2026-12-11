"""Superadmin + public integration API key routes."""

from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.dependencies import get_db
from modules.hr.routers.superadmin import require_hr_superadmin_access
from modules.hr.schemas import (
    HrIntegrationApiKeyCreateRequest,
    HrIntegrationApiKeyCreated,
    HrIntegrationApiKeyRecord,
    HrIntegrationAttendanceResponse,
    HrIntegrationCalendarResponse,
    HrIntegrationCancelRequest,
    HrIntegrationCatalog,
    HrIntegrationCorrectionCreateRequest,
    HrIntegrationEmployeesResponse,
    HrIntegrationLeaveCreateRequest,
    HrIntegrationOnDutyCreateRequest,
    HrIntegrationRequestsResponse,
    HrIntegrationWfhCreateRequest,
    HrIntegrationWriteResponse,
)
from modules.hr.service.integration_api_key_service import HrIntegrationApiKeyService
from modules.hr.service.integration_write_service import HrIntegrationWriteService
from shared.schemas import APIResponse


def _write_response(data: dict) -> HrIntegrationWriteResponse:
    return HrIntegrationWriteResponse(
        id=str(data.get("id") or ""),
        external_id=data.get("external_id"),
        document_number=data.get("document_number"),
        employee_code=data.get("employee_code"),
        status=str(data.get("status") or ""),
        request_type=data.get("request_type"),
        start_date=str(data["start_date"]) if data.get("start_date") is not None else None,
        end_date=str(data["end_date"]) if data.get("end_date") is not None else None,
        days_count=data.get("days_count"),
        portion=data.get("portion"),
        field_name=data.get("field_name"),
        new_value=data.get("new_value"),
    )

superadmin_api_keys_router = APIRouter(
    prefix="/superadmin/api-keys",
    tags=["HR - Superadmin API Keys"],
)

integration_public_router = APIRouter(
    prefix="/integration",
    tags=["HR - Integration"],
)


@superadmin_api_keys_router.get("/catalog", response_model=APIResponse[HrIntegrationCatalog])
def get_integration_catalog(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    _ = ctx
    return APIResponse(message="OK", data=HrIntegrationApiKeyService(db).catalog())


@superadmin_api_keys_router.get("", response_model=APIResponse[list[HrIntegrationApiKeyRecord]])
def list_integration_api_keys(
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=HrIntegrationApiKeyService(db).list_keys(ctx))


@superadmin_api_keys_router.post("", response_model=APIResponse[HrIntegrationApiKeyCreated])
def create_integration_api_key(
    body: HrIntegrationApiKeyCreateRequest,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    data = HrIntegrationApiKeyService(db).create(
        ctx,
        name=body.name,
        endpoints=body.endpoints,
        fields=body.fields,
        company_ids=body.company_ids,
        notes=body.notes,
        expires_at=body.expires_at,
        ttl_days=body.ttl_days,
        attendance_limit=body.attendance_limit,
    )
    return APIResponse(message="API key created — copy it now; it will not be shown again", data=data)


@superadmin_api_keys_router.delete("/{key_id}", response_model=APIResponse[None])
def revoke_integration_api_key(
    key_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_hr_superadmin_access())],
    db: Annotated[Session, Depends(get_db)],
):
    HrIntegrationApiKeyService(db).revoke(ctx, key_id)
    return APIResponse(message="API key revoked", data=None)


@integration_public_router.get("/employees", response_model=APIResponse[HrIntegrationEmployeesResponse])
def integration_list_employees(
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=500)] = 100,
):
    service = HrIntegrationApiKeyService(db)
    key = service.resolve_key(x_hrms_api_key)
    rows, total = service.list_employees(key, page=page, page_size=page_size)
    fields = list(key.fields or [])
    # geofence rides along with the branch selection — declare it so
    # consumers know the extra block is part of the contract.
    if "geofence" not in fields and any("geofence" in r.data for r in rows):
        fields = [*fields, "geofence"]
    return APIResponse(
        message="OK",
        data=HrIntegrationEmployeesResponse(
            total=total,
            page=page,
            page_size=page_size,
            fields=fields,
            rows=rows,
        ),
    )


@integration_public_router.get("/attendance", response_model=APIResponse[HrIntegrationAttendanceResponse])
def integration_list_attendance(
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int | None, Query(ge=1, le=5000)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
):
    service = HrIntegrationApiKeyService(db)
    key = service.resolve_key(x_hrms_api_key)
    rows, total, limit = service.list_attendance(
        key,
        page=page,
        page_size=page_size,
        date_from=date_from,
        date_to=date_to,
    )
    effective_page_size = page_size if page_size is not None else limit
    effective_page_size = max(1, min(int(effective_page_size), limit))
    return APIResponse(
        message="OK",
        data=HrIntegrationAttendanceResponse(
            total=total,
            page=page,
            page_size=effective_page_size,
            limit=limit,
            date_from=date_from.isoformat() if date_from else None,
            date_to=date_to.isoformat() if date_to else None,
            rows=rows,
        ),
    )


@integration_public_router.get("/calendar", response_model=APIResponse[HrIntegrationCalendarResponse])
def integration_list_calendar(
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    year: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    date_from: Annotated[date | None, Query()] = None,
    date_to: Annotated[date | None, Query()] = None,
    status: Annotated[str | None, Query(description="published | draft | archived | all")] = None,
):
    """Holiday calendars + flat holiday dates for ERP / employee-app sync."""
    service = HrIntegrationApiKeyService(db)
    key = service.resolve_key(x_hrms_api_key)
    calendars, holidays = service.list_calendar(
        key,
        year=year,
        date_from=date_from,
        date_to=date_to,
        status=status,
    )
    return APIResponse(
        message="OK",
        data=HrIntegrationCalendarResponse(
            total=len(holidays),
            year=year,
            date_from=date_from.isoformat() if date_from else None,
            date_to=date_to.isoformat() if date_to else None,
            status=(status or "published").strip().lower() or "published",
            calendars=calendars,
            holidays=holidays,
        ),
    )


@integration_public_router.get("/requests", response_model=APIResponse[HrIntegrationRequestsResponse])
def integration_list_requests(
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=500)] = 100,
    request_type: Annotated[str | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    updated_since: Annotated[datetime | None, Query()] = None,
    employee_code: Annotated[str | None, Query()] = None,
):
    """ESS / employee-app poll surface for leave, OD, WFH, regularization, Comp Off status."""
    service = HrIntegrationApiKeyService(db)
    key = service.resolve_key(x_hrms_api_key)
    rows, total = service.list_requests(
        key,
        page=page,
        page_size=page_size,
        request_type=request_type,
        status=status,
        updated_since=updated_since,
        employee_code=employee_code,
    )
    return APIResponse(
        message="OK",
        data=HrIntegrationRequestsResponse(
            total=total,
            page=page,
            page_size=page_size,
            request_type=request_type,
            status=status,
            updated_since=updated_since.isoformat() if updated_since else None,
            rows=rows,
        ),
    )


# ── ERP hub writes (additive; scoped by API key write endpoints) ─────────────


@integration_public_router.post(
    "/leave-requests",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_create_leave(
    body: HrIntegrationLeaveCreateRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if not (idempotency_key or "").strip() and not (body.external_id or "").strip():
        from core.exceptions import ValidationException

        raise ValidationException("Idempotency-Key header (or body.external_id) is required")
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).create_leave(
        key,
        employee_code=body.employee_code,
        leave_type_code=body.leave_type_code,
        start_date=body.start_date,
        end_date=body.end_date,
        days_count=body.days_count,
        reason=body.reason,
        external_id=body.external_id,
        idempotency_key=idempotency_key,
        submit=body.submit,
    )
    return APIResponse(message="Leave request created", data=_write_response(data))


@integration_public_router.post(
    "/leave-requests/{row_id}/cancel",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_cancel_leave(
    row_id: UUID,
    body: HrIntegrationCancelRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
):
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).cancel_leave(key, row_id, reason=body.reason)
    return APIResponse(message="Leave request cancelled", data=_write_response(data))


@integration_public_router.post(
    "/on-duty-requests",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_create_on_duty(
    body: HrIntegrationOnDutyCreateRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if not (idempotency_key or "").strip() and not (body.external_id or "").strip():
        from core.exceptions import ValidationException

        raise ValidationException("Idempotency-Key header (or body.external_id) is required")
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).create_on_duty(
        key,
        employee_code=body.employee_code,
        duty_date=body.duty_date,
        end_date=body.end_date,
        portion=body.portion,
        duty_location=body.duty_location,
        purpose=body.purpose,
        reason=body.reason,
        external_id=body.external_id,
        idempotency_key=idempotency_key,
        submit=body.submit,
    )
    return APIResponse(message="On-duty request created", data=_write_response(data))


@integration_public_router.post(
    "/on-duty-requests/{row_id}/cancel",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_cancel_on_duty(
    row_id: UUID,
    body: HrIntegrationCancelRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
):
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).cancel_on_duty(key, row_id, reason=body.reason)
    return APIResponse(message="On-duty request cancelled", data=_write_response(data))


@integration_public_router.post(
    "/wfh-requests",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_create_wfh(
    body: HrIntegrationWfhCreateRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if not (idempotency_key or "").strip() and not (body.external_id or "").strip():
        from core.exceptions import ValidationException

        raise ValidationException("Idempotency-Key header (or body.external_id) is required")
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).create_wfh(
        key,
        employee_code=body.employee_code,
        wfh_date=body.wfh_date,
        end_date=body.end_date,
        portion=body.portion,
        reason=body.reason,
        external_id=body.external_id,
        idempotency_key=idempotency_key,
        submit=body.submit,
    )
    return APIResponse(message="WFH request created", data=_write_response(data))


@integration_public_router.post(
    "/wfh-requests/{row_id}/cancel",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_cancel_wfh(
    row_id: UUID,
    body: HrIntegrationCancelRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
):
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).cancel_wfh(key, row_id, reason=body.reason)
    return APIResponse(message="WFH request cancelled", data=_write_response(data))


@integration_public_router.post(
    "/attendance-corrections",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_create_correction(
    body: HrIntegrationCorrectionCreateRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    if not (idempotency_key or "").strip() and not (body.external_id or "").strip():
        from core.exceptions import ValidationException

        raise ValidationException("Idempotency-Key header (or body.external_id) is required")
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).create_correction(
        key,
        employee_code=body.employee_code,
        attendance_date=body.attendance_date,
        field_name=body.field_name,
        new_value=body.new_value,
        old_value=body.old_value,
        reason=body.reason,
        external_id=body.external_id,
        idempotency_key=idempotency_key,
        submit=body.submit,
    )
    return APIResponse(message="Attendance correction created", data=_write_response(data))


@integration_public_router.post(
    "/attendance-corrections/{row_id}/cancel",
    response_model=APIResponse[HrIntegrationWriteResponse],
)
def integration_cancel_correction(
    row_id: UUID,
    body: HrIntegrationCancelRequest,
    db: Annotated[Session, Depends(get_db)],
    x_hrms_api_key: Annotated[str | None, Header(alias="X-HRMS-Api-Key")] = None,
):
    key = HrIntegrationApiKeyService(db).resolve_key(x_hrms_api_key)
    data = HrIntegrationWriteService(db).cancel_correction(key, row_id, reason=body.reason)
    return APIResponse(message="Attendance correction cancelled", data=_write_response(data))
