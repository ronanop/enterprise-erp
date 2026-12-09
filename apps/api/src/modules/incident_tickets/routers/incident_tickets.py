"""Incident ticket API routes — open to any authenticated user."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from modules.incident_tickets.dependencies import (
    PaginationParams,
    TenantContext,
    extract_update_fields,
    get_db,
    get_pagination,
    get_tenant_context,
    paginate,
)
from modules.incident_tickets.schemas import (
    IncidentAssigneeOption,
    IncidentTicketAssignRequest,
    IncidentTicketCreate,
    IncidentTicketImportRequest,
    IncidentTicketImportResponse,
    IncidentTicketResponse,
    IncidentTicketSolveRequest,
    IncidentTicketUpdate,
)
from modules.incident_tickets.service.incident_ticket_service import IncidentTicketService
from shared.schemas import APIResponse

incident_tickets_router = APIRouter(prefix="/tickets", tags=["Incident Tickets"])


@incident_tickets_router.get("", response_model=APIResponse[list[IncidentTicketResponse]])
def list_incident_tickets(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
    pagination: Annotated[PaginationParams, Depends(get_pagination)],
    company_id: UUID | None = None,
    status: str | None = None,
    priority: str | None = None,
    category: str | None = None,
    q: str | None = None,
    mine: Annotated[bool, Query()] = False,
    assigned_to_me: Annotated[bool, Query()] = False,
):
    items = IncidentTicketService(db).list(
        ctx,
        company_id=company_id,
        status=status,
        priority=priority,
        category=category,
        q=q,
        mine=mine,
        assigned_to_me=assigned_to_me,
    )
    return APIResponse(message="OK", data=paginate(items, pagination))


@incident_tickets_router.get(
    "/assignees",
    response_model=APIResponse[list[IncidentAssigneeOption]],
)
def list_incident_assignees(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    # Persist any ERP logins created while loading live HRMS employees.
    data = IncidentTicketService(db).list_assignees(ctx)
    db.commit()
    return APIResponse(message="OK", data=data)


@incident_tickets_router.get("/import-template.xlsx")
def download_incident_import_template(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    _ = ctx
    content = IncidentTicketService(db).build_import_template_xlsx()
    return Response(
        content=content,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": "attachment; filename=incident-tickets-import-template.xlsx"
        },
    )


@incident_tickets_router.post(
    "/import-excel",
    response_model=APIResponse[IncidentTicketImportResponse],
)
def import_incident_tickets_excel(
    body: IncidentTicketImportRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    result = IncidentTicketService(db).import_from_excel(
        ctx,
        content_base64=body.content_base64,
        company_id=body.company_id,
        reporter_name=body.reporter_name,
    )
    db.commit()
    for row in result["created"]:
        db.refresh(row)
    return APIResponse(
        message=f"Imported {result['created_count']} ticket(s)",
        data=IncidentTicketImportResponse(
            created_count=result["created_count"],
            error_count=result["error_count"],
            created=result["created"],
            errors=result["errors"],
        ),
    )


@incident_tickets_router.get("/{row_id}", response_model=APIResponse[IncidentTicketResponse])
def get_incident_ticket(
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=IncidentTicketService(db).get(ctx, row_id))


@incident_tickets_router.post("", response_model=APIResponse[IncidentTicketResponse])
def create_incident_ticket(
    body: IncidentTicketCreate,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    row = IncidentTicketService(db).create(ctx, **body.model_dump(exclude_none=True))
    db.commit()
    db.refresh(row)
    return APIResponse(message="Created", data=row)


@incident_tickets_router.post(
    "/{row_id}/assign",
    response_model=APIResponse[IncidentTicketResponse],
)
def assign_incident_ticket(
    row_id: UUID,
    body: IncidentTicketAssignRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    row = IncidentTicketService(db).assign_and_send(
        ctx,
        row_id,
        assignee_user_id=body.assignee_user_id,
        note=body.note,
    )
    db.commit()
    db.refresh(row)
    return APIResponse(message="Assigned and email sent", data=row)


@incident_tickets_router.post(
    "/{row_id}/solve",
    response_model=APIResponse[IncidentTicketResponse],
)
def solve_incident_ticket(
    row_id: UUID,
    body: IncidentTicketSolveRequest,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    row = IncidentTicketService(db).solve_and_reply(
        ctx,
        row_id,
        reply_message=body.reply_message,
        mark_solved=body.mark_solved,
    )
    db.commit()
    db.refresh(row)
    return APIResponse(
        message="Solved and reply emailed" if body.mark_solved else "Reply emailed",
        data=row,
    )


@incident_tickets_router.patch("/{row_id}", response_model=APIResponse[IncidentTicketResponse])
def update_incident_ticket(
    row_id: UUID,
    body: IncidentTicketUpdate,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    row = IncidentTicketService(db).update(ctx, row_id, **extract_update_fields(body))
    db.commit()
    db.refresh(row)
    return APIResponse(message="Updated", data=row)


@incident_tickets_router.delete("/{row_id}", response_model=APIResponse[IncidentTicketResponse])
def delete_incident_ticket(
    row_id: UUID,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
):
    row = IncidentTicketService(db).delete(ctx, row_id)
    db.commit()
    return APIResponse(message="Deleted", data=row)
