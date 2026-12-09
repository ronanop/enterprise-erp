"""Employee App admin — company-scoped control of ESS mobile backend."""

from __future__ import annotations

from datetime import date
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.exceptions import AppException, NotFoundException
from modules.ess.feature_flags import DEFAULT_FLAGS, list_flag_map, upsert_flags
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.device_token import NtfDeviceToken
from modules.foundation.models.security import SecUser
from modules.foundation.service.setting_service import SettingService
from modules.hr.models.attendance import HrAttendance
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.compoff_request import HrCompoffRequest
from modules.hr.models.ess_feed import HrEssFeedPost
from modules.hr.models.ess_story import HrEssStory
from modules.hr.models.leave_request import HrLeaveRequest
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.hr.repository.ess_feed_repository import EssFeedRepository
from modules.hr.service.leave_service import LeaveRequestService
from modules.master_data.models.employee import MasterEmployee
from modules.platform.encryption import decrypt_field, mask_field

INTEGRATION_KEY_SETTING = "ess.integration.api_key"

# Catalog for independent HRMS consumers (pull API).
INTEGRATION_BASE_PATH = "/api/v1/ess/integration"
INTEGRATION_RESOURCES: list[dict[str, Any]] = [
    {
        "id": "health",
        "method": "GET",
        "path": "/health",
        "description": "Connectivity check; returns tenant_id and checked_at.",
        "filters": [],
        "fields": ["ok", "tenant_id", "service", "checked_at"],
        "incremental": False,
    },
    {
        "id": "attendance",
        "method": "GET",
        "path": "/attendance",
        "description": "Punch / attendance day rows keyed by employee_code.",
        "filters": ["page", "page_size", "updated_since", "from_date", "to_date"],
        "fields": [
            "id",
            "employee_code",
            "attendance_date",
            "check_in_at",
            "check_out_at",
            "attendance_status",
            "source",
            "total_hours",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "leave-requests",
        "method": "GET",
        "path": "/leave-requests",
        "description": "Leave requests for HRMS sync.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "document_number",
            "start_date",
            "end_date",
            "days_count",
            "status",
            "reason",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "wfh-requests",
        "method": "GET",
        "path": "/wfh-requests",
        "description": "Work-from-home requests.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "wfh_date",
            "end_date",
            "portion",
            "status",
            "reason",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "on-duty-requests",
        "method": "GET",
        "path": "/on-duty-requests",
        "description": "On-duty / outdoor duty requests.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "duty_date",
            "end_date",
            "portion",
            "duty_location",
            "status",
            "reason",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "compoff-requests",
        "method": "GET",
        "path": "/compoff-requests",
        "description": "Comp-off earn / redeem requests.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "earned_date",
            "extra_hours",
            "requested_days",
            "status",
            "reason",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "attendance-corrections",
        "method": "GET",
        "path": "/attendance-corrections",
        "description": "Attendance correction requests.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "attendance_date",
            "field_name",
            "old_value",
            "new_value",
            "status",
            "reason",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "payslips",
        "method": "GET",
        "path": "/payslips",
        "description": "Issued payslip summaries (amounts + period).",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "document_number",
            "payroll_period_id",
            "period_name",
            "period_start",
            "period_end",
            "gross_salary",
            "total_deductions",
            "net_salary",
            "issued_at",
            "delivery_status",
            "payment_status",
            "status",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "profiles",
        "method": "GET",
        "path": "/profiles",
        "description": "Bank, KYC (Aadhaar/PAN masked), emergency contact, education/skills.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "bank",
            "kyc",
            "emergency",
            "education",
            "skills",
            "status",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "documents",
        "method": "GET",
        "path": "/documents",
        "description": "Employee-uploaded document metadata (no binary files).",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "document_number",
            "document_type",
            "document_name",
            "issued_on",
            "expires_on",
            "verification_status",
            "status",
            "updated_at",
        ],
        "incremental": True,
    },
    {
        "id": "notifications",
        "method": "GET",
        "path": "/notifications",
        "description": "In-app notification events for employees.",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "recipient_user_id",
            "event_type",
            "title",
            "body",
            "kind",
            "status",
            "read",
            "read_at",
            "created_at",
        ],
        "incremental": True,
    },
    {
        "id": "device-tokens",
        "method": "GET",
        "path": "/device-tokens",
        "description": "Push device registrations (token suffix only).",
        "filters": ["page", "page_size", "updated_since"],
        "fields": [
            "id",
            "employee_code",
            "user_email",
            "platform",
            "is_active",
            "token_suffix",
            "updated_at",
        ],
        "incremental": True,
    },
]


class EssAdminService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._settings = SettingService(db)

    def dashboard(self, ctx: TenantContext) -> dict[str, Any]:
        today = date.today()
        punches_today = (
            self._db.scalar(
                select(func.count())
                .select_from(HrAttendance)
                .where(
                    HrAttendance.tenant_id == ctx.tenant_id,
                    HrAttendance.is_deleted.is_(False),
                    HrAttendance.attendance_date == today,
                )
            )
            or 0
        )
        open_leave = self._count_status(
            HrLeaveRequest, ctx.tenant_id, ("submitted", "manager_approved")
        )
        open_wfh = self._count_status(HrWfhRequest, ctx.tenant_id, ("submitted",))
        open_corrections = self._count_status(HrAttendanceCorrection, ctx.tenant_id, ("submitted",))
        feed_posts = (
            self._db.scalar(
                select(func.count())
                .select_from(HrEssFeedPost)
                .where(
                    HrEssFeedPost.tenant_id == ctx.tenant_id,
                    HrEssFeedPost.is_deleted.is_(False),
                    HrEssFeedPost.status == "published",
                )
            )
            or 0
        )
        active_stories = (
            self._db.scalar(
                select(func.count())
                .select_from(HrEssStory)
                .where(
                    HrEssStory.tenant_id == ctx.tenant_id,
                    HrEssStory.is_deleted.is_(False),
                    HrEssStory.status == "active",
                )
            )
            or 0
        )
        device_tokens = (
            self._db.scalar(
                select(func.count())
                .select_from(NtfDeviceToken)
                .where(
                    NtfDeviceToken.tenant_id == ctx.tenant_id,
                    NtfDeviceToken.is_deleted.is_(False),
                    NtfDeviceToken.is_active.is_(True),
                )
            )
            or 0
        )
        return {
            "punches_today": int(punches_today),
            "open_leave_requests": int(open_leave),
            "open_wfh_requests": int(open_wfh),
            "open_attendance_corrections": int(open_corrections),
            "published_feed_posts": int(feed_posts),
            "active_stories": int(active_stories),
            "active_device_tokens": int(device_tokens),
            "feature_flags": list_flag_map(self._db, tenant_id=ctx.tenant_id),
        }

    def _count_status(self, model, tenant_id: UUID, statuses: tuple[str, ...]) -> int:
        return int(
            self._db.scalar(
                select(func.count())
                .select_from(model)
                .where(
                    model.tenant_id == tenant_id,
                    model.is_deleted.is_(False),
                    model.status.in_(statuses),
                )
            )
            or 0
        )

    def list_attendance(
        self,
        ctx: TenantContext,
        *,
        page: int = 1,
        page_size: int = 50,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 200)
        stmt = (
            select(HrAttendance, MasterEmployee)
            .join(
                MasterEmployee,
                MasterEmployee.id == HrAttendance.employee_id,
            )
            .where(
                HrAttendance.tenant_id == ctx.tenant_id,
                HrAttendance.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if from_date:
            stmt = stmt.where(HrAttendance.attendance_date >= from_date)
        if to_date:
            stmt = stmt.where(HrAttendance.attendance_date <= to_date)
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(HrAttendance.attendance_date.desc(), HrAttendance.updated_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = []
        for att, emp in rows:
            items.append(
                {
                    "id": str(att.id),
                    "employee_code": emp.employee_code,
                    "employee_name": f"{emp.first_name} {emp.last_name or ''}".strip(),
                    "attendance_date": att.attendance_date.isoformat(),
                    "check_in_at": att.check_in_at.isoformat() if att.check_in_at else None,
                    "check_out_at": att.check_out_at.isoformat() if att.check_out_at else None,
                    "attendance_status": att.attendance_status,
                    "source": att.source,
                    "updated_at": att.updated_at.isoformat() if att.updated_at else None,
                }
            )
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    def list_leave_requests(
        self,
        ctx: TenantContext,
        *,
        kind: str = "leave",
        page: int = 1,
        page_size: int = 50,
        status: str | None = None,
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 200)
        kind = (kind or "leave").strip().lower()
        model_map = {
            "leave": HrLeaveRequest,
            "wfh": HrWfhRequest,
            "on_duty": HrOnDutyRequest,
            "compoff": HrCompoffRequest,
            "correction": HrAttendanceCorrection,
        }
        model = model_map.get(kind)
        if model is None:
            raise AppException("Invalid kind")
        stmt = (
            select(model, MasterEmployee)
            .join(MasterEmployee, MasterEmployee.id == model.employee_id)
            .where(
                model.tenant_id == ctx.tenant_id,
                model.is_deleted.is_(False),
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if status:
            stmt = stmt.where(model.status == status)
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(model.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
        ).all()
        items = []
        for row, emp in rows:
            start = (
                getattr(row, "start_date", None)
                or getattr(row, "wfh_date", None)
                or getattr(row, "duty_date", None)
                or getattr(row, "earned_date", None)
                or getattr(row, "attendance_date", None)
            )
            end = getattr(row, "end_date", None)
            item: dict[str, Any] = {
                "id": str(row.id),
                "kind": kind,
                "employee_code": emp.employee_code,
                "employee_name": f"{emp.first_name} {emp.last_name or ''}".strip(),
                "status": row.status,
                "start_date": start.isoformat() if start else None,
                "end_date": end.isoformat() if end else None,
                "document_number": getattr(row, "document_number", None),
                "reason": getattr(row, "reason", None) or getattr(row, "purpose", None),
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            }
            items.append(item)
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    def approve_leave(self, ctx: TenantContext, row_id: UUID) -> dict[str, Any]:
        LeaveRequestService(self._db).approve(ctx, row_id, approver_employee_id=None)
        row = self._db.get(HrLeaveRequest, row_id)
        if row is None:
            raise NotFoundException("Leave request not found")
        return {"id": str(row.id), "status": row.status}

    def reject_leave(self, ctx: TenantContext, row_id: UUID) -> dict[str, Any]:
        LeaveRequestService(self._db).reject(ctx, row_id)
        row = self._db.get(HrLeaveRequest, row_id)
        if row is None:
            raise NotFoundException("Leave request not found")
        return {"id": str(row.id), "status": row.status}

    def list_feed_posts(
        self, ctx: TenantContext, *, page: int = 1, page_size: int = 50
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 200)
        stmt = (
            select(HrEssFeedPost, MasterEmployee)
            .outerjoin(MasterEmployee, MasterEmployee.id == HrEssFeedPost.author_employee_id)
            .where(
                HrEssFeedPost.tenant_id == ctx.tenant_id,
                HrEssFeedPost.is_deleted.is_(False),
            )
        )
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(HrEssFeedPost.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = []
        for post, emp in rows:
            items.append(
                {
                    "id": str(post.id),
                    "status": post.status,
                    "caption": (post.caption or "")[:200],
                    "author_employee_code": emp.employee_code if emp else None,
                    "author_name": (
                        f"{emp.first_name} {emp.last_name or ''}".strip() if emp else None
                    ),
                    "like_count": int(post.like_count or 0),
                    "comment_count": int(post.comment_count or 0),
                    "created_at": post.created_at.isoformat() if post.created_at else None,
                }
            )
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    def list_feed_post_likes(self, ctx: TenantContext, post_id: UUID) -> list[dict[str, Any]]:
        post = self._db.scalar(
            select(HrEssFeedPost).where(
                HrEssFeedPost.id == post_id,
                HrEssFeedPost.tenant_id == ctx.tenant_id,
                HrEssFeedPost.is_deleted.is_(False),
            )
        )
        if post is None:
            raise NotFoundException("Feed post not found")
        likes = EssFeedRepository(self._db).list_likes(post.id)
        if not likes:
            return []
        emp_ids = {row.employee_id for row in likes}
        employees = {
            e.id: e
            for e in self._db.scalars(
                select(MasterEmployee).where(MasterEmployee.id.in_(emp_ids))
            ).all()
        }
        out: list[dict[str, Any]] = []
        for like in likes:
            emp = employees.get(like.employee_id)
            out.append(
                {
                    "id": str(like.id),
                    "post_id": str(like.post_id),
                    "employee_id": str(like.employee_id),
                    "employee_name": (
                        f"{emp.first_name} {emp.last_name or ''}".strip() if emp else "Employee"
                    ),
                    "employee_code": emp.employee_code if emp else "",
                    "created_at": like.created_at.isoformat() if like.created_at else None,
                }
            )
        return out

    def hide_feed_post(self, ctx: TenantContext, post_id: UUID) -> dict[str, Any]:
        post = self._db.scalar(
            select(HrEssFeedPost).where(
                HrEssFeedPost.id == post_id,
                HrEssFeedPost.tenant_id == ctx.tenant_id,
                HrEssFeedPost.is_deleted.is_(False),
            )
        )
        if post is None:
            raise NotFoundException("Feed post not found")
        post.status = "hidden"
        post.updated_by = ctx.user_id
        post.version = int(post.version or 1) + 1
        self._db.flush()
        return {"id": str(post.id), "status": post.status}

    def list_stories(
        self, ctx: TenantContext, *, page: int = 1, page_size: int = 50
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 200)
        stmt = (
            select(HrEssStory, MasterEmployee)
            .outerjoin(MasterEmployee, MasterEmployee.id == HrEssStory.author_employee_id)
            .where(
                HrEssStory.tenant_id == ctx.tenant_id,
                HrEssStory.is_deleted.is_(False),
            )
        )
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(HrEssStory.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = []
        for story, emp in rows:
            items.append(
                {
                    "id": str(story.id),
                    "status": story.status,
                    "author_employee_code": emp.employee_code if emp else None,
                    "author_name": (
                        f"{emp.first_name} {emp.last_name or ''}".strip() if emp else None
                    ),
                    "expires_at": story.expires_at.isoformat() if story.expires_at else None,
                    "created_at": story.created_at.isoformat() if story.created_at else None,
                }
            )
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    def hide_story(self, ctx: TenantContext, story_id: UUID) -> dict[str, Any]:
        story = self._db.scalar(
            select(HrEssStory).where(
                HrEssStory.id == story_id,
                HrEssStory.tenant_id == ctx.tenant_id,
                HrEssStory.is_deleted.is_(False),
            )
        )
        if story is None:
            raise NotFoundException("Story not found")
        story.status = "hidden"
        story.updated_by = ctx.user_id
        story.version = int(story.version or 1) + 1
        self._db.flush()
        return {"id": str(story.id), "status": story.status}

    def get_feature_flags(self, ctx: TenantContext) -> dict[str, Any]:
        flags = list_flag_map(self._db, tenant_id=ctx.tenant_id)
        return {
            "flags": [
                {"key": k, "enabled": v, "label": k.replace("_", " ").title()}
                for k, v in flags.items()
            ],
            "defaults": DEFAULT_FLAGS,
        }

    def put_feature_flags(self, ctx: TenantContext, body: dict[str, bool]) -> dict[str, Any]:
        upsert_flags(
            self._db,
            tenant_id=ctx.tenant_id,
            flags=body,
            actor_user_id=ctx.user_id,
        )
        return self.get_feature_flags(ctx)

    def get_face_settings(self, ctx: TenantContext) -> dict[str, Any]:
        from modules.ess.face_capture_challenge import list_near_misses
        from modules.ess.face_settings import admin_face_settings_payload

        payload = admin_face_settings_payload(self._db, ctx.tenant_id)
        payload["near_misses"] = list_near_misses(tenant_id=ctx.tenant_id, limit=40)
        return payload

    def put_face_settings(self, ctx: TenantContext, body: dict[str, Any]) -> dict[str, Any]:
        from modules.ess.face_settings import upsert_face_settings

        upsert_face_settings(
            self._db,
            tenant_id=ctx.tenant_id,
            patch=body,
            actor_user_id=ctx.user_id,
        )
        return self.get_face_settings(ctx)

    def list_device_tokens(
        self, ctx: TenantContext, *, page: int = 1, page_size: int = 50
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 200)
        stmt = (
            select(NtfDeviceToken, SecUser)
            .outerjoin(SecUser, SecUser.id == NtfDeviceToken.user_id)
            .where(
                NtfDeviceToken.tenant_id == ctx.tenant_id,
                NtfDeviceToken.is_deleted.is_(False),
            )
        )
        total = self._db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
        rows = self._db.execute(
            stmt.order_by(NtfDeviceToken.updated_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
        items = []
        for tok, user in rows:
            suffix = (tok.token or "")[-12:]
            items.append(
                {
                    "id": str(tok.id),
                    "user_email": user.email if user else None,
                    "platform": tok.platform,
                    "is_active": tok.is_active,
                    "token_suffix": suffix,
                    "updated_at": tok.updated_at.isoformat() if tok.updated_at else None,
                }
            )
        return {"items": items, "total": int(total), "page": page, "page_size": page_size}

    def get_integration_settings(self, ctx: TenantContext) -> dict[str, Any]:
        raw = self._raw_setting(ctx.tenant_id, INTEGRATION_KEY_SETTING)
        has_key = bool(raw)
        return self._integration_payload(
            ctx,
            has_api_key=has_key,
            api_key_masked=mask_field(raw) if has_key else "",
        )

    def rotate_integration_key(self, ctx: TenantContext) -> dict[str, Any]:
        import secrets

        key = f"ess_{secrets.token_urlsafe(32)}"
        self._settings.upsert_setting(
            tenant_id=ctx.tenant_id,
            setting_key=INTEGRATION_KEY_SETTING,
            setting_value=key,
            value_type="string",
            updated_by=ctx.user_id,
            is_encrypted=True,
        )
        payload = self._integration_payload(
            ctx,
            has_api_key=True,
            api_key_masked=mask_field(key),
        )
        payload["api_key"] = key
        payload["message"] = "Store this key now — it is shown only once."
        return payload

    def test_integration(self, ctx: TenantContext) -> dict[str, Any]:
        """Server-side verify stored key decrypts and resolves this tenant."""
        from modules.ess.integration_service import EssIntegrationService

        raw = self._raw_setting(ctx.tenant_id, INTEGRATION_KEY_SETTING)
        if not raw:
            raise AppException("Create an integration API key before testing")
        svc = EssIntegrationService(self._db)
        resolved = svc.resolve_tenant_id(raw, tenant_hint=ctx.tenant_id)
        if resolved != ctx.tenant_id:
            raise AppException("Integration key resolved to a different tenant")
        health = svc.health(resolved)
        # Lightweight counts so HRMS can confirm pull surfaces are alive.
        today = date.today()
        punches_today = (
            self._db.scalar(
                select(func.count())
                .select_from(HrAttendance)
                .where(
                    HrAttendance.tenant_id == ctx.tenant_id,
                    HrAttendance.is_deleted.is_(False),
                    HrAttendance.attendance_date == today,
                )
            )
            or 0
        )
        open_leave = self._count_status(
            HrLeaveRequest, ctx.tenant_id, ("submitted", "manager_approved")
        )
        return {
            "ok": True,
            "health": health,
            "sample": {
                "punches_today": int(punches_today),
                "open_leave_requests": int(open_leave),
            },
            "hint": "HRMS should poll list endpoints with updated_since for incremental sync.",
        }

    def get_app_settings_overview(self, ctx: TenantContext) -> dict[str, Any]:
        """End-to-end map of mobile features → admin controls + live flags/version."""
        from modules.ess.app_version_service import EssAppVersionService

        flags = list_flag_map(self._db, tenant_id=ctx.tenant_id)
        policy = EssAppVersionService().get_policy()
        token_count = (
            self._db.scalar(
                select(func.count())
                .select_from(NtfDeviceToken)
                .where(
                    NtfDeviceToken.tenant_id == ctx.tenant_id,
                    NtfDeviceToken.is_deleted.is_(False),
                    NtfDeviceToken.is_active.is_(True),
                )
            )
            or 0
        )
        feature_map = [
            {
                "area": "Home",
                "flag_key": None,
                "mobile": ["Home tab", "Quick actions", "Approvals entry"],
                "admin_href": "/employee-app",
                "admin_label": "Dashboard",
            },
            {
                "area": "Feed",
                "flag_key": "feed",
                "mobile": ["Feed tab", "Posts", "Likes", "Comments", "Feed profiles"],
                "admin_href": "/employee-app/feed",
                "admin_label": "Feed moderation",
            },
            {
                "area": "Stories",
                "flag_key": "stories",
                "mobile": ["Stories tray", "Story viewer", "Story composer"],
                "admin_href": "/employee-app/feed",
                "admin_label": "Feed moderation",
            },
            {
                "area": "Attendance",
                "flag_key": "attendance",
                "mobile": [
                    "Punch in/out",
                    "Face match",
                    "History",
                    "Correction",
                    "WFH",
                    "On duty",
                    "Comp off",
                ],
                "admin_href": "/employee-app/attendance",
                "admin_label": "Attendance & Leave",
            },
            {
                "area": "Leave",
                "flag_key": "leave",
                "mobile": ["Balances", "Apply leave", "History", "Team", "Holidays"],
                "admin_href": "/employee-app/attendance",
                "admin_label": "Attendance & Leave",
            },
            {
                "area": "Tasks",
                "flag_key": "tasks",
                "mobile": ["Task tab", "Composer", "Assignments"],
                "admin_href": "/employee-app/feature-flags",
                "admin_label": "Feature flags",
            },
            {
                "area": "Hub / Services",
                "flag_key": "hub",
                "mobile": [
                    "Services grid",
                    "Timesheet",
                    "Roster",
                    "Meeting rooms",
                    "Policies",
                    "Announcements",
                    "Help / support",
                    "Documents",
                    "Training",
                    "Performance",
                    "Assets",
                    "Separation",
                ],
                "admin_href": "/employee-app/feature-flags",
                "admin_label": "Feature flags",
            },
            {
                "area": "Payslips",
                "flag_key": "payslips",
                "mobile": ["Payslip list", "Breakdown", "History", "Tax"],
                "admin_href": "/employee-app/feature-flags",
                "admin_label": "Feature flags",
            },
            {
                "area": "Profile",
                "flag_key": None,
                "mobile": [
                    "Profile hub",
                    "Personal",
                    "Bank",
                    "Emergency",
                    "Education",
                    "Digital ID",
                    "Security / biometrics",
                    "Change password",
                ],
                "admin_href": "/employee-app/app-settings",
                "admin_label": "App settings",
            },
            {
                "area": "Notifications",
                "flag_key": "notifications",
                "mobile": ["In-app inbox", "Push registration", "Lock-screen alerts"],
                "admin_href": "/employee-app/notifications",
                "admin_label": "Notifications",
            },
            {
                "area": "Face / Biometrics",
                "flag_key": None,
                "mobile": ["Face enroll", "Punch face match", "App unlock (device)"],
                "admin_href": "/employee-app/face-settings",
                "admin_label": "Face settings",
            },
            {
                "area": "App updates",
                "flag_key": None,
                "mobile": ["Force update gate", "Soft update banner", "OTA channel"],
                "admin_href": "/employee-app/app-settings",
                "admin_label": "App settings",
            },
            {
                "area": "HRMS integration",
                "flag_key": None,
                "mobile": ["Attendance sync", "Leave sync"],
                "admin_href": "/employee-app/integration",
                "admin_label": "Integration",
            },
        ]
        for row in feature_map:
            key = row.get("flag_key")
            row["enabled"] = True if key is None else bool(flags.get(str(key), True))
        return {
            "feature_map": feature_map,
            "feature_flags": flags,
            "active_device_tokens": int(token_count),
            "app_version": {
                "min_version": policy.min_version,
                "latest_version": policy.latest_version,
                "min_ios_build": policy.min_ios_build,
                "min_android_version_code": policy.min_android_version_code,
                "min_web_build": policy.min_web_build,
                "force_web_update": policy.force_web_update,
                "ios_store_url": policy.ios_store_url,
                "android_store_url": policy.android_store_url,
                "message": policy.message,
                "package_ios": policy.package_ios,
                "package_android": policy.package_android,
                "source": "environment",
                "note": (
                    "Force/soft update thresholds are env-driven "
                    "(ESS_MIN_APP_VERSION, ESS_LATEST_APP_VERSION, store URLs). "
                    "Change via Coolify / deployment env, then restart API."
                ),
            },
        }

    def send_test_notification(
        self,
        ctx: TenantContext,
        *,
        user_id: UUID | None = None,
        email: str | None = None,
        title: str,
        body: str,
    ) -> dict[str, Any]:
        """Push a test alert to one user's registered ESS device tokens (sync)."""
        from modules.foundation.service.expo_push_client import (
            is_expo_push_token,
            send_expo_push,
        )
        from modules.foundation.service.fcm_client import is_fcm_configured, send_fcm_push
        from modules.foundation.service.web_push_client import is_web_push_subscription

        title_clean = (title or "").strip() or "iConnect Plus test"
        body_clean = (body or "").strip() or "Test notification from Employee App admin."
        user = self._resolve_notification_user(
            ctx, user_id=user_id, email=(email or "").strip() or None
        )
        tokens = list(
            self._db.scalars(
                select(NtfDeviceToken).where(
                    NtfDeviceToken.tenant_id == ctx.tenant_id,
                    NtfDeviceToken.user_id == user.id,
                    NtfDeviceToken.is_deleted.is_(False),
                    NtfDeviceToken.is_active.is_(True),
                )
            ).all()
        )
        if not tokens:
            raise AppException(
                "No active device tokens for this user. Open the mobile app while signed in."
            )

        results: list[dict[str, Any]] = []
        sent = 0
        for tok in tokens:
            suffix = (tok.token or "")[-12:]
            entry: dict[str, Any] = {
                "token_id": str(tok.id),
                "platform": tok.platform,
                "token_suffix": suffix,
                "ok": False,
            }
            try:
                raw = (tok.token or "").strip()
                if is_web_push_subscription(raw):
                    entry["skipped"] = True
                    entry["detail"] = (
                        "Web Push subscriptions are not used for ESS native test sends."
                    )
                elif is_expo_push_token(raw):
                    provider = send_expo_push(
                        token=raw,
                        title=title_clean,
                        body=body_clean,
                        data={"source": "ess_admin_test"},
                    )
                    entry["ok"] = True
                    entry["provider"] = "expo"
                    entry["provider_response"] = provider
                    sent += 1
                elif is_fcm_configured():
                    provider = send_fcm_push(
                        token=raw,
                        title=title_clean,
                        body=body_clean,
                        data={"source": "ess_admin_test"},
                    )
                    entry["ok"] = True
                    entry["provider"] = "fcm"
                    entry["provider_response"] = provider
                    sent += 1
                else:
                    entry["detail"] = (
                        "Token is not Expo format and FCM_SERVER_KEY is not configured."
                    )
            except Exception as exc:  # noqa: BLE001 — surface per-token failures to admin UI
                entry["detail"] = str(exc)[:400]
            results.append(entry)

        return {
            "user_id": str(user.id),
            "user_email": user.email,
            "title": title_clean,
            "body": body_clean,
            "tokens_considered": len(tokens),
            "tokens_sent": sent,
            "results": results,
            "message": (
                f"Sent to {sent} of {len(tokens)} token(s)."
                if sent
                else "No push delivered — check token platforms and Expo/FCM config."
            ),
        }

    def _resolve_notification_user(
        self,
        ctx: TenantContext,
        *,
        user_id: UUID | None,
        email: str | None,
    ) -> SecUser:
        if user_id is not None:
            user = self._db.get(SecUser, user_id)
            if (
                user is None
                or user.tenant_id != ctx.tenant_id
                or bool(getattr(user, "is_deleted", False))
            ):
                raise NotFoundException("User not found")
            return user
        if email:
            user = self._db.scalar(
                select(SecUser).where(
                    SecUser.tenant_id == ctx.tenant_id,
                    func.lower(SecUser.email) == email.strip().lower(),
                    SecUser.is_deleted.is_(False),
                )
            )
            if user is None:
                raise NotFoundException("User not found for that email")
            return user
        raise AppException("Provide user_id or email")

    def _integration_payload(
        self,
        ctx: TenantContext,
        *,
        has_api_key: bool,
        api_key_masked: str,
    ) -> dict[str, Any]:
        endpoints = [f"{INTEGRATION_BASE_PATH}{r['path']}" for r in INTEGRATION_RESOURCES]
        return {
            "has_api_key": has_api_key,
            "api_key_masked": api_key_masked,
            "tenant_id": str(ctx.tenant_id),
            "base_path": INTEGRATION_BASE_PATH,
            "auth_header": "X-ESS-Integration-Key",
            "tenant_header": "X-Tenant-Id",
            "tenant_header_required": False,
            "response_envelope": {
                "success": "boolean",
                "message": "string",
                "data": "object — health object, or { items, total, page, page_size }",
            },
            "sync_guidance": [
                "Create or rotate the API key on this page and store it in the independent HRMS vault.",
                "Call GET .../health with X-ESS-Integration-Key to verify connectivity.",
                "Poll list endpoints with updated_since (ISO-8601) to incrementally update HRMS.",
                "Match employees on employee_code; soft-deleted ESS rows are never returned.",
                "Optional X-Tenant-Id speeds key lookup in multi-tenant deployments.",
            ],
            "endpoints": endpoints,
            "resources": INTEGRATION_RESOURCES,
        }

    def _raw_setting(self, tenant_id: UUID, key: str) -> str | None:
        row = self._settings._repo.get_by_key(tenant_id, key)
        if row is None:
            return None
        raw = (row.setting_value or "").strip()
        if not raw:
            return None
        decrypted = decrypt_field(raw)
        if decrypted:
            return decrypted.strip() or None
        # Encrypted blob that cannot be decrypted with current keys — treat as unset
        # (common after cloning DB onto a host with a different FIELD_ENCRYPTION_KEYS).
        if raw.startswith("enc:v1:") or raw.startswith("enc:hmac:"):
            return None
        return raw.strip() or None
