"""Employee self-service application logic."""

import base64
import binascii
import logging
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from math import asin, cos, radians, sin, sqrt
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

from core.config import get_settings
from core.exceptions import AppException, ConflictException, ForbiddenException, NotFoundException
from modules.asset.models.asset import AstAsset
from modules.ess.employee_document_storage import (
    DocumentDownload,
    load_document_download,
    save_employee_document_bytes,
)
from shared.text_safety import assert_safe_plain_text
from shared.upload_safety import UnsafeUploadError, validate_upload
from modules.ess.schemas import (
    EssAnnouncementItem,
    EssAssetItem,
    EssAttendanceResponse,
    EssBankResponse,
    EssBankUpdate,
    EssDocumentResponse,
    EssDocumentUploadBody,
    EssEducationItem,
    EssEducationSkillsResponse,
    EssEducationSkillsUpdate,
    EssEmergencyContactResponse,
    EssEmergencyUpdate,
    EssHolidayCalendarResponse,
    EssKycResponse,
    EssLeaveBalanceResponse,
    EssLeaveRequestCreate,
    EssLeaveRequestResponse,
    EssLeaveTypeResponse,
    EssMeResponse,
    EssNotificationResponse,
    EssNotificationPollResponse,
    EssPayslipDetail,
    EssPayslipSummary,
    EssPerformanceItem,
    EssPunchRequest,
    EssPunchResponse,
    EssSeparationCreate,
    EssSeparationItem,
    EssSkillItem,
    EssTeamLeaveItem,
    EssTrainingItem,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.notification import NtfEvent
from modules.foundation.schemas import HrmsUserProfileResponse
from modules.foundation.repository.base import utcnow
from modules.foundation.service.notification_href import sanitize_inbox_href
from modules.ess.adapters.asset_adapter import EssAssetAdapter
from modules.ess.adapters.hr_adapter import EssHrAdapter
from modules.hr.domain.enums import HolidayCalendarStatus
from modules.hr.service.attendance_correction_service import AttendanceCorrectionService
from modules.hr.service.attendance_policy_service import AttendanceRuleService
from modules.hr.service.attendance_service import AttendanceService
from modules.hr.service.document_service import EmployeeDocumentService
from modules.hr.service.employee_profile_service import EmployeeProfileService
from modules.hr.service.engines.attendance_engine import compute_total_hours
from modules.hr.service.holiday_calendar_service import HolidayCalendarService
from modules.hr.service.leave_service import (
    LeaveBalanceService,
    LeaveRequestService,
    LeaveTypeService,
)
from modules.master_data.domain.entities import EmployeeEntity
from modules.master_data.repository.employee_repository import EmployeeRepository
from modules.organization.models.hierarchy import OrgLocation
from modules.payroll.service.payslip_service import PayslipService

def _business_now() -> datetime:
    """Current time in the configured business timezone (aware)."""
    try:
        tz = ZoneInfo(get_settings().app_timezone)
    except Exception:
        tz = ZoneInfo("UTC")
    return datetime.now(tz)


def _attendance_response(row) -> EssAttendanceResponse:
    return EssAttendanceResponse(
        id=row.id,
        attendance_date=row.attendance_date,
        check_in_at=getattr(row, "check_in_at", None),
        check_out_at=getattr(row, "check_out_at", None),
        total_hours=getattr(row, "total_hours", None),
        attendance_status=row.attendance_status,
        source=row.source,
        status=row.status,
        late_minutes=getattr(row, "late_minutes", None),
        overtime_minutes=getattr(row, "overtime_minutes", None),
        early_leave_minutes=getattr(row, "early_leave_minutes", None),
    )


def _leave_request_response(row) -> EssLeaveRequestResponse:
    return EssLeaveRequestResponse(
        id=row.id,
        document_number=row.document_number,
        leave_type_id=row.leave_type_id,
        start_date=row.start_date,
        end_date=row.end_date,
        days_count=row.days_count,
        reason=getattr(row, "reason", None),
        status=row.status,
    )


def _mask_id(value: str | None, *, keep: int = 4) -> str | None:
    if value is None or value == "":
        return value
    if len(value) <= keep:
        return "*" * len(value)
    return ("*" * (len(value) - keep)) + value[-keep:]


def _payslip_ess_fields(payslip_json: dict | None) -> dict:
    pj = payslip_json if isinstance(payslip_json, dict) else {}
    period = pj.get("period") if isinstance(pj.get("period"), dict) else {}
    return {
        "period_name": period.get("name"),
        "period_start": period.get("start"),
        "period_end": period.get("end"),
        "export_text": pj.get("export_text"),
        "attendance_summary": pj.get("attendance") if isinstance(pj.get("attendance"), dict) else None,
        "earnings": pj.get("earnings") if isinstance(pj.get("earnings"), list) else None,
        "deductions": pj.get("deductions") if isinstance(pj.get("deductions"), list) else None,
    }


def _haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius_m = 6_371_000.0
    phi1, phi2 = radians(lat1), radians(lat2)
    d_phi = radians(lat2 - lat1)
    d_lambda = radians(lon2 - lon1)
    a = sin(d_phi / 2) ** 2 + cos(phi1) * cos(phi2) * sin(d_lambda / 2) ** 2
    return 2 * radius_m * asin(sqrt(a))


class EssService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._employees = EmployeeRepository(db)
        self._leave_types = LeaveTypeService(db)
        self._leave_balances = LeaveBalanceService(db)
        self._leave_requests = LeaveRequestService(db)
        self._attendance = AttendanceService(db)
        self._payslips = PayslipService(db)
        self._profiles = EmployeeProfileService(db)
        self._documents = EmployeeDocumentService(db)
        self._holidays = HolidayCalendarService(db)
        self._att_rules = AttendanceRuleService(db)
        self._corrections = AttendanceCorrectionService(db)

    @staticmethod
    def _notification_from_event(row: NtfEvent) -> EssNotificationResponse:
        payload = row.payload_json or {}
        kind = str(payload.get("kind") or row.event_type)
        href_raw = payload.get("href") or payload.get("action_href")
        return EssNotificationResponse(
            id=row.id,
            title=str(payload.get("title") or row.event_type),
            body=str(payload.get("body") or ""),
            kind=kind,
            read=row.read_at is not None or row.status in {"delivered", "read"},
            created_at=row.created_at,
            href=sanitize_inbox_href(href_raw, kind=kind),
        )

    def resolve_employee(self, ctx: TenantContext) -> EmployeeEntity:
        employee = self._employees.get_by_user_id(ctx, ctx.user_id)
        if employee is None:
            raise NotFoundException("No employee profile linked to this user")
        return employee

    def get_me(self, ctx: TenantContext) -> EssMeResponse:
        from modules.foundation.models.security import SecRole, SecUserRole, SecUser
        from modules.foundation.service.rbac_service import RBACService

        emp = self.resolve_employee(ctx)
        role_codes = list(
            self._db.scalars(
                select(SecRole.role_code)
                .join(SecUserRole, SecUserRole.role_id == SecRole.id)
                .where(
                    SecUserRole.user_id == ctx.user_id,
                    SecRole.tenant_id == ctx.tenant_id,
                    SecRole.is_deleted.is_(False),
                )
            ).all()
        )
        perms = RBACService(self._db).get_user_permissions(ctx.user_id, ctx.tenant_id)
        is_manager = bool(EssHrAdapter(self._db).list_direct_report_ids(manager_employee_id=emp.id))
        admin_roles = {"SUPER_ADMIN", "TENANT_ADMIN", "HR_MANAGER", "HR_ADMIN"}
        is_admin = bool(admin_roles.intersection(role_codes)) or "hr.leave:approve" in perms
        if is_admin:
            ess_role = "admin"
        elif is_manager:
            ess_role = "manager"
        else:
            ess_role = "employee"
        can_approve_team_leave = is_manager or "hr.leave:approve" in perms
        pending_approvals_count = (
            self.count_pending_approvals(ctx) if can_approve_team_leave else 0
        )
        from modules.ess.ess_credential_service import EssCredentialService

        must_change_password = EssCredentialService(self._db).must_change_password(
            emp.id
        )
        pending_policy_count = self._compliance().pending_policy_count(ctx)
        is_ess_admin = ess_role == "admin"

        from modules.organization.models.company import OrgCompany
        from modules.organization.models.hierarchy import OrgDepartment

        company_name: str | None = None
        if emp.company_id:
            company = self._db.get(OrgCompany, emp.company_id)
            if company and not getattr(company, "is_deleted", False):
                company_name = getattr(company, "company_name", None)

        department_name: str | None = None
        if emp.department_id:
            dept = self._db.get(OrgDepartment, emp.department_id)
            if dept and not getattr(dept, "is_deleted", False):
                department_name = getattr(dept, "department_name", None)

        manager_name: str | None = None
        manager_id = getattr(emp, "reporting_manager_id", None)
        if manager_id:
            from modules.master_data.models.employee import MasterEmployee

            manager = self._db.get(MasterEmployee, manager_id)
            if manager and not getattr(manager, "is_deleted", False):
                manager_name = f"{manager.first_name} {manager.last_name}".strip()

        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        photo_uri = getattr(profile, "profile_photo_storage_uri", None) if profile else None
        photo_updated = (
            getattr(profile, "profile_photo_updated_at", None) if profile else None
        )
        social_uri = getattr(profile, "social_photo_storage_uri", None) if profile else None
        social_updated = (
            getattr(profile, "social_photo_updated_at", None) if profile else None
        )

        return EssMeResponse(
            employee_id=emp.id,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            department_id=emp.department_id,
            employee_code=emp.employee_code,
            first_name=emp.first_name,
            last_name=emp.last_name,
            email=emp.email,
            mobile=emp.mobile,
            designation=emp.designation,
            date_of_joining=emp.date_of_joining,
            status=emp.status,
            display_name=f"{emp.first_name} {emp.last_name}".strip(),
            user_id=ctx.user_id or emp.user_id,
            company_name=company_name,
            department_name=department_name,
            manager_name=manager_name,
            date_of_birth=getattr(emp, "date_of_birth", None),
            role_codes=role_codes,
            ess_role=ess_role,
            is_manager=is_manager,
            can_approve_team_leave=can_approve_team_leave,
            pending_approvals_count=pending_approvals_count,
            must_change_password=must_change_password,
            pending_policy_count=pending_policy_count,
            is_ess_admin=is_ess_admin,
            admin_use_web_portal=is_ess_admin,
            has_profile_photo=bool(photo_uri),
            profile_photo_updated_at=photo_updated,
            has_social_photo=bool(social_uri),
            social_photo_updated_at=social_updated,
        )

    def update_me(self, ctx: TenantContext, *, mobile: str | None = None) -> EssMeResponse:
        emp = self.resolve_employee(ctx)
        fields: dict = {}
        if mobile is not None:
            cleaned = mobile.strip()
            if len(cleaned) < 8:
                raise AppException("mobile must be at least 8 characters")
            fields["mobile"] = cleaned
        if fields:
            from modules.master_data.service.employee_service import EmployeeService

            EmployeeService(self._db).update_employee(ctx, emp.id, **fields)
        return self.get_me(ctx)

    def _face_runtime(self, ctx: TenantContext):
        from modules.ess.face_settings import resolve_face_settings

        return resolve_face_settings(self._db, ctx.tenant_id)

    def check_face_preview(
        self,
        ctx: TenantContext,
        *,
        image_base64: str,
        challenge_id: str | None = None,
        session_token: str | None = None,
    ) -> tuple[bool, int | None]:
        """Detect face in a probe frame for live selfie UX. Does not store anything.

        When challenge_id + session_token are provided, stamps the live camera
        session so submit can prove the in-app camera was used.
        """
        from modules.ess.face_capture_challenge import stamp_live_probe
        from modules.ess.face_match import FaceMatchUnavailableError, face_present
        from modules.ess.face_utils import _decode_image_bytes

        emp = self.resolve_employee(ctx)
        face_cfg = self._face_runtime(ctx)
        try:
            raw = _decode_image_bytes(image_base64)
        except ValueError as exc:
            raise AppException(str(exc)) from exc
        if len(raw) > 2 * 1024 * 1024:
            raise AppException("Preview image too large")
        try:
            found = face_present(raw)
        except FaceMatchUnavailableError as exc:
            raise AppException(str(exc)) from exc
        except Exception as exc:  # noqa: BLE001
            raise AppException(f"Face preview failed ({exc})") from exc

        probe_count: int | None = None
        if found and challenge_id and session_token:
            probe_count = stamp_live_probe(
                tenant_id=ctx.tenant_id,
                employee_id=emp.id,
                challenge_id=challenge_id,
                session_token=session_token,
                capture_security=face_cfg.capture_security,
            )
        return found, probe_count

    def create_face_capture_challenge(
        self, ctx: TenantContext, *, purpose: str
    ):
        from modules.ess.face_capture_challenge import issue_challenge
        from modules.ess.schemas import EssFaceCaptureChallengeResponse

        emp = self.resolve_employee(ctx)
        face_cfg = self._face_runtime(ctx)
        purpose_norm = (purpose or "").strip().lower()
        if purpose_norm not in {"enroll", "punch", "verify"}:
            raise AppException("purpose must be enroll, punch, or verify")
        # Attendance / login verify: camera + 1:1 match only (no pose challenge).
        # Enroll may still use capture_security when enabled in settings.
        secured = (
            face_cfg.capture_security if purpose_norm == "enroll" else False
        )
        chal = issue_challenge(
            tenant_id=ctx.tenant_id,
            employee_id=emp.id,
            user_id=ctx.user_id,
            purpose=purpose_norm,  # type: ignore[arg-type]
            capture_security=secured,
            challenge_ttl_seconds=face_cfg.challenge_ttl_seconds,
            min_live_probes=face_cfg.min_live_probes if secured else 0,
        )
        return EssFaceCaptureChallengeResponse(
            challenge_id=chal.challenge_id,
            nonce=chal.nonce,
            session_token=chal.session_token,
            purpose=chal.purpose,
            instruction=chal.instruction,
            instruction_text=chal.instruction_text,
            expires_in_seconds=chal.expires_in_seconds,
            min_live_probes=chal.min_live_probes,
            capture_security_enabled=secured,
        )

    def _require_live_capture(
        self,
        ctx: TenantContext,
        emp,
        *,
        purpose: str,
        image_base64: str,
        image_base64_prev: str | None,
        challenge_id: str | None,
        nonce: str | None,
        session_token: str | None,
        reject_enrolled_fingerprint: bool = False,
        enrolled_fingerprint: str | None = None,
        face_cfg=None,
    ) -> tuple[bytes, str]:
        """Challenge + pose/motion liveness + replay binding. Returns (raw, fingerprint)."""
        from modules.ess.face_capture_challenge import (
            assert_fingerprint_not_replayed,
            consume_challenge,
        )
        from modules.ess.face_liveness import (
            is_near_enrolled_fingerprint,
            verify_capture_liveness,
        )
        from modules.ess.face_match import (
            FaceMatchUnavailableError,
            FaceNotDetectedError,
            require_quality_face,
        )
        from modules.ess.face_utils import _decode_image_bytes, image_fingerprint

        cfg = face_cfg or self._face_runtime(ctx)
        try:
            raw = _decode_image_bytes(image_base64)
            fp = image_fingerprint(image_base64)
        except ValueError as exc:
            raise AppException(str(exc)) from exc

        # Punch/verify product path: live camera image + face match only.
        purpose_norm = (purpose or "").strip().lower()
        match_only = purpose_norm in {"punch", "verify"} or not cfg.capture_security

        if match_only:
            # Soft gate: enrollment/match path already requires a detectable face.
            try:
                require_quality_face(raw, strict=False)
            except FaceNotDetectedError as exc:
                raise AppException(str(exc)) from exc
            except FaceMatchUnavailableError as exc:
                raise AppException(str(exc)) from exc
            return raw, fp

        instruction = consume_challenge(
            tenant_id=ctx.tenant_id,
            employee_id=emp.id,
            user_id=ctx.user_id,
            purpose=purpose,  # type: ignore[arg-type]
            challenge_id=challenge_id,
            nonce=nonce,
            session_token=session_token,
            capture_security=cfg.capture_security,
            min_live_probes=cfg.min_live_probes,
        )
        if not image_base64_prev:
            raise ForbiddenException(
                "Live dual-frame capture required. Use the in-app camera."
            )
        try:
            prev_raw = _decode_image_bytes(image_base64_prev)
        except ValueError as exc:
            raise AppException(str(exc)) from exc

        try:
            verify_capture_liveness(
                instruction=instruction,
                primary_bytes=raw,
                secondary_bytes=prev_raw,
                motion_min_hamming=cfg.motion_min_hamming,
                motion_min_center_delta=cfg.motion_min_center_delta,
                pose_yaw_threshold=cfg.pose_yaw_threshold,
                pose_pitch_threshold=cfg.pose_pitch_threshold,
            )
            if cfg.strict_quality_gate:
                require_quality_face(raw, strict=True)
        except FaceNotDetectedError as exc:
            raise AppException(str(exc)) from exc
        except FaceMatchUnavailableError as exc:
            raise AppException(str(exc)) from exc
        except ValueError as exc:
            raise ForbiddenException(str(exc)) from exc

        from modules.ess.review_demo import is_review_demo_employee

        review_demo = is_review_demo_employee(emp)
        if (
            reject_enrolled_fingerprint
            and not review_demo
            and is_near_enrolled_fingerprint(
                enrolled_fingerprint,
                fp,
                max_hamming=cfg.enrolled_fp_max_hamming,
            )
        ):
            raise ForbiddenException(
                "Punch selfie looks like your saved profile photo file. "
                "Capture a fresh live photo from the camera."
            )

        if not review_demo:
            assert_fingerprint_not_replayed(
                tenant_id=ctx.tenant_id,
                employee_id=emp.id,
                fingerprint=fp,
                capture_security=cfg.capture_security,
                replay_ttl_seconds=cfg.replay_ttl_seconds,
            )
        return raw, fp

    def upload_profile_photo(
        self,
        ctx: TenantContext,
        *,
        image_base64: str,
        file_name: str | None = None,
        challenge_id: str | None = None,
        nonce: str | None = None,
        session_token: str | None = None,
        image_base64_prev: str | None = None,
    ) -> EssMeResponse:
        """Save a centered-face selfie and enroll face embedding (fail if no face)."""
        from modules.ess.face_match import (
            FaceMatchUnavailableError,
            FaceNotDetectedError,
            build_embedding_store,
            embed_face_bytes,
        )
        from modules.ess.profile_photo_storage import save_profile_photo_bytes

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        face_cfg = self._face_runtime(ctx)
        raw, fp = self._require_live_capture(
            ctx,
            emp,
            purpose="enroll",
            image_base64=image_base64,
            image_base64_prev=image_base64_prev,
            challenge_id=challenge_id,
            nonce=nonce,
            session_token=session_token,
            face_cfg=face_cfg,
        )

        try:
            embedding = embed_face_bytes(raw)
        except FaceNotDetectedError as exc:
            raise AppException(str(exc)) from exc
        except FaceMatchUnavailableError as exc:
            raise AppException(str(exc)) from exc
        except Exception as exc:  # noqa: BLE001 — surface OpenCV/runtime faults to the app
            raise AppException(
                f"Could not enroll face from selfie ({exc})"
            ) from exc

        existing = getattr(profile, "face_embedding", None)
        store = build_embedding_store(
            existing,
            embedding,
            fingerprint=fp,
            max_templates=face_cfg.max_templates,
        )

        name = (file_name or "selfie.jpg").strip() or "selfie.jpg"
        if "." not in name:
            name = f"{name}.jpg"

        uri, content_type, _size = save_profile_photo_bytes(
            company_id=emp.company_id,
            employee_id=emp.id,
            file_name=name,
            raw=raw,
        )
        now = datetime.now(timezone.utc)
        self._profiles.update(
            ctx,
            profile.id,
            profile_photo_storage_uri=uri,
            profile_photo_content_type=content_type,
            profile_photo_updated_at=now,
            face_auth_fingerprint=fp,
            face_embedding=store,
            face_embedding_updated_at=now,
            face_auth_enabled=True,
        )
        return self.get_me(ctx)

    def resolve_profile_photo_download(self, ctx: TenantContext):
        from modules.ess.profile_photo_storage import load_profile_photo_download

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        uri = getattr(profile, "profile_photo_storage_uri", None)
        if not uri:
            raise NotFoundException("Profile photo not found")
        return load_profile_photo_download(
            uri,
            content_type=getattr(profile, "profile_photo_content_type", None),
        )

    def upload_social_photo(
        self,
        ctx: TenantContext,
        *,
        image_base64: str,
        file_name: str | None = None,
    ) -> EssMeResponse:
        """Save iConnect+ social avatar (gallery/camera). Not used for attendance."""
        from modules.ess.face_utils import _decode_image_bytes
        from modules.ess.profile_photo_storage import save_social_photo_bytes

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        try:
            raw = _decode_image_bytes(image_base64)
        except ValueError as exc:
            raise AppException(str(exc)) from exc

        name = (file_name or "avatar.jpg").strip() or "avatar.jpg"
        if "." not in name:
            name = f"{name}.jpg"

        uri, content_type, _size = save_social_photo_bytes(
            company_id=emp.company_id,
            employee_id=emp.id,
            file_name=name,
            raw=raw,
        )
        now = datetime.now(timezone.utc)
        self._profiles.update(
            ctx,
            profile.id,
            social_photo_storage_uri=uri,
            social_photo_content_type=content_type,
            social_photo_updated_at=now,
        )
        return self.get_me(ctx)

    def resolve_social_photo_download(self, ctx: TenantContext):
        from modules.ess.profile_photo_storage import load_profile_photo_download

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        uri = getattr(profile, "social_photo_storage_uri", None)
        if not uri:
            raise NotFoundException("Social photo not found")
        return load_profile_photo_download(
            uri,
            content_type=getattr(profile, "social_photo_content_type", None),
        )

    def resolve_colleague_profile_photo_download(
        self, ctx: TenantContext, employee_id: UUID
    ):
        """Same-company iConnect+ social avatar (never attendance selfie)."""
        from sqlalchemy import select

        from modules.ess.profile_photo_storage import load_profile_photo_download
        from modules.hr.models.employee_profile import HrEmployeeProfile
        from modules.master_data.models.employee import MasterEmployee

        me = self.resolve_employee(ctx)
        target = self._db.get(MasterEmployee, employee_id)
        if (
            target is None
            or target.is_deleted
            or target.tenant_id != ctx.tenant_id
            or target.company_id != me.company_id
        ):
            raise NotFoundException("Profile photo not found")
        profile = self._db.scalar(
            select(HrEmployeeProfile).where(
                HrEmployeeProfile.employee_id == target.id,
                HrEmployeeProfile.is_deleted.is_(False),
            )
        )
        uri = getattr(profile, "social_photo_storage_uri", None) if profile else None
        if not uri:
            raise NotFoundException("Profile photo not found")
        return load_profile_photo_download(
            uri,
            content_type=getattr(profile, "social_photo_content_type", None),
        )

    def get_hrms_profile(self, ctx: TenantContext, *, refresh: bool = False) -> HrmsUserProfileResponse:
        """Caller's profile + leave balances from the remote HRMS configured by the tenant admin."""
        from modules.foundation.service.hrms_user_profile_service import HrmsUserProfileService

        if ctx.user_id is None:
            raise ForbiddenException("Authenticated user required")
        view = HrmsUserProfileService(self._db).get_for_user(
            tenant_id=ctx.tenant_id,
            user_id=ctx.user_id,
            actor_user_id=ctx.user_id,
            force_refresh=refresh,
        )
        return HrmsUserProfileResponse.model_validate(view)

    def list_leave_types(self, ctx: TenantContext) -> list[EssLeaveTypeResponse]:
        emp = self.resolve_employee(ctx)
        # Real tenants often have HRMS balances but no hr_leave_type rows yet —
        # ensure CL/SL/EL so Apply Leave chips are never empty.
        rows = self._leave_types.ensure_ess_defaults(ctx, emp.company_id)
        return [
            EssLeaveTypeResponse.model_validate(row)
            for row in rows
            if str(getattr(row, "status", "active") or "active").lower() == "active"
        ]

    def list_leave_balances(self, ctx: TenantContext) -> list[EssLeaveBalanceResponse]:
        emp = self.resolve_employee(ctx)
        rows = self._leave_balances.list(ctx, emp.company_id, employee_id=emp.id)
        return [EssLeaveBalanceResponse.model_validate(row) for row in rows]

    def list_leave_requests(self, ctx: TenantContext) -> list[EssLeaveRequestResponse]:
        emp = self.resolve_employee(ctx)
        rows = self._leave_requests.list(ctx, emp.company_id)
        return [_leave_request_response(row) for row in rows if row.employee_id == emp.id]

    def _ensure_leave_balance_from_hrms(
        self,
        ctx: TenantContext,
        *,
        emp,
        leave_type_id: UUID,
        start_date: date,
    ) -> None:
        """If ERP has no open balance for this type/FY, seed from HRMS profile snapshot."""
        from decimal import Decimal

        from modules.foundation.models.hrms_user_profile import HrmsUserProfile
        from modules.foundation.service.hrms_user_profile_service import (
            _normalize_leave_balances,
        )
        from modules.hr.domain.leave_accrual_calendar import leave_financial_year
        from modules.hr.models.leave_type import HrLeaveType
        from modules.hr.service.leave_service import LeaveBalanceService

        fy = leave_financial_year(start_date)
        existing = None
        for bal in self._leave_balances.list(ctx, emp.company_id, employee_id=emp.id):
            if (
                bal.leave_type_id == leave_type_id
                and bal.balance_year == fy
                and str(getattr(bal, "status", "")).lower() == "open"
                and not getattr(bal, "is_deleted", False)
            ):
                existing = bal
                break
        if existing is not None:
            return

        lt = self._db.get(HrLeaveType, leave_type_id)
        if lt is None or getattr(lt, "is_deleted", False):
            return
        code = (getattr(lt, "leave_type_code", None) or "").strip().upper()
        if not code:
            return

        profile = self._db.scalar(
            select(HrmsUserProfile).where(
                HrmsUserProfile.tenant_id == ctx.tenant_id,
                HrmsUserProfile.employee_id == emp.id,
                HrmsUserProfile.is_deleted.is_(False),
            ).limit(1)
        )
        if profile is None:
            return
        hrms_rows = _normalize_leave_balances(profile.leave_balances)
        match = next(
            (
                row
                for row in hrms_rows
                if str(row.get("leave_type_code") or "").strip().upper() == code
            ),
            None,
        )
        if match is None:
            return

        def _d(key: str) -> Decimal:
            try:
                return Decimal(str(match.get(key) if match.get(key) is not None else 0))
            except Exception:  # noqa: BLE001
                return Decimal("0")

        opening = _d("opening_balance")
        accrued = _d("accrued")
        used = _d("used")
        closing = match.get("closing_balance")
        if closing is None:
            closing_bal = opening + accrued - used
        else:
            try:
                closing_bal = Decimal(str(closing))
            except Exception:  # noqa: BLE001
                closing_bal = opening + accrued - used

        LeaveBalanceService(self._db).create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            leave_type_id=leave_type_id,
            balance_year=fy,
            opening_balance=opening,
            accrued=accrued,
            used=used,
            closing_balance=closing_bal,
            status="open",
        )

    def create_leave_request(
        self, ctx: TenantContext, body: EssLeaveRequestCreate
    ) -> EssLeaveRequestResponse:
        from modules.ess.feature_flags import require_flag

        require_flag(self._db, tenant_id=ctx.tenant_id, flag_key="leave")
        emp = self.resolve_employee(ctx)
        self._ensure_leave_balance_from_hrms(
            ctx,
            emp=emp,
            leave_type_id=body.leave_type_id,
            start_date=body.start_date,
        )
        row = self._leave_requests.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            leave_type_id=body.leave_type_id,
            start_date=body.start_date,
            end_date=body.end_date,
            days_count=body.days_count,
            reason=body.reason,
            portion=body.portion,
        )
        submitted = self._leave_requests.submit(ctx, row.id)
        leave_type_code = None
        try:
            from modules.hr.models.leave_type import HrLeaveType

            lt = self._db.get(HrLeaveType, body.leave_type_id)
            if lt is not None and not getattr(lt, "is_deleted", False):
                leave_type_code = (getattr(lt, "leave_type_code", None) or "").strip() or None
        except Exception:  # noqa: BLE001
            leave_type_code = None
        self._push_hrms_request(
            ctx,
            resource_type="leave_requests",
            local_id=submitted.id,
            employee_id=emp.id,
            document_number=getattr(submitted, "document_number", None),
            status=getattr(submitted, "status", "submitted"),
            body={
                "leave_type_code": leave_type_code,
                "leave_type_id": str(body.leave_type_id),
                "start_date": body.start_date.isoformat(),
                "end_date": body.end_date.isoformat(),
                "days_count": float(getattr(submitted, "days_count", body.days_count) or body.days_count),
                "reason": body.reason,
                "portion": body.portion,
            },
        )
        return _leave_request_response(submitted)

    def get_leave_request(self, ctx: TenantContext, request_id: UUID) -> EssLeaveRequestResponse:
        emp = self.resolve_employee(ctx)
        row = self._leave_requests.get(ctx, request_id)
        if row.employee_id != emp.id:
            raise NotFoundException("Leave request not found")
        return _leave_request_response(row)

    def cancel_leave_request(self, ctx: TenantContext, request_id: UUID) -> EssLeaveRequestResponse:
        emp = self.resolve_employee(ctx)
        row = self._leave_requests.cancel(ctx, request_id, employee_id=emp.id)
        self._push_hrms_request(
            ctx,
            resource_type="leave_requests",
            local_id=row.id,
            employee_id=emp.id,
            document_number=getattr(row, "document_number", None),
            status="cancelled",
            body={"action": "cancel"},
        )
        return _leave_request_response(row)

    def _push_hrms_request(
        self,
        ctx: TenantContext,
        *,
        resource_type: str,
        local_id: UUID,
        employee_id: UUID,
        document_number: str | None,
        status: str,
        body: dict,
    ) -> None:
        """Best-effort HRMS submit. Savepoint so outbound DB errors never poison ESS commit."""
        try:
            from modules.foundation.service.hrms_outbound_client import HrmsOutboundClient

            # Nested transaction: IntegrityError/flush fail rolls back only this block.
            with self._db.begin_nested():
                HrmsOutboundClient(self._db).push_request(
                    tenant_id=ctx.tenant_id,
                    resource_type=resource_type,
                    local_id=local_id,
                    employee_id=employee_id,
                    document_number=document_number,
                    status=status,
                    body=body,
                )
        except Exception as exc:  # noqa: BLE001 — never block ESS submit on HRMS outage
            logger.warning(
                "ESS HRMS push skipped type=%s local=%s err=%s",
                resource_type,
                local_id,
                exc,
            )

    def list_attendance(
        self,
        ctx: TenantContext,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
    ) -> list[EssAttendanceResponse]:
        emp = self.resolve_employee(ctx)
        # Filter in SQL — company-wide scan made ESS home/history feel slow.
        rows = self._attendance.list(ctx, emp.company_id, employee_id=emp.id)
        result: list[EssAttendanceResponse] = []
        for row in rows:
            if from_date and row.attendance_date < from_date:
                continue
            if to_date and row.attendance_date > to_date:
                continue
            result.append(_attendance_response(row))
        result.sort(key=lambda r: r.attendance_date, reverse=True)
        return result

    def attendance_summary(self, ctx: TenantContext, *, month: str):
        from calendar import monthrange

        from modules.ess.schemas import EssAttendanceSummaryResponse

        year_s, mon_s = month.split("-", 1)
        year, mon = int(year_s), int(mon_s)
        from_date = date(year, mon, 1)
        to_date = date(year, mon, monthrange(year, mon)[1])
        rows = self.list_attendance(ctx, from_date=from_date, to_date=to_date)
        present = late = wfh = 0
        ot_minutes = 0
        for row in rows:
            st = (row.attendance_status or "").lower()
            if st in {"present", "late", "on_duty", "half_day", "checked_in"} or row.check_in_at:
                present += 1
            if st == "late" or (row.late_minutes or 0) > 0:
                late += 1
            if st == "work_from_home":
                wfh += 1
            ot_minutes += int(row.overtime_minutes or 0)
        return EssAttendanceSummaryResponse(
            month=month,
            present_days=present,
            late_days=late,
            total_overtime_minutes=ot_minutes,
            work_from_home_days=wfh,
        )

    def get_punch_policy(self, ctx: TenantContext):
        from modules.ess.schemas import EssPunchPolicyResponse

        emp = self.resolve_employee(ctx)
        rule = self._att_rules.get_active(ctx, emp.company_id)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        face_enrolled = self._is_face_enrolled(profile)
        from core.config import settings

        face_cfg = self._face_runtime(ctx)
        threshold = face_cfg.match_threshold
        secured = face_cfg.capture_security
        from modules.ess.review_demo import is_review_demo_employee

        # Face match at punch is temporarily disabled until the pipeline is stable.
        # Re-enable selfie_required / face_at_punch_required when product turns it back on.
        # Store-review mode still relaxes geofence for non–review-demo accounts.
        if settings.ess_store_review_mode and not is_review_demo_employee(emp):
            return EssPunchPolicyResponse(
                geofence_required=False,
                selfie_required=False,
                face_at_punch_required=False,
                face_enrolled=False,
                face_match_threshold=threshold,
                enrollment_required_message=None,
                capture_security_enabled=False,
            )
        return EssPunchPolicyResponse(
            geofence_required=(
                False
                if is_review_demo_employee(emp)
                else bool(rule and rule.geofence_required)
            ),
            selfie_required=False,
            face_at_punch_required=False,
            face_enrolled=face_enrolled,
            face_match_threshold=threshold,
            enrollment_required_message=None,
            capture_security_enabled=secured,
        )

    @staticmethod
    def _is_face_enrolled(profile) -> bool:
        if profile is None:
            return False
        # Keep this import-light: punch-policy must not require numpy/OpenCV at import time.
        uri = getattr(profile, "profile_photo_storage_uri", None)
        if not uri:
            return False
        raw = getattr(profile, "face_embedding", None)
        if raw is None:
            return False
        if isinstance(raw, list):
            if raw and isinstance(raw[0], (int, float)):
                return len(raw) >= 64
            return any(
                (isinstance(item, list) and len(item) >= 64)
                or (
                    isinstance(item, dict)
                    and isinstance(item.get("embedding"), list)
                    and len(item["embedding"]) >= 64
                )
                for item in raw
            )
        if isinstance(raw, dict):
            templates = raw.get("templates")
            if isinstance(templates, list):
                return any(
                    (isinstance(item, list) and len(item) >= 64)
                    or (
                        isinstance(item, dict)
                        and isinstance(item.get("embedding"), list)
                        and len(item["embedding"]) >= 64
                    )
                    for item in templates
                )
            emb = raw.get("embedding")
            return isinstance(emb, list) and len(emb) >= 64
        return False

    def _approved_wfh_today(self, ctx: TenantContext, emp, day: date) -> bool:
        from modules.hr.service.wfh_service import WfhRequestService

        rows = WfhRequestService(self._db).list(ctx, emp.company_id)
        return WfhRequestService.is_approved_wfh_day(rows, emp.id, day)

    def _validate_punch_image(
        self, ctx: TenantContext, body: EssPunchRequest | None, policy
    ) -> tuple[str | None, Decimal | None]:
        """Validate punch selfie. Returns (legacy_hash, face_match_score). Fail-closed."""
        from modules.ess.face_capture_challenge import (
            bump_match_fail_streak,
            clear_match_fail_streak,
            record_near_miss,
        )
        from modules.ess.face_match import FaceMatchUnavailableError, compare_faces
        from modules.ess.profile_photo_storage import load_profile_photo_download

        image = body.image_base64 if body else None
        need_selfie = policy.selfie_required
        need_face = policy.face_at_punch_required
        if (need_selfie or need_face) and not image:
            raise AppException("Camera capture required for punch")
        if not image:
            return None, None

        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        face_cfg = self._face_runtime(ctx)

        if need_face and not self._is_face_enrolled(profile):
            raise AppException(
                policy.enrollment_required_message
                or "Upload a profile selfie before punching attendance"
            )

        enrolled_fp = (
            getattr(profile, "face_auth_fingerprint", None) if profile else None
        )
        # Attendance gate is 1:1 match vs enrolled selfie — do not reject
        # captures that "look like" the profile photo (same person is expected).
        probe_raw, fp = self._require_live_capture(
            ctx,
            emp,
            purpose="punch",
            image_base64=image,
            image_base64_prev=getattr(body, "image_base64_prev", None) if body else None,
            challenge_id=getattr(body, "challenge_id", None) if body else None,
            nonce=getattr(body, "nonce", None) if body else None,
            session_token=getattr(body, "session_token", None) if body else None,
            reject_enrolled_fingerprint=False,
            enrolled_fingerprint=enrolled_fp if isinstance(enrolled_fp, str) else None,
            face_cfg=face_cfg,
        )

        if not need_face:
            return fp, None

        uri = getattr(profile, "profile_photo_storage_uri", None)
        try:
            download = load_profile_photo_download(
                uri,
                content_type=getattr(profile, "profile_photo_content_type", None),
            )
            if download.content is not None:
                enrolled_raw = download.content
            elif download.path:
                from pathlib import Path as _Path

                enrolled_raw = _Path(download.path).read_bytes()
            else:
                raise NotFoundException("Enrolled profile photo missing")
        except AppException:
            raise
        except NotFoundException:
            raise
        except Exception as exc:  # noqa: BLE001
            raise AppException(
                "Could not load enrolled profile selfie for face match"
            ) from exc

        # Also reject exact/near reuse of recent punch hashes (DB).
        # Review demo accounts may retest the same camera setup many times.
        from modules.ess.review_demo import is_review_demo_employee

        if not is_review_demo_employee(emp):
            self._reject_recent_attendance_selfie_replay(
                ctx, emp, fp, max_hamming=face_cfg.recent_punch_fp_max_hamming
            )

        emb = getattr(profile, "face_embedding", None)
        try:
            result = compare_faces(
                enrolled_raw,
                probe_raw,
                enrolled_embedding=emb,
                threshold=face_cfg.match_threshold,
            )
        except FaceMatchUnavailableError as exc:
            raise AppException(str(exc)) from exc

        if not result.enrolled_face_found:
            raise AppException(
                "Enrolled selfie has no detectable face. Re-upload your profile photo."
            )
        if not result.probe_face_found:
            raise AppException(
                "No face detected in punch selfie. Center your face in the circle and retry."
            )
        score = Decimal(str(round(result.similarity, 4)))
        thr = face_cfg.match_threshold
        if not result.matched:
            if result.similarity >= face_cfg.near_miss_floor:
                record_near_miss(
                    tenant_id=ctx.tenant_id,
                    employee_id=emp.id,
                    score=result.similarity,
                    threshold=thr,
                    action="punch",
                )
            streak = bump_match_fail_streak(
                tenant_id=ctx.tenant_id, employee_id=emp.id
            )
            hint = ""
            if streak >= face_cfg.reenroll_fail_streak:
                hint = (
                    " Multiple failures detected — re-upload a clearer profile selfie "
                    "(Profile → photo) if your appearance changed."
                )
            raise ForbiddenException(
                "Face does not match. "
                f"Score {result.similarity:.0%} is below the "
                f"{thr:.0%} attendance threshold. "
                f"Center your face with good lighting and try again.{hint}"
            )
        clear_match_fail_streak(tenant_id=ctx.tenant_id, employee_id=emp.id)
        return fp, score

    def _reject_recent_attendance_selfie_replay(
        self,
        ctx: TenantContext,
        emp,
        fingerprint: str,
        *,
        max_hamming: int = 8,
    ) -> None:
        from modules.ess.face_utils import fingerprints_match

        rows = [
            row
            for row in self._attendance.list(ctx, emp.company_id, employee_id=emp.id)
        ][:14]
        for row in rows:
            for attr in ("check_in_selfie_hash", "check_out_selfie_hash"):
                stored = getattr(row, attr, None)
                if stored and fingerprints_match(
                    stored, fingerprint, max_hamming=max_hamming
                ):
                    raise ForbiddenException(
                        "This selfie matches a recent attendance capture. "
                        "Take a new live photo."
                    )

    def _geofence_locations(self, ctx: TenantContext, emp: EmployeeEntity) -> list[OrgLocation]:
        stmt = select(OrgLocation).where(
            OrgLocation.tenant_id == ctx.tenant_id,
            OrgLocation.company_id == emp.company_id,
            OrgLocation.is_deleted.is_(False),
            OrgLocation.status == "active",
            OrgLocation.geofence_radius_meters.isnot(None),
            OrgLocation.latitude.isnot(None),
            OrgLocation.longitude.isnot(None),
        )
        rows = list(self._db.scalars(stmt).all())
        branch_rows = [r for r in rows if r.branch_id == emp.branch_id]
        return branch_rows if branch_rows else rows

    def _validate_geofence(
        self,
        ctx: TenantContext,
        emp: EmployeeEntity,
        latitude: float | None,
        longitude: float | None,
    ) -> None:
        rule = self._att_rules.get_active(ctx, emp.company_id)
        from core.config import settings

        if settings.ess_store_review_mode:
            return
        geofence_required = bool(rule and rule.geofence_required)
        locations = self._geofence_locations(ctx, emp)
        if not locations and not geofence_required:
            return
        if latitude is None or longitude is None:
            raise AppException("GPS coordinates required for punch at this location")
        if not locations:
            # Policy requires GPS but no fence configured - accept any coords.
            return
        for loc in locations:
            dist = _haversine_meters(
                float(latitude),
                float(longitude),
                float(loc.latitude),
                float(loc.longitude),
            )
            if dist <= float(loc.geofence_radius_meters):
                return
        raise ConflictException("Punch location is outside the allowed geofence")

    def _resolve_shift(self, ctx: TenantContext, emp: EmployeeEntity, day: date):
        """Prefer published roster for the day; else active/approved shift assignment."""
        return EssHrAdapter(self._db).resolve_shift(ctx, employee_id=emp.id, day=day)

    @staticmethod
    def _shift_window(
        shift, day: date, tz: ZoneInfo
    ) -> tuple[datetime, datetime]:
        start = datetime.combine(day, shift.start_time, tzinfo=tz)
        end = datetime.combine(day, shift.end_time, tzinfo=tz)
        if shift.is_overnight or end <= start:
            end = end + timedelta(days=1)
        return start, end

    def _check_in_status_fields(
        self, shift, local_now: datetime, *, ctx: TenantContext | None = None, company_id: UUID | None = None
    ) -> dict:
        if shift is None:
            return {"attendance_status": "checked_in", "shift_id": None, "late_minutes": None}
        start, _ = self._shift_window(shift, local_now.date(), local_now.tzinfo)  # type: ignore[arg-type]
        grace = int(shift.grace_minutes or 0)
        if ctx is not None and company_id is not None:
            status, late_minutes = self._att_rules.resolve_checkin_status(
                ctx,
                company_id,
                check_in_at=local_now,
                shift_start=shift.start_time,
                shift_grace_minutes=grace,
                shift_id=str(shift.id),
                shift_code=str(shift.shift_code or ""),
            )
            return {
                "attendance_status": status,
                "shift_id": shift.id,
                "late_minutes": late_minutes,
            }
        late_minutes = int((local_now - start).total_seconds() // 60) - grace
        if late_minutes > 0:
            return {
                "attendance_status": "late",
                "shift_id": shift.id,
                "late_minutes": late_minutes,
            }
        return {
            "attendance_status": "checked_in",
            "shift_id": shift.id,
            "late_minutes": 0,
        }

    def _check_out_ot_fields(
        self,
        shift,
        local_now: datetime,
        current_status: str | None,
        *,
        total_hours: Decimal | None = None,
        company_id: UUID | None = None,
        ctx: TenantContext | None = None,
    ) -> dict:
        fields: dict = {
            "attendance_status": current_status or "present",
        }
        early_leave_minutes = 0
        if shift is not None:
            _, end = self._shift_window(shift, local_now.date(), local_now.tzinfo)  # type: ignore[arg-type]
            grace = int(shift.grace_minutes or 0)
            delta_min = int((local_now - end).total_seconds() // 60)
            fields["shift_id"] = shift.id
            if delta_min > 0:
                fields["overtime_minutes"] = delta_min
                fields["early_leave_minutes"] = 0
            else:
                early = abs(delta_min) - grace
                fields["overtime_minutes"] = 0
                if early > 0:
                    fields["early_leave_minutes"] = early
                    early_leave_minutes = early
                else:
                    fields["early_leave_minutes"] = 0

        # Half-day from hours + early-leave threshold (attendance rule)
        if ctx is not None and company_id is not None:
            fields["attendance_status"] = self._att_rules.resolve_checkout_status(
                ctx,
                company_id,
                total_hours=total_hours,
                current_status=fields["attendance_status"],
                early_leave_minutes=early_leave_minutes or None,
            )
        elif early_leave_minutes >= 120 and (current_status or "present") in {"present", "late"}:
            fields["attendance_status"] = "half_day"
        return fields

    def _record_punch_event(
        self,
        ctx: TenantContext,
        emp,
        *,
        attendance_id,
        punch_action: str,
        punched_at,
        latitude: float | None,
        longitude: float | None,
        client_platform: str | None,
        capture_mode: str,
        face_score: Decimal | None,
        source: str,
    ) -> None:
        self._attendance.record_punch_event(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            attendance_id=attendance_id,
            punch_action=punch_action,
            punched_at=punched_at,
            latitude=latitude,
            longitude=longitude,
            client_platform=client_platform,
            client_channel="ess_app",
            capture_mode=capture_mode,
            face_match_score=face_score,
            source=source,
        )

    def list_punch_events(
        self,
        ctx: TenantContext,
        *,
        from_date: date | None = None,
        to_date: date | None = None,
    ):
        from modules.ess.schemas import EssPunchEventResponse

        emp = self.resolve_employee(ctx)
        rows = self._attendance.list_punch_events(
            ctx,
            company_id=emp.company_id,
            employee_id=emp.id,
            from_date=from_date,
            to_date=to_date,
        )
        out: list[EssPunchEventResponse] = []
        for row in rows:
            lat = getattr(row, "latitude", None)
            lng = getattr(row, "longitude", None)
            score = getattr(row, "face_match_score", None)
            out.append(
                EssPunchEventResponse(
                    id=row.id,
                    attendance_id=getattr(row, "attendance_id", None),
                    punch_action=row.punch_action,
                    punched_at=row.punched_at,
                    latitude=float(lat) if lat is not None else None,
                    longitude=float(lng) if lng is not None else None,
                    client_platform=getattr(row, "client_platform", None),
                    client_channel=getattr(row, "client_channel", None) or "ess_app",
                    capture_mode=getattr(row, "capture_mode", None) or "none",
                    face_match_score=float(score) if score is not None else None,
                    source=row.source,
                    employee_id=row.employee_id,
                )
            )
        return out

    def punch(
        self,
        ctx: TenantContext,
        body: EssPunchRequest | None = None,
    ) -> EssPunchResponse:
        from modules.ess.feature_flags import require_flag

        require_flag(self._db, tenant_id=ctx.tenant_id, flag_key="attendance")
        emp = self.resolve_employee(ctx)
        local_now = _business_now()
        today = local_now.date()
        policy = self.get_punch_policy(ctx)
        selfie_hash, face_score = self._validate_punch_image(ctx, body, policy)

        wfh_day = self._approved_wfh_today(ctx, emp, today)
        latitude = body.latitude if body else None
        longitude = body.longitude if body else None
        client_platform = (
            getattr(body, "client_platform", None) if body else None
        )
        if not wfh_day:
            self._validate_geofence(ctx, emp, latitude, longitude)

        now_utc = local_now.astimezone(timezone.utc)
        geo_fields: dict = {}
        if latitude is not None and longitude is not None:
            geo_fields["latitude"] = Decimal(str(latitude))
            geo_fields["longitude"] = Decimal(str(longitude))

        punch_source = "web" if wfh_day else "mobile"
        capture_mode = (
            "face_match"
            if (
                policy.face_at_punch_required
                or policy.selfie_required
                or face_score is not None
            )
            else "none"
        )
        check_in_face_fields: dict = {}
        if face_score is not None:
            check_in_face_fields["check_in_face_match_score"] = face_score
        check_out_face_fields: dict = {}
        if face_score is not None:
            check_out_face_fields["check_out_face_match_score"] = face_score

        shift = self._resolve_shift(ctx, emp, today)
        check_in_fields = self._check_in_status_fields(
            shift, local_now, ctx=ctx, company_id=emp.company_id
        )
        if wfh_day:
            check_in_fields["attendance_status"] = "work_from_home"

        def _emit(action: str, attendance_row) -> EssPunchResponse:
            self._record_punch_event(
                ctx,
                emp,
                attendance_id=getattr(attendance_row, "id", None),
                punch_action=action,
                punched_at=now_utc,
                latitude=latitude,
                longitude=longitude,
                client_platform=client_platform,
                capture_mode=capture_mode,
                face_score=face_score,
                source=punch_source,
            )
            return EssPunchResponse(
                action=action, attendance=_attendance_response(attendance_row)
            )

        rows = [
            row
            for row in self._attendance.list(ctx, emp.company_id, employee_id=emp.id)
            if row.attendance_date == today
        ]
        if not rows:
            created = self._attendance.create(
                ctx,
                branch_id=emp.branch_id,
                employee_id=emp.id,
                company_id=emp.company_id,
                attendance_date=today,
                check_in_at=now_utc,
                total_hours=None,
                source=punch_source,
                check_in_selfie_hash=selfie_hash,
                **check_in_face_fields,
                **check_in_fields,
                **geo_fields,
            )
            return _emit("check_in", created)

        current = rows[0]
        if getattr(current, "status", None) == "locked":
            raise ConflictException("Today's attendance is locked")
        if getattr(current, "check_out_at", None) is not None:
            from core.config import settings as app_settings

            # Store-review staging / App Review demo accounts: let reviewers
            # re-open a session after checkout so Check In → Check Out can be
            # demonstrated more than once per day.
            from modules.ess.review_demo import is_review_demo_employee

            allow_repunch = (
                app_settings.ess_store_review_mode
                or is_review_demo_employee(emp)
            )
            if allow_repunch:
                reopened = self._attendance.update(
                    ctx,
                    current.id,
                    check_in_at=now_utc,
                    check_out_at=None,
                    total_hours=None,
                    source=punch_source,
                    check_in_selfie_hash=selfie_hash,
                    status="recorded",
                    **check_in_face_fields,
                    **check_in_fields,
                    **geo_fields,
                )
                return _emit("check_in", reopened)

            # Biometric/HRMS may finalize Present + checkout at 8h30m span.
            # App punch-out must still work afterward (source biometric/device/manual).
            day_source = (getattr(current, "source", None) or "").strip().lower()
            biometric_close = day_source in {"biometric", "device"}
            if not biometric_close:
                # Last checkout event from biometric also unlocks app punch-out.
                events = self._attendance.list_punch_events(
                    ctx,
                    company_id=emp.company_id,
                    employee_id=emp.id,
                    from_date=today,
                    to_date=today,
                )
                outs = [
                    e
                    for e in events
                    if (e.punch_action or "").lower() == "check_out"
                ]
                if outs:
                    last_out = outs[-1]
                    biometric_close = (last_out.source or "").lower() in {
                        "biometric",
                        "device",
                    }
            if not biometric_close:
                raise ConflictException("Already checked out for today")
            # Fall through to app check-out update below.

        check_in = getattr(current, "check_in_at", None)
        if check_in is None:
            updated_in = self._attendance.update(
                ctx,
                current.id,
                check_in_at=now_utc,
                total_hours=None,
                source=punch_source,
                check_in_selfie_hash=selfie_hash,
                **check_in_face_fields,
                **check_in_fields,
                **geo_fields,
            )
            return _emit("check_in", updated_in)

        total_hours = compute_total_hours(check_in, now_utc)
        checkout_fields = self._check_out_ot_fields(
            shift,
            local_now,
            getattr(current, "attendance_status", None),
            total_hours=total_hours,
            company_id=emp.company_id,
            ctx=ctx,
        )
        updated = self._attendance.update(
            ctx,
            current.id,
            check_out_at=now_utc,
            total_hours=total_hours,
            source=punch_source,
            check_out_selfie_hash=selfie_hash,
            **check_out_face_fields,
            **checkout_fields,
            **geo_fields,
        )
        self._maybe_credit_holiday_compoff(ctx, emp, today, updated)
        self._maybe_credit_ot_compoff(ctx, emp, today, updated)
        return _emit("check_out", updated)

    def _maybe_credit_holiday_compoff(self, ctx: TenantContext, emp, today: date, attendance_row) -> None:
        """If employee worked (checked out) on a published holiday, credit 1 Comp Off day."""
        notes = str(getattr(attendance_row, "notes", None) or "")
        if "holiday_compoff_credited" in notes:
            return
        status = getattr(attendance_row, "attendance_status", None)
        if status not in {"present", "late", "on_duty", "half_day"}:
            return
        if getattr(attendance_row, "check_out_at", None) is None:
            return

        from modules.hr.service.leave_service import _holiday_dates_from_json

        holiday_dates: set[date] = set()
        for cal in self._holidays.list(ctx, emp.company_id):
            if getattr(cal, "status", None) != HolidayCalendarStatus.PUBLISHED.value:
                continue
            if int(getattr(cal, "calendar_year", 0) or 0) != today.year:
                continue
            holiday_dates |= _holiday_dates_from_json(getattr(cal, "holidays_json", None))
        if today not in holiday_dates:
            return

        try:
            self._leave_balances.credit_compoff(
                ctx,
                branch_id=emp.branch_id,
                employee_id=emp.id,
                days=Decimal("1"),
                company_id=emp.company_id,
                reason=f"holiday_work:{today.isoformat()}",
                earned_date=today,
            )
            marker = "holiday_compoff_credited"
            new_notes = f"{notes} | {marker}".strip(" |") if notes else marker
            self._attendance.update(ctx, attendance_row.id, notes=new_notes)
        except Exception:
            pass

    def _maybe_credit_ot_compoff(self, ctx: TenantContext, emp, today: date, attendance_row) -> None:
        """Credit Comp Off from OT / week-off hours using attendance-rule thresholds."""
        notes = str(getattr(attendance_row, "notes", None) or "")
        if "ot_compoff_credited" in notes or "holiday_compoff_credited" in notes:
            return
        if getattr(attendance_row, "check_out_at", None) is None:
            return

        rule = self._att_rules.get_active(ctx, emp.company_id)
        if rule is None or not bool(getattr(rule, "compoff_auto_credit", True)):
            return

        ot_minutes = int(getattr(attendance_row, "overtime_minutes", 0) or 0)
        hours = (Decimal(ot_minutes) / Decimal("60")).quantize(Decimal("0.01"))

        # Week-off work: use total hours when OT minutes were not computed (no shift)
        if hours <= 0:
            try:
                from modules.hr.service.attendance_policy_service import WeeklyOffPolicyService

                if WeeklyOffPolicyService(self._db).is_off_day(ctx, emp.company_id, today):
                    total = getattr(attendance_row, "total_hours", None)
                    if total is not None:
                        hours = Decimal(str(total))
            except Exception:
                pass

        if hours <= 0:
            return

        half = Decimal(str(getattr(rule, "compoff_half_day_hours", 4) or 4))
        full = Decimal(str(getattr(rule, "compoff_full_day_hours", 8) or 8))
        if hours >= full:
            days = Decimal("1")
        elif hours >= half:
            days = Decimal("0.5")
        else:
            return

        try:
            self._leave_balances.credit_compoff(
                ctx,
                branch_id=emp.branch_id,
                employee_id=emp.id,
                days=days,
                company_id=emp.company_id,
                reason=f"ot_hours:{hours}:{today.isoformat()}",
                earned_date=today,
            )
            marker = "ot_compoff_credited"
            new_notes = f"{notes} | {marker}".strip(" |") if notes else marker
            self._attendance.update(ctx, attendance_row.id, notes=new_notes)
        except Exception:
            pass

    def list_on_duty(self, ctx: TenantContext):
        from modules.hr.service.on_duty_ot_service import OnDutyRequestService

        emp = self.resolve_employee(ctx)
        rows = OnDutyRequestService(self._db).list(ctx, emp.company_id)
        return [r for r in rows if r.employee_id == emp.id]

    def create_on_duty(
        self,
        ctx: TenantContext,
        *,
        duty_date: date,
        end_date: date | None = None,
        portion: str = "full_day",
        duty_location: str | None = None,
        purpose: str | None = None,
        reason: str | None = None,
    ):
        from modules.hr.service.on_duty_ot_service import OnDutyRequestService

        emp = self.resolve_employee(ctx)
        svc = OnDutyRequestService(self._db)
        row = svc.create(
            ctx,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            duty_date=duty_date,
            end_date=end_date,
            portion=portion,
            duty_location=duty_location,
            purpose=purpose,
            reason=reason,
            status="draft",
        )
        submitted = svc.submit(ctx, row.id)
        self._push_hrms_request(
            ctx,
            resource_type="on_duty_requests",
            local_id=submitted.id,
            employee_id=emp.id,
            document_number=getattr(submitted, "document_number", None),
            status=getattr(submitted, "status", "submitted"),
            body={
                "duty_date": duty_date.isoformat(),
                "end_date": end_date.isoformat() if end_date else None,
                "portion": portion,
                "duty_location": duty_location,
                "purpose": purpose,
                "reason": reason,
            },
        )
        return submitted

    def list_wfh(self, ctx: TenantContext):
        from modules.hr.service.wfh_service import WfhRequestService

        emp = self.resolve_employee(ctx)
        rows = WfhRequestService(self._db).list(ctx, emp.company_id)
        return [r for r in rows if r.employee_id == emp.id]

    def create_wfh(
        self,
        ctx: TenantContext,
        *,
        wfh_date: date,
        end_date: date | None = None,
        portion: str = "full_day",
        reason: str | None = None,
    ):
        from modules.hr.service.wfh_service import WfhRequestService

        emp = self.resolve_employee(ctx)
        svc = WfhRequestService(self._db)
        row = svc.create(
            ctx,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            wfh_date=wfh_date,
            end_date=end_date,
            portion=portion,
            reason=reason,
            status="draft",
        )
        submitted = svc.submit(ctx, row.id)
        self._push_hrms_request(
            ctx,
            resource_type="wfh_requests",
            local_id=submitted.id,
            employee_id=emp.id,
            document_number=getattr(submitted, "document_number", None),
            status=getattr(submitted, "status", "submitted"),
            body={
                "wfh_date": wfh_date.isoformat(),
                "end_date": end_date.isoformat() if end_date else None,
                "portion": portion,
                "reason": reason,
            },
        )
        return submitted

    def manager_approve_team_wfh(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.wfh_service import WfhRequestService

        emp = self.resolve_employee(ctx)
        row = WfhRequestService(self._db).get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return WfhRequestService(self._db).manager_approve(
            ctx, row_id, approver_employee_id=emp.id
        )

    def reject_team_wfh(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.wfh_service import WfhRequestService

        emp = self.resolve_employee(ctx)
        row = WfhRequestService(self._db).get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return WfhRequestService(self._db).reject(ctx, row_id, approver_employee_id=emp.id)

    def list_compoff(self, ctx: TenantContext):
        from modules.hr.service.compoff_bio_service import CompoffRequestService

        emp = self.resolve_employee(ctx)
        rows = CompoffRequestService(self._db).list(ctx, emp.company_id)
        return [r for r in rows if r.employee_id == emp.id]

    def create_compoff(
        self,
        ctx: TenantContext,
        *,
        earned_date: date,
        extra_hours: float,
        requested_days: float | None = None,
        reason: str | None = None,
    ):
        from decimal import Decimal

        from modules.hr.service.compoff_bio_service import CompoffRequestService

        emp = self.resolve_employee(ctx)
        svc = CompoffRequestService(self._db)
        row = svc.create(
            ctx,
            company_id=emp.company_id,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            earned_date=earned_date,
            extra_hours=Decimal(str(extra_hours)),
            requested_days=Decimal(str(requested_days)) if requested_days is not None else None,
            reason=reason,
            status="draft",
        )
        return svc.submit(ctx, row.id)

    def register_device_token(self, ctx: TenantContext, *, token: str, platform: str = "web"):
        from modules.foundation.service.notification_service import NotificationService

        if ctx.user_id is None:
            raise AppException("Authenticated user required")
        return NotificationService(self._db).register_device_token(
            tenant_id=ctx.tenant_id,
            user_id=ctx.user_id,
            token=token,
            platform=platform,
            created_by=ctx.user_id,
        )

    def list_corrections(self, ctx: TenantContext):
        emp = self.resolve_employee(ctx)
        rows = self._corrections.list(ctx, emp.company_id)
        return [r for r in rows if r.employee_id == emp.id]

    def create_correction(
        self,
        ctx: TenantContext,
        *,
        attendance_date: date,
        field_name: str,
        new_value: str,
        reason: str | None = None,
        attendance_id: UUID | None = None,
        old_value: str | None = None,
        submit: bool = True,
    ):
        emp = self.resolve_employee(ctx)
        rule = self._att_rules.get_active(ctx, emp.company_id)
        window_h = int(rule.miss_punch_window_hours) if rule else 48
        today = _business_now().date()
        age_hours = (today - attendance_date).days * 24
        if age_hours > window_h and attendance_date < today:
            # Allow same-day; otherwise enforce window in days (hours/24).
            max_days = max(1, window_h // 24)
            if (today - attendance_date).days > max_days:
                raise AppException(
                    f"Miss-punch / correction window is {max_days} day(s); date is too old"
                )

        # V2: max 3 regularization / miss-punch requests per calendar year
        year_count = 0
        for corr in self._corrections.list(ctx, emp.company_id):
            if corr.employee_id != emp.id:
                continue
            if getattr(corr, "attendance_date", None) is None:
                continue
            if corr.attendance_date.year != attendance_date.year:
                continue
            if corr.status in {"draft", "submitted", "approved"}:
                year_count += 1
        if year_count >= 3:
            raise AppException(
                "Maximum 3 miss-punch / regularization requests allowed per calendar year"
            )

        row = self._corrections.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            attendance_date=attendance_date,
            field_name=field_name,
            new_value=new_value,
            attendance_id=attendance_id,
            old_value=old_value,
            reason=reason or "Miss punch / attendance correction",
            status="draft",
        )
        if submit:
            row = self._corrections.submit(ctx, row.id)
            self._push_hrms_request(
                ctx,
                resource_type="attendance_corrections",
                local_id=row.id,
                employee_id=emp.id,
                document_number=getattr(row, "document_number", None),
                status=getattr(row, "status", "submitted"),
                body={
                    "attendance_date": attendance_date.isoformat(),
                    "field_name": field_name,
                    "new_value": new_value,
                    "old_value": old_value,
                    "reason": reason or "Miss punch / attendance correction",
                    "attendance_id": str(attendance_id) if attendance_id else None,
                },
            )
        return row

    def get_bank(self, ctx: TenantContext) -> EssBankResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        return EssBankResponse(
            bank_account_number=getattr(profile, "bank_account_number", None),
            bank_ifsc=getattr(profile, "bank_ifsc", None),
            bank_name=getattr(profile, "bank_name", None),
            bank_account_holder=getattr(profile, "bank_account_holder", None),
        )

    def update_bank(self, ctx: TenantContext, body: EssBankUpdate) -> EssBankResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        fields = body.model_dump(exclude_unset=True)
        if not fields:
            return self.get_bank(ctx)
        self._profiles.update(ctx, profile.id, **fields)
        return self.get_bank(ctx)

    def get_kyc(self, ctx: TenantContext) -> EssKycResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        return EssKycResponse(
            aadhaar_number=_mask_id(getattr(profile, "aadhaar_number", None)),
            pan_number=_mask_id(getattr(profile, "pan_number", None)),
            uan_number=getattr(profile, "uan_number", None),
        )

    def list_documents(self, ctx: TenantContext) -> list[EssDocumentResponse]:
        emp = self.resolve_employee(ctx)
        rows = self._documents.list(ctx, emp.company_id)
        return [
            EssDocumentResponse.model_validate(row)
            for row in rows
            if row.employee_id == emp.id and getattr(row, "status", "active") != "archived"
        ]

    _ESS_DOC_TYPES = frozenset(
        {"id_proof", "address_proof", "contract", "certificate", "other"}
    )

    def get_document(self, ctx: TenantContext, document_id: UUID) -> EssDocumentResponse:
        emp = self.resolve_employee(ctx)
        row = self._documents.get(ctx, document_id)
        if row.employee_id != emp.id:
            raise ForbiddenException("Document does not belong to this employee")
        if getattr(row, "status", "active") == "archived":
            raise NotFoundException("Document not found")
        return EssDocumentResponse.model_validate(row)

    def upload_document(
        self, ctx: TenantContext, body: EssDocumentUploadBody
    ) -> EssDocumentResponse:
        emp = self.resolve_employee(ctx)
        doc_type = body.document_type.strip().lower()
        if doc_type not in self._ESS_DOC_TYPES:
            raise AppException(
                "document_type must be one of: id_proof, address_proof, contract, certificate, other"
            )
        payload = body.content_base64.strip()
        if payload.startswith("data:") and "," in payload:
            payload = payload.split(",", 1)[1]
        try:
            raw = base64.b64decode(payload, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise AppException("Invalid file content (base64)") from exc
        if not raw:
            raise AppException("Empty file")

        try:
            document_name = assert_safe_plain_text(
                body.document_name, field="document_name"
            )
            safe_name, _media = validate_upload(
                file_name=body.file_name,
                content_type=body.content_type,
                raw=raw,
                max_bytes=2 * 1024 * 1024,
                allowed_extensions=frozenset({".pdf", ".png", ".jpg", ".jpeg"}),
            )
        except (UnsafeUploadError, ValueError) as exc:
            raise AppException(str(exc)) from exc

        storage_uri = save_employee_document_bytes(
            company_id=emp.company_id,
            employee_id=emp.id,
            file_name=safe_name,
            raw=raw,
        )
        row = self._documents.create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            document_type=doc_type,
            document_name=document_name,
            storage_uri=storage_uri,
            issued_on=body.issued_on,
            expires_on=body.expires_on,
            verification_status="pending",
            status="active",
        )
        return EssDocumentResponse.model_validate(row)

    def resolve_document_download(
        self, ctx: TenantContext, document_id: UUID
    ) -> DocumentDownload:
        """Return a filesystem path or S3 bytes payload for download."""
        doc = self.get_document(ctx, document_id)
        return load_document_download(doc.storage_uri, doc.document_name)

    def list_holidays(self, ctx: TenantContext) -> list[EssHolidayCalendarResponse]:
        emp = self.resolve_employee(ctx)
        rows = self._holidays.list(ctx, emp.company_id)
        published = HolidayCalendarStatus.PUBLISHED.value
        return [
            EssHolidayCalendarResponse.model_validate(row)
            for row in rows
            if row.status == published
            and (row.branch_id is None or row.branch_id == emp.branch_id)
        ]

    def list_notifications(self, ctx: TenantContext) -> list[EssNotificationResponse]:
        emp = self.resolve_employee(ctx)
        if not emp.user_id:
            return []
        rows = list(
            self._db.scalars(
                select(NtfEvent)
                .where(
                    NtfEvent.tenant_id == ctx.tenant_id,
                    NtfEvent.recipient_user_id == emp.user_id,
                )
                .order_by(NtfEvent.created_at.desc())
                .limit(50)
            ).all()
        )
        out: list[EssNotificationResponse] = []
        for row in rows:
            out.append(self._notification_from_event(row))
        return out

    def list_payslips(self, ctx: TenantContext) -> list[EssPayslipSummary]:
        emp = self.resolve_employee(ctx)
        rows = self._payslips.list(ctx, emp.company_id)
        out: list[EssPayslipSummary] = []
        for row in rows:
            if row.employee_id != emp.id:
                continue
            if row.status != "issued":
                continue
            meta = _payslip_ess_fields(row.payslip_json)
            out.append(
                EssPayslipSummary(
                    id=row.id,
                    document_number=row.document_number,
                    employee_code=row.employee_code,
                    employee_name=row.employee_name,
                    payroll_period_id=row.payroll_period_id,
                    period_name=meta.get("period_name"),
                    period_start=meta.get("period_start"),
                    period_end=meta.get("period_end"),
                    gross_salary=row.gross_salary,
                    total_deductions=row.total_deductions,
                    net_salary=row.net_salary,
                    issued_at=row.issued_at,
                    delivery_status=row.delivery_status,
                    payment_status=row.payment_status,
                    status=row.status,
                )
            )
        return out

    def get_payslip(self, ctx: TenantContext, payslip_id: UUID) -> EssPayslipDetail:
        emp = self.resolve_employee(ctx)
        row = self._payslips.get(ctx, payslip_id)
        if row.employee_id != emp.id:
            raise ForbiddenException("Payslip does not belong to this employee")
        if row.status != "issued":
            raise ForbiddenException("Payslip is not available until issued")
        meta = _payslip_ess_fields(row.payslip_json)
        return EssPayslipDetail(
            id=row.id,
            document_number=row.document_number,
            employee_code=row.employee_code,
            employee_name=row.employee_name,
            payroll_period_id=row.payroll_period_id,
            period_name=meta.get("period_name"),
            period_start=meta.get("period_start"),
            period_end=meta.get("period_end"),
            gross_salary=row.gross_salary,
            total_deductions=row.total_deductions,
            net_salary=row.net_salary,
            issued_at=row.issued_at,
            delivery_status=row.delivery_status,
            payment_status=row.payment_status,
            status=row.status,
            payslip_json=row.payslip_json,
            export_text=meta.get("export_text"),
            attendance_summary=meta.get("attendance_summary"),
            earnings=meta.get("earnings"),
            deductions=meta.get("deductions"),
            company_id=row.company_id,
            branch_id=row.branch_id,
        )

    def get_payslip_export_text(self, ctx: TenantContext, payslip_id: UUID) -> str:
        detail = self.get_payslip(ctx, payslip_id)
        if detail.export_text:
            return detail.export_text
        return self._payslips.export_text(ctx, payslip_id)

    def get_emergency(self, ctx: TenantContext) -> EssEmergencyContactResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        return EssEmergencyContactResponse(
            name=getattr(profile, "emergency_contact_name", None),
            mobile=getattr(profile, "emergency_contact_mobile", None),
            blood_group=getattr(profile, "blood_group", None),
            relationship=None,
        )

    def update_emergency(self, ctx: TenantContext, body: EssEmergencyUpdate) -> EssEmergencyContactResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        fields = body.model_dump(exclude_unset=True)
        if fields:
            self._profiles.update(ctx, profile.id, **fields)
        return self.get_emergency(ctx)

    def _parse_education(self, raw) -> list[EssEducationItem]:
        items = raw if isinstance(raw, list) else (raw.get("items") if isinstance(raw, dict) else []) or []
        out: list[EssEducationItem] = []
        for i, item in enumerate(items):
            if not isinstance(item, dict):
                continue
            degree = str(item.get("degree") or item.get("qualification") or "").strip()
            if not degree:
                continue
            out.append(
                EssEducationItem(
                    id=str(item.get("id") or f"edu-{i}"),
                    degree=degree,
                    institution=item.get("institution") or item.get("school"),
                    field_of_study=item.get("field_of_study") or item.get("field"),
                    start_year=item.get("start_year"),
                    end_year=item.get("end_year") or item.get("year"),
                    grade=item.get("grade"),
                )
            )
        return out

    def _parse_skills(self, raw) -> list[EssSkillItem]:
        items = raw if isinstance(raw, list) else (raw.get("items") if isinstance(raw, dict) else []) or []
        out: list[EssSkillItem] = []
        for i, item in enumerate(items):
            if isinstance(item, str):
                name = item.strip()
                if name:
                    out.append(EssSkillItem(id=f"sk-{i}", name=name))
                continue
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or item.get("skill") or "").strip()
            if not name:
                continue
            years = item.get("years")
            out.append(
                EssSkillItem(
                    id=str(item.get("id") or f"sk-{i}"),
                    name=name,
                    level=item.get("level"),
                    years=float(years) if years is not None else None,
                )
            )
        return out

    def get_education_skills(self, ctx: TenantContext) -> EssEducationSkillsResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        return EssEducationSkillsResponse(
            education=self._parse_education(getattr(profile, "education_json", None)),
            skills=self._parse_skills(getattr(profile, "skills_json", None)),
        )

    def update_education_skills(
        self, ctx: TenantContext, body: EssEducationSkillsUpdate
    ) -> EssEducationSkillsResponse:
        emp = self.resolve_employee(ctx)
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        fields: dict = {}
        if body.education is not None:
            fields["education_json"] = [e.model_dump() for e in body.education]
        if body.skills is not None:
            fields["skills_json"] = [s.model_dump() for s in body.skills]
        if fields:
            self._profiles.update(ctx, profile.id, **fields)
        return self.get_education_skills(ctx)

    def list_team_leave(self, ctx: TenantContext) -> list[EssTeamLeaveItem]:
        emp = self.resolve_employee(ctx)
        reports = list(
            EssHrAdapter(self._db).list_direct_reports(manager_employee_id=emp.id)
        )
        if not reports:
            return []
        report_ids = {r.id for r in reports}
        by_id = {r.id: r for r in reports}
        leaves = self._leave_requests.list(ctx, emp.company_id)
        out: list[EssTeamLeaveItem] = []
        for row in leaves:
            if row.employee_id not in report_ids:
                continue
            if row.status in {"cancelled", "rejected", "draft"}:
                continue
            member = by_id[row.employee_id]
            out.append(
                EssTeamLeaveItem(
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=f"{member.first_name} {member.last_name}".strip(),
                    document_number=row.document_number,
                    start_date=row.start_date,
                    end_date=row.end_date,
                    days_count=row.days_count,
                    status=row.status,
                )
            )
        return out

    def manager_approve_team_leave(self, ctx: TenantContext, row_id: UUID):
        emp = self.resolve_employee(ctx)
        row = self._leave_requests.get(ctx, row_id)
        reports = {
            r.id
            for r in EssHrAdapter(self._db).list_direct_reports(manager_employee_id=emp.id)
        }
        if row.employee_id not in reports:
            raise ForbiddenException("Not a direct report leave request")
        return self._leave_requests.manager_approve(ctx, row_id, approver_employee_id=emp.id)

    def reject_team_leave(self, ctx: TenantContext, row_id: UUID):
        emp = self.resolve_employee(ctx)
        row = self._leave_requests.get(ctx, row_id)
        reports = {
            r.id
            for r in EssHrAdapter(self._db).list_direct_reports(manager_employee_id=emp.id)
        }
        if row.employee_id not in reports:
            raise ForbiddenException("Not a direct report leave request")
        return self._leave_requests.reject(ctx, row_id, approver_employee_id=emp.id)

    def _direct_reports(
        self, ctx: TenantContext, manager_employee_id: UUID
    ) -> tuple[set[UUID], dict]:
        reports = list(
            EssHrAdapter(self._db).list_direct_reports(manager_employee_id=manager_employee_id)
        )
        ids = {r.id for r in reports}
        by_id = {r.id: r for r in reports}
        return ids, by_id

    def _ensure_direct_report(self, ctx: TenantContext, employee_id: UUID) -> None:
        emp = self.resolve_employee(ctx)
        report_ids, _ = self._direct_reports(ctx, emp.id)
        if employee_id not in report_ids:
            raise ForbiddenException("Not a direct report")

    def list_pending_approvals(self, ctx: TenantContext) -> list:
        from modules.ess.schemas import EssApprovalItem
        from modules.hr.service.compoff_bio_service import CompoffRequestService
        from modules.hr.service.on_duty_ot_service import OnDutyRequestService

        emp = self.resolve_employee(ctx)
        report_ids, by_id = self._direct_reports(ctx, emp.id)
        if not report_ids:
            return []

        items: list[EssApprovalItem] = []

        def _name(member) -> str:
            return f"{member.first_name} {member.last_name}".strip()

        for row in self._leave_requests.list(ctx, emp.company_id):
            if row.employee_id not in report_ids or row.status != "submitted":
                continue
            member = by_id[row.employee_id]
            created = getattr(row, "created_at", None) or datetime.now(timezone.utc)
            items.append(
                EssApprovalItem(
                    category="leave",
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=_name(member),
                    title=f"Leave {row.document_number}",
                    detail=f"{row.start_date} → {row.end_date} · {row.days_count} day(s)",
                    status=row.status,
                    occurred_at=created,
                )
            )

        compoff_svc = CompoffRequestService(self._db)
        for row in compoff_svc.list(ctx, emp.company_id):
            if row.employee_id not in report_ids or row.status != "submitted":
                continue
            member = by_id[row.employee_id]
            created = getattr(row, "created_at", None) or datetime.now(timezone.utc)
            items.append(
                EssApprovalItem(
                    category="compoff",
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=_name(member),
                    title="Comp Off request",
                    detail=(
                        f"{row.earned_date} · {row.extra_hours}h → {row.requested_days} day(s)"
                    ),
                    status=row.status,
                    occurred_at=created,
                )
            )

        on_duty_svc = OnDutyRequestService(self._db)
        for row in on_duty_svc.list(ctx, emp.company_id):
            if row.employee_id not in report_ids or row.status != "submitted":
                continue
            member = by_id[row.employee_id]
            created = getattr(row, "created_at", None) or datetime.now(timezone.utc)
            items.append(
                EssApprovalItem(
                    category="on_duty",
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=_name(member),
                    title="On duty request",
                    detail=f"{row.duty_date} · {row.portion}",
                    status=row.status,
                    occurred_at=created,
                )
            )

        from modules.hr.service.wfh_service import WfhRequestService

        wfh_svc = WfhRequestService(self._db)
        for row in wfh_svc.list(ctx, emp.company_id):
            if row.employee_id not in report_ids or row.status != "submitted":
                continue
            member = by_id[row.employee_id]
            created = getattr(row, "created_at", None) or datetime.now(timezone.utc)
            items.append(
                EssApprovalItem(
                    category="wfh",
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=_name(member),
                    title="Work from home",
                    detail=f"{row.wfh_date} · {row.portion}",
                    status=row.status,
                    occurred_at=created,
                )
            )

        for row in self._corrections.list(ctx, emp.company_id):
            if row.employee_id not in report_ids or row.status != "submitted":
                continue
            member = by_id[row.employee_id]
            created = getattr(row, "created_at", None) or datetime.now(timezone.utc)
            items.append(
                EssApprovalItem(
                    category="attendance_correction",
                    id=row.id,
                    employee_id=row.employee_id,
                    employee_code=member.employee_code,
                    display_name=_name(member),
                    title="Attendance correction",
                    detail=f"{row.attendance_date} · {row.field_name} → {row.new_value}",
                    status=row.status,
                    occurred_at=created,
                )
            )

        items.sort(key=lambda x: -x.occurred_at.timestamp())
        return items

    def count_pending_approvals(self, ctx: TenantContext) -> int:
        return len(self.list_pending_approvals(ctx))

    def manager_approve_team_compoff(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.compoff_bio_service import CompoffRequestService

        emp = self.resolve_employee(ctx)
        svc = CompoffRequestService(self._db)
        row = svc.get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return svc.manager_approve(ctx, row_id, approver_employee_id=emp.id)

    def reject_team_compoff(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.compoff_bio_service import CompoffRequestService

        emp = self.resolve_employee(ctx)
        svc = CompoffRequestService(self._db)
        row = svc.get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return svc.reject(ctx, row_id, approver_employee_id=emp.id)

    def approve_team_on_duty(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.on_duty_ot_service import OnDutyRequestService

        row = OnDutyRequestService(self._db).get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return OnDutyRequestService(self._db).approve(ctx, row_id)

    def reject_team_on_duty(self, ctx: TenantContext, row_id: UUID):
        from modules.hr.service.on_duty_ot_service import OnDutyRequestService

        row = OnDutyRequestService(self._db).get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return OnDutyRequestService(self._db).reject(ctx, row_id)

    def approve_team_correction(self, ctx: TenantContext, row_id: UUID):
        row = self._corrections.get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return self._corrections.approve(ctx, row_id)

    def reject_team_correction(self, ctx: TenantContext, row_id: UUID):
        row = self._corrections.get(ctx, row_id)
        self._ensure_direct_report(ctx, row.employee_id)
        return self._corrections.reject(ctx, row_id)

    def notification_unread_count(self, ctx: TenantContext) -> int:
        from sqlalchemy import func

        emp = self.resolve_employee(ctx)
        if not emp.user_id:
            return 0
        count = self._db.scalar(
            select(func.count())
            .select_from(NtfEvent)
            .where(
                NtfEvent.tenant_id == ctx.tenant_id,
                NtfEvent.recipient_user_id == emp.user_id,
                NtfEvent.read_at.is_(None),
                NtfEvent.status != "read",
            )
        )
        return int(count or 0)

    def notification_poll(self, ctx: TenantContext) -> EssNotificationPollResponse:
        count = self.notification_unread_count(ctx)
        emp = self.resolve_employee(ctx)
        latest: EssNotificationResponse | None = None
        if emp.user_id and count > 0:
            row = self._db.scalar(
                select(NtfEvent)
                .where(
                    NtfEvent.tenant_id == ctx.tenant_id,
                    NtfEvent.recipient_user_id == emp.user_id,
                    NtfEvent.read_at.is_(None),
                    NtfEvent.status != "read",
                )
                .order_by(NtfEvent.created_at.desc())
                .limit(1)
            )
            if row is not None:
                latest = self._notification_from_event(row)
        return EssNotificationPollResponse(unread_count=count, latest=latest)

    def mark_notification_read(self, ctx: TenantContext, notification_id: UUID) -> None:
        emp = self.resolve_employee(ctx)
        row = self._db.get(NtfEvent, notification_id)
        if row is None or row.recipient_user_id != emp.user_id:
            raise NotFoundException("Notification not found")
        if row.read_at is None:
            row.read_at = utcnow()
        row.status = "read"

    def mark_all_notifications_read(self, ctx: TenantContext) -> int:
        emp = self.resolve_employee(ctx)
        if not emp.user_id:
            return 0
        rows = list(
            self._db.scalars(
                select(NtfEvent).where(
                    NtfEvent.tenant_id == ctx.tenant_id,
                    NtfEvent.recipient_user_id == emp.user_id,
                    NtfEvent.read_at.is_(None),
                    NtfEvent.status != "read",
                )
            ).all()
        )
        now = utcnow()
        for row in rows:
            if row.read_at is None:
                row.read_at = now
            row.status = "read"
        return len(rows)

    def list_announcements(self, ctx: TenantContext) -> list[EssAnnouncementItem]:
        """Holiday-derived announcements until a dedicated announcements module exists."""
        calendars = self.list_holidays(ctx)
        today = date.today()
        out: list[EssAnnouncementItem] = []
        for cal in calendars:
            holidays = cal.holidays_json or []
            if isinstance(holidays, dict):
                holidays = holidays.get("days") or holidays.get("holidays") or []
            if not isinstance(holidays, list):
                continue
            for idx, item in enumerate(holidays):
                if isinstance(item, str):
                    out.append(
                        EssAnnouncementItem(
                            id=f"{cal.id}-{idx}",
                            title=item,
                            body=f"Holiday on company calendar {cal.calendar_name}",
                            tag="Events",
                            pinned=False,
                            published_on=None,
                        )
                    )
                    continue
                if not isinstance(item, dict):
                    continue
                raw_date = item.get("date") or item.get("holiday_date")
                try:
                    hdate = date.fromisoformat(str(raw_date)[:10]) if raw_date else None
                except ValueError:
                    hdate = None
                if hdate and hdate < today:
                    continue
                name = str(item.get("name") or item.get("title") or "Holiday")
                out.append(
                    EssAnnouncementItem(
                        id=f"{cal.id}-{idx}",
                        title=name,
                        body=str(item.get("description") or f"Upcoming holiday ({cal.calendar_name})"),
                        tag="Events",
                        pinned=hdate == today if hdate else False,
                        published_on=hdate,
                    )
                )
        return out[:30]

    def list_assets(self, ctx: TenantContext) -> list[EssAssetItem]:
        emp = self.resolve_employee(ctx)
        pairs = EssAssetAdapter(self._db).list_assigned_assets(employee_id=emp.id)
        out: list[EssAssetItem] = []
        for asset, asn in pairs:
            out.append(
                EssAssetItem(
                    id=asset.id,
                    asset_code=asset.asset_code,
                    asset_name=asset.asset_name,
                    asset_type=asset.asset_type,
                    serial_number=asset.serial_number,
                    status=asset.status,
                    assignment_status=asn.status,
                )
            )
        if out:
            return out
        # Fallback: assets where employee is custodian
        custodians = list(
            self._db.scalars(
                select(AstAsset).where(
                    AstAsset.custodian_employee_id == emp.id,
                    AstAsset.is_deleted.is_(False),
                )
            ).all()
        )
        return [
            EssAssetItem(
                id=a.id,
                asset_code=a.asset_code,
                asset_name=a.asset_name,
                asset_type=a.asset_type,
                serial_number=a.serial_number,
                status=a.status,
                assignment_status="custodian",
            )
            for a in custodians
        ]

    def list_training(self, ctx: TenantContext) -> list[EssTrainingItem]:
        from modules.hr.service.training_service import TrainingAttendanceService, TrainingService

        emp = self.resolve_employee(ctx)
        attendance = TrainingAttendanceService(self._db).list(ctx, emp.company_id)
        trainings = {t.id: t for t in TrainingService(self._db).list(ctx, emp.company_id)}
        out: list[EssTrainingItem] = []
        for row in attendance:
            if row.employee_id != emp.id:
                continue
            trn = trainings.get(row.training_id)
            out.append(
                EssTrainingItem(
                    id=row.id,
                    training_id=row.training_id,
                    training_code=getattr(trn, "training_code", "") or "",
                    training_name=getattr(trn, "training_name", "") or "Training",
                    training_type=getattr(trn, "training_type", None),
                    start_date=getattr(trn, "start_date", None),
                    attendance_status=getattr(row, "attendance_status", None) or row.status,
                    status=getattr(trn, "status", None) or row.status,
                )
            )
        return out

    def list_performance(self, ctx: TenantContext) -> list[EssPerformanceItem]:
        from modules.hr.service.performance_service import PerformanceService

        emp = self.resolve_employee(ctx)
        rows = PerformanceService(self._db).list(ctx, emp.company_id)
        return [
            EssPerformanceItem(
                id=row.id,
                document_number=row.document_number,
                review_cycle=row.review_cycle,
                period_start=getattr(row, "period_start", None),
                period_end=getattr(row, "period_end", None),
                overall_rating=getattr(row, "overall_rating", None),
                status=row.status,
            )
            for row in rows
            if row.employee_id == emp.id
        ]

    def list_separation(self, ctx: TenantContext) -> list[EssSeparationItem]:
        from modules.hr.service.separation_service import SeparationService

        emp = self.resolve_employee(ctx)
        rows = SeparationService(self._db).list(ctx, emp.company_id)
        return [
            EssSeparationItem(
                id=row.id,
                document_number=row.document_number,
                separation_type=row.separation_type,
                requested_last_working_date=row.requested_last_working_date,
                status=row.status,
                fnf_status=getattr(row, "fnf_status", None),
                notice_status=getattr(row, "notice_status", None),
                expected_exit_date=getattr(row, "expected_exit_date", None),
                notice_period_days=getattr(row, "notice_period_days", None),
            )
            for row in rows
            if row.employee_id == emp.id
        ]

    def create_separation(self, ctx: TenantContext, body: EssSeparationCreate) -> EssSeparationItem:
        from modules.hr.service.separation_service import SeparationService

        emp = self.resolve_employee(ctx)
        row = SeparationService(self._db).create(
            ctx,
            branch_id=emp.branch_id,
            employee_id=emp.id,
            company_id=emp.company_id,
            separation_type=body.separation_type or "resignation",
            requested_last_working_date=body.requested_last_working_date,
            reason=body.reason,
            resignation_date=body.resignation_date or date.today(),
            notice_period_days=body.notice_period_days,
            initiated_by="employee",
            serve_notice=True,
        )
        return EssSeparationItem(
            id=row.id,
            document_number=row.document_number,
            separation_type=row.separation_type,
            requested_last_working_date=row.requested_last_working_date,
            status=row.status,
            fnf_status=getattr(row, "fnf_status", None),
            notice_status=getattr(row, "notice_status", None),
            expected_exit_date=getattr(row, "expected_exit_date", None),
            notice_period_days=getattr(row, "notice_period_days", None),
        )

    def _profile_orm(self, ctx: TenantContext, emp: EmployeeEntity):
        profile = self._profiles.get_orm_by_employee_id(ctx, emp.id)
        if profile is None:
            raise NotFoundException("Employee profile not found")
        return profile

    def face_status(self, ctx: TenantContext):
        from modules.ess.schemas import EssFaceStatusResponse

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        enabled = bool(getattr(profile, "face_auth_enabled", False))
        enrolled = self._is_face_enrolled(profile)
        # Login never re-prompts for face once enrolled — live match is
        # attendance-only. Keep the field for API compat / security UI.
        return EssFaceStatusResponse(
            enrolled=enrolled,
            enabled=enabled,
            verification_required=False,
        )

    def face_enroll(
        self,
        ctx: TenantContext,
        image_base64: str,
        *,
        enable: bool = True,
        challenge_id: str | None = None,
        nonce: str | None = None,
        session_token: str | None = None,
        image_base64_prev: str | None = None,
    ):
        """Enroll face embedding (stores profile selfie + embedding)."""
        from modules.ess.schemas import EssFaceStatusResponse

        self.upload_profile_photo(
            ctx,
            image_base64=image_base64,
            file_name="face-enroll.jpg",
            challenge_id=challenge_id,
            nonce=nonce,
            session_token=session_token,
            image_base64_prev=image_base64_prev,
        )
        if not enable:
            emp = self.resolve_employee(ctx)
            profile = self._profile_orm(ctx, emp)
            self._profiles.update(ctx, profile.id, face_auth_enabled=False)
        status = self.face_status(ctx)
        return EssFaceStatusResponse(
            enrolled=status.enrolled,
            enabled=enable and status.enrolled,
            verification_required=False,
        )

    def face_verify(
        self,
        ctx: TenantContext,
        image_base64: str,
        *,
        challenge_id: str | None = None,
        nonce: str | None = None,
        session_token: str | None = None,
        image_base64_prev: str | None = None,
    ):
        from modules.ess.face_match import (
            FaceMatchUnavailableError,
            compare_faces,
        )
        from modules.ess.profile_photo_storage import load_profile_photo_download
        from modules.ess.schemas import EssFaceVerifyResponse

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        if not getattr(profile, "face_auth_enabled", False) or not self._is_face_enrolled(
            profile
        ):
            return EssFaceVerifyResponse(
                verified=True, message="Face verification not required"
            )

        face_cfg = self._face_runtime(ctx)
        enrolled_fp = getattr(profile, "face_auth_fingerprint", None)
        probe_raw, _fp = self._require_live_capture(
            ctx,
            emp,
            purpose="verify",
            image_base64=image_base64,
            image_base64_prev=image_base64_prev,
            challenge_id=challenge_id,
            nonce=nonce,
            session_token=session_token,
            reject_enrolled_fingerprint=False,
            enrolled_fingerprint=enrolled_fp if isinstance(enrolled_fp, str) else None,
            face_cfg=face_cfg,
        )

        uri = getattr(profile, "profile_photo_storage_uri", None)
        download = load_profile_photo_download(
            uri,
            content_type=getattr(profile, "profile_photo_content_type", None),
        )
        if download.content is not None:
            enrolled_raw = download.content
        elif download.path:
            from pathlib import Path as _Path

            enrolled_raw = _Path(download.path).read_bytes()
        else:
            raise AppException("Enrolled profile photo missing")

        emb = getattr(profile, "face_embedding", None)
        try:
            result = compare_faces(
                enrolled_raw,
                probe_raw,
                enrolled_embedding=emb,
                threshold=face_cfg.match_threshold,
            )
        except FaceMatchUnavailableError as exc:
            raise AppException(str(exc)) from exc

        if result.matched:
            return EssFaceVerifyResponse(
                verified=True,
                message=f"Face verified ({result.similarity:.0%} match)",
            )
        thr = face_cfg.match_threshold
        raise ForbiddenException(
            "Face does not match. "
            f"Score {result.similarity:.0%} is below the "
            f"{thr:.0%} threshold. Try again with better lighting."
        )

    def face_set_enabled(self, ctx: TenantContext, enabled: bool):
        from modules.ess.schemas import EssFaceStatusResponse

        emp = self.resolve_employee(ctx)
        profile = self._profile_orm(ctx, emp)
        if enabled and not self._is_face_enrolled(profile):
            raise AppException("Upload a profile selfie before enabling verification")
        self._profiles.update(ctx, profile.id, face_auth_enabled=enabled)
        enrolled = self._is_face_enrolled(profile)
        return EssFaceStatusResponse(
            enrolled=enrolled,
            enabled=enabled,
            verification_required=False,
        )

    def _workplace(self):
        from modules.ess.workplace_service import EssWorkplaceService

        return EssWorkplaceService(self._db, self)

    def list_meeting_rooms(self, ctx: TenantContext):
        return self._workplace().list_meeting_rooms(ctx)

    def meeting_room_availability(self, ctx: TenantContext, *, on_date: date):
        return self._workplace().meeting_room_availability(ctx, on_date=on_date)

    def list_meeting_bookings(self, ctx: TenantContext, *, on_date: date | None = None):
        return self._workplace().list_meeting_bookings(ctx, on_date=on_date)

    def create_meeting_booking(self, ctx: TenantContext, body):
        return self._workplace().create_meeting_booking(ctx, body)

    def get_asset(self, ctx: TenantContext, asset_id: UUID):
        return self._workplace().get_asset(ctx, asset_id)

    def lookup_asset(self, ctx: TenantContext, *, code: str):
        return self._workplace().lookup_asset(ctx, code=code)

    def create_asset_ticket(self, ctx: TenantContext, asset_id: UUID, **fields):
        return self._workplace().create_asset_ticket(ctx, asset_id, **fields)

    def list_support_tickets(self, ctx: TenantContext):
        return self._workplace().list_support_tickets(ctx)

    def get_support_ticket(self, ctx: TenantContext, ticket_id: UUID):
        return self._workplace().get_support_ticket(ctx, ticket_id)

    def create_support_ticket(self, ctx: TenantContext, body):
        return self._workplace().create_support_ticket(ctx, body)

    def list_support_ticket_comments(self, ctx: TenantContext, ticket_id: UUID):
        return self._workplace().list_support_ticket_comments(ctx, ticket_id)

    def add_support_ticket_comment(self, ctx: TenantContext, ticket_id: UUID, body):
        return self._workplace().add_support_ticket_comment(ctx, ticket_id, body)

    def _compliance(self):
        from modules.ess.compliance_service import EssComplianceService

        return EssComplianceService(self._db, self)

    def list_policies(self, ctx: TenantContext):
        return self._compliance().list_policies(ctx)

    def get_policy_walkthrough(self, ctx: TenantContext, policy_id: UUID):
        return self._compliance().get_policy_walkthrough(ctx, policy_id)

    def acknowledge_policy(self, ctx: TenantContext, policy_id: UUID):
        return self._compliance().acknowledge_policy(ctx, policy_id)

    def change_password(self, ctx: TenantContext, body):
        return self._compliance().change_password(ctx, body)
