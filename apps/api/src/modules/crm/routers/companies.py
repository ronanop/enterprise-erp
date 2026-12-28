"""Sales Account (Company) REST endpoints. Company-first: leads can only be
created from a company (POST /crm/companies/{id}/leads)."""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from modules.crm.dependencies import (
    PaginationParams,
    extract_update_fields,
    get_db,
    get_pagination,
)
from modules.crm.schemas import (
    CompanyAccessGrantRequest,
    CompanyAccessGrantResponse,
    CompanyAccessRequestCreate,
    CompanyAccessRequestResponse,
    CompanyCreate,
    CompanyResponse,
    CompanyUpdate,
    LeadCreateFromCompany,
    SalesLeadResponse,
)
from modules.crm.service import CompanyService
from modules.crm.service.company_access_service import CompanyAccessService
from modules.crm.service.list_filters import parse_list_filters
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

companies_router = APIRouter(prefix="/companies", tags=["CRM - Sales Companies"])


@companies_router.get("", response_model=APIResponse[list[CompanyResponse]])
def list_companies(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
    pagination: Annotated[PaginationParams, Depends(get_pagination)],
    company_id: UUID | None = None,
    scope: Annotated[Literal["mine", "all"], Query()] = "mine",
    q: Annotated[str | None, Query(description="Search name/email/phone/account code")] = None,
    filters: Annotated[str | None, Query(description="JSON array of field filters")] = None,
):
    # Paginate in the service/repo before access annotation so directory browse
    # does not heal/annotate thousands of rows on every page request.
    rows = CompanyService(db).list(
        ctx,
        company_id,
        scope=scope,
        q=q,
        filters=parse_list_filters(filters, "company"),
        offset=pagination.offset,
        limit=pagination.page_size,
    )
    return APIResponse(message="OK", data=rows)


@companies_router.get("/owner-dashboard", response_model=APIResponse[dict])
def company_owner_dashboard(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
    created_from: date | None = None,
    created_to: date | None = None,
    owner_employee_id: UUID | None = None,
    unassigned_only: bool = False,
    sort_by: str = Query(default="owner_name"),
    sort_dir: Literal["asc", "desc"] = Query(default="asc"),
):
    """Admin owner-wise company counts with optional owner drilldown."""
    data = CompanyService(db).owner_dashboard(
        ctx,
        company_id,
        created_from=created_from,
        created_to=created_to,
        owner_employee_id=owner_employee_id,
        unassigned_only=unassigned_only,
        sort_by=sort_by,
        sort_dir=sort_dir,
    )
    return APIResponse(message="OK", data=data)


@companies_router.get("/next-account-number", response_model=APIResponse[dict[str, str]])
def next_company_account_number(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
    company_id: UUID | None = None,
):
    number = CompanyService(db).peek_next_account_number(ctx, company_id)
    return APIResponse(message="OK", data={"account_number": number})


@companies_router.post("", response_model=APIResponse[CompanyResponse])
def create_company(
    body: CompanyCreate,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:create"))],
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(message="OK", data=CompanyService(db).create(ctx, **body.model_dump()))


@companies_router.get("/{company_account_id}", response_model=APIResponse[CompanyResponse])
def get_company(
    company_account_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    row = CompanyService(db).get(ctx, company_account_id)
    return APIResponse(message="OK", data=CompanyResponse.model_validate(row))


@companies_router.patch("/{company_account_id}", response_model=APIResponse[CompanyResponse])
def update_company(
    company_account_id: UUID,
    body: CompanyUpdate,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    row = CompanyService(db).update(ctx, company_account_id, **extract_update_fields(body))
    return APIResponse(message="OK", data=CompanyResponse.model_validate(row))


@companies_router.delete("/{company_account_id}", response_model=APIResponse[dict[str, str]])
def delete_company(
    company_account_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    CompanyService(db).delete(ctx, company_account_id)
    return APIResponse(message="OK", data={"id": str(company_account_id)})


@companies_router.get(
    "/{company_account_id}/access",
    response_model=APIResponse[list[CompanyAccessGrantResponse]],
)
def list_company_access(
    company_account_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    rows = CompanyAccessService(db).list_grants(ctx, company_account_id)
    return APIResponse(message="OK", data=[CompanyAccessGrantResponse(**row) for row in rows])


@companies_router.post(
    "/{company_account_id}/access",
    response_model=APIResponse[CompanyAccessGrantResponse],
)
def grant_company_access(
    company_account_id: UUID,
    body: CompanyAccessGrantRequest,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    row = CompanyAccessService(db).grant(
        ctx,
        company_account_id,
        user_id=body.user_id,
        member_role=body.member_role,
        source="admin_tag",
    )
    return APIResponse(message="OK", data=CompanyAccessGrantResponse(**row))


@companies_router.delete(
    "/{company_account_id}/access/{user_id}",
    response_model=APIResponse[dict[str, str]],
)
def revoke_company_access(
    company_account_id: UUID,
    user_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:update"))],
    db: Annotated[Session, Depends(get_db)],
):
    CompanyAccessService(db).revoke(ctx, company_account_id, user_id)
    return APIResponse(message="OK", data={"user_id": str(user_id)})


@companies_router.post(
    "/{company_account_id}/access-requests",
    response_model=APIResponse[CompanyAccessRequestResponse],
)
def request_company_access(
    company_account_id: UUID,
    body: CompanyAccessRequestCreate,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    row = CompanyAccessService(db).request_access(
        ctx, company_account_id, note=body.note
    )
    return APIResponse(message="OK", data=CompanyAccessRequestResponse(**row))


@companies_router.post("/{company_account_id}/leads", response_model=APIResponse[SalesLeadResponse])
def create_lead_from_company(
    company_account_id: UUID,
    body: LeadCreateFromCompany,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.lead:create"))],
    db: Annotated[Session, Depends(get_db)],
):
    """The ONLY supported endpoint for creating a sales-process lead (rule #1)."""
    row = CompanyService(db).create_lead(ctx, company_account_id, **body.model_dump())
    return APIResponse(message="OK", data=row)
