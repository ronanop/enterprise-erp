"""CRM global search endpoint."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from modules.crm.dependencies import get_db
from modules.crm.schemas import GlobalSearchResponse
from modules.crm.service.global_search_service import GlobalSearchService
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

search_router = APIRouter(prefix="/search", tags=["CRM - Global Search"])


@search_router.get("", response_model=APIResponse[GlobalSearchResponse])
def global_search(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
    q: Annotated[str, Query(min_length=1, max_length=200, description="Search text")],
    company_id: UUID | None = None,
    limit_per_kind: Annotated[int, Query(ge=1, le=100)] = 40,
):
    data = GlobalSearchService(db).search(
        ctx,
        q,
        company_id=company_id,
        limit_per_kind=limit_per_kind,
    )
    return APIResponse(message="OK", data=GlobalSearchResponse.model_validate(data))
