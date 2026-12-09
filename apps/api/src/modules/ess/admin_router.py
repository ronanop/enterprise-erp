"""Employee App admin REST routes — JWT + employee_app/hr module access."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException
from modules.ess.admin_service import EssAdminService
from modules.ess.dependencies import get_db, get_tenant_context
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.user_module_repository import UserModuleRepository
from shared.schemas import APIResponse

ess_admin_router = APIRouter(prefix="/admin", tags=["ESS Admin"])


class FeatureFlagsPutBody(BaseModel):
    flags: dict[str, bool] = Field(default_factory=dict)


class FaceSettingsPutBody(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)


class TestNotificationBody(BaseModel):
    user_id: UUID | None = None
    email: str | None = Field(default=None, max_length=320)
    title: str = Field(default="iConnect Plus test", max_length=120)
    body: str = Field(
        default="Test notification from Employee App admin.",
        max_length=500,
    )


def require_employee_app_admin() -> Any:
    def _checker(
        ctx: Annotated[TenantContext, Depends(get_tenant_context)],
        db: Annotated[Session, Depends(get_db)],
    ) -> TenantContext:
        if ctx.user_type in {"super_admin", "tenant_admin"}:
            return ctx
        modules = UserModuleRepository(db)
        for key in ("employee_app", "hr"):
            if modules.get_assignment(ctx.tenant_id, ctx.user_id, key) is not None:
                return ctx
        raise ForbiddenException("Employee App admin access required")

    return _checker


AdminCtx = Annotated[TenantContext, Depends(require_employee_app_admin())]


@ess_admin_router.get("/dashboard", response_model=APIResponse[dict])
def admin_dashboard(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(message="OK", data=EssAdminService(db).dashboard(ctx))


@ess_admin_router.get("/attendance", response_model=APIResponse[dict])
def admin_attendance(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
    from_date: date | None = None,
    to_date: date | None = None,
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_attendance(
            ctx, page=page, page_size=page_size, from_date=from_date, to_date=to_date
        ),
    )


@ess_admin_router.get("/leave-requests", response_model=APIResponse[dict])
def admin_leave_requests(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    kind: Annotated[str, Query()] = "leave",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
    status: str | None = None,
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_leave_requests(
            ctx, kind=kind, page=page, page_size=page_size, status=status
        ),
    )


@ess_admin_router.post("/leave-requests/{row_id}/approve", response_model=APIResponse[dict])
def admin_approve_leave(
    row_id: UUID,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Leave approved",
        data=EssAdminService(db).approve_leave(ctx, row_id),
    )


@ess_admin_router.post("/leave-requests/{row_id}/reject", response_model=APIResponse[dict])
def admin_reject_leave(
    row_id: UUID,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Leave rejected",
        data=EssAdminService(db).reject_leave(ctx, row_id),
    )


@ess_admin_router.get("/feed/posts", response_model=APIResponse[dict])
def admin_feed_posts(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_feed_posts(ctx, page=page, page_size=page_size),
    )


@ess_admin_router.get("/feed/posts/{post_id}/likes", response_model=APIResponse[list])
def admin_feed_post_likes(
    post_id: UUID,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_feed_post_likes(ctx, post_id),
    )


@ess_admin_router.post("/feed/posts/{post_id}/hide", response_model=APIResponse[dict])
def admin_hide_feed_post(
    post_id: UUID,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Post hidden",
        data=EssAdminService(db).hide_feed_post(ctx, post_id),
    )


@ess_admin_router.get("/stories", response_model=APIResponse[dict])
def admin_stories(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_stories(ctx, page=page, page_size=page_size),
    )


@ess_admin_router.post("/stories/{story_id}/hide", response_model=APIResponse[dict])
def admin_hide_story(
    story_id: UUID,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Story hidden",
        data=EssAdminService(db).hide_story(ctx, story_id),
    )


@ess_admin_router.get("/feature-flags", response_model=APIResponse[dict])
def admin_get_flags(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(message="OK", data=EssAdminService(db).get_feature_flags(ctx))


@ess_admin_router.put("/feature-flags", response_model=APIResponse[dict])
def admin_put_flags(
    body: FeatureFlagsPutBody,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Feature flags updated",
        data=EssAdminService(db).put_feature_flags(ctx, body.flags),
    )


@ess_admin_router.get("/face-settings", response_model=APIResponse[dict])
def admin_get_face_settings(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(message="OK", data=EssAdminService(db).get_face_settings(ctx))


@ess_admin_router.put("/face-settings", response_model=APIResponse[dict])
def admin_put_face_settings(
    body: FaceSettingsPutBody,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Face settings updated",
        data=EssAdminService(db).put_face_settings(ctx, body.settings),
    )


@ess_admin_router.get("/device-tokens", response_model=APIResponse[dict])
def admin_device_tokens(
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).list_device_tokens(ctx, page=page, page_size=page_size),
    )


@ess_admin_router.get("/app-settings", response_model=APIResponse[dict])
def admin_app_settings(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(
        message="OK",
        data=EssAdminService(db).get_app_settings_overview(ctx),
    )


@ess_admin_router.post("/notifications/test", response_model=APIResponse[dict])
def admin_test_notification(
    body: TestNotificationBody,
    ctx: AdminCtx,
    db: Annotated[Session, Depends(get_db)],
):
    return APIResponse(
        message="Test notification processed",
        data=EssAdminService(db).send_test_notification(
            ctx,
            user_id=body.user_id,
            email=body.email,
            title=body.title,
            body=body.body,
        ),
    )


@ess_admin_router.get("/integration", response_model=APIResponse[dict])
def admin_get_integration(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(message="OK", data=EssAdminService(db).get_integration_settings(ctx))


@ess_admin_router.post("/integration/rotate-key", response_model=APIResponse[dict])
def admin_rotate_integration_key(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(
        message="Integration key rotated",
        data=EssAdminService(db).rotate_integration_key(ctx),
    )


@ess_admin_router.post("/integration/test", response_model=APIResponse[dict])
def admin_test_integration(ctx: AdminCtx, db: Annotated[Session, Depends(get_db)]):
    return APIResponse(
        message="Integration test OK",
        data=EssAdminService(db).test_integration(ctx),
    )
