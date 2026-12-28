"""CRM team groups API (North Team, Presales Head)."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from modules.crm.dependencies import get_db
from modules.crm.service.team_group_service import TeamGroupService
from modules.foundation.dependencies import require_permission
from modules.foundation.domain.value_objects import TenantContext
from shared.schemas import APIResponse

team_groups_router = APIRouter(prefix="/team-groups", tags=["CRM - Team Groups"])


class TeamGroupMemberOut(BaseModel):
    id: UUID
    group_id: UUID
    user_id: UUID
    employee_id: UUID | None = None
    role: str


class TeamGroupOut(BaseModel):
    id: UUID
    code: str
    name: str
    lead_user_id: UUID | None = None
    is_active: bool
    members: list[TeamGroupMemberOut] = Field(default_factory=list)


class TeamGroupMemberIn(BaseModel):
    user_id: UUID
    employee_id: UUID | None = None
    role: str = "member"


def _group_out(svc: TeamGroupService, ctx: TenantContext, group) -> TeamGroupOut:
    members = [
        TeamGroupMemberOut(
            id=m.id,
            group_id=m.group_id,
            user_id=m.user_id,
            employee_id=m.employee_id,
            role=m.role,
        )
        for m in svc.list_members(ctx, group.id)
    ]
    return TeamGroupOut(
        id=group.id,
        code=group.code,
        name=group.name,
        lead_user_id=group.lead_user_id,
        is_active=group.is_active,
        members=members,
    )


@team_groups_router.get("", response_model=APIResponse[list[TeamGroupOut]])
def list_team_groups(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:read"))],
    db: Annotated[Session, Depends(get_db)],
):
    svc = TeamGroupService(db)
    # Seed default groups for admins on first visit.
    try:
        svc.ensure_north_team(ctx)
        svc.ensure_presales_head_group(ctx)
        db.commit()
    except Exception:
        db.rollback()
    rows = svc.list_groups(ctx)
    return APIResponse(message="OK", data=[_group_out(svc, ctx, g) for g in rows])


@team_groups_router.post("/ensure-defaults", response_model=APIResponse[list[TeamGroupOut]])
def ensure_default_team_groups(
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:write"))],
    db: Annotated[Session, Depends(get_db)],
):
    svc = TeamGroupService(db)
    north = svc.ensure_north_team(ctx)
    head = svc.ensure_presales_head_group(ctx)
    db.commit()
    return APIResponse(
        message="OK",
        data=[_group_out(svc, ctx, north), _group_out(svc, ctx, head)],
    )


@team_groups_router.post("/{group_id}/members", response_model=APIResponse[TeamGroupMemberOut])
def add_team_group_member(
    group_id: UUID,
    body: TeamGroupMemberIn,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:write"))],
    db: Annotated[Session, Depends(get_db)],
):
    svc = TeamGroupService(db)
    row = svc.add_member(
        ctx,
        group_id,
        user_id=body.user_id,
        employee_id=body.employee_id,
        role=body.role,
    )
    db.commit()
    return APIResponse(
        message="OK",
        data=TeamGroupMemberOut(
            id=row.id,
            group_id=row.group_id,
            user_id=row.user_id,
            employee_id=row.employee_id,
            role=row.role,
        ),
    )


@team_groups_router.delete("/{group_id}/members/{member_id}", response_model=APIResponse[dict[str, Any]])
def remove_team_group_member(
    group_id: UUID,
    member_id: UUID,
    ctx: Annotated[TenantContext, Depends(require_permission("crm.company:write"))],
    db: Annotated[Session, Depends(get_db)],
):
    TeamGroupService(db).remove_member(ctx, group_id, member_id)
    db.commit()
    return APIResponse(message="OK", data={"deleted": True})
