"""Authentication service (ERP user id + password)."""

import logging
import re
import secrets
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from core.config import settings
from core.exceptions import TooManyRequestsException, UnauthorizedException
from core.redis import SessionStore
from modules.foundation.domain.exceptions import (
    InvalidCredentialsException,
    PasswordResetTokenInvalidException,
)
from modules.foundation.domain.erp_modules import ADMIN_USER_TYPES, resolve_session_user_type
from modules.foundation.models.security import SecRole, SecUser, SecUserRole
from modules.foundation.repository.session_repository import SessionRepository
from modules.foundation.repository.user_repository import UserRepository
from modules.foundation.service.audit_service import AuditService
from modules.master_data.models.employee import MasterEmployee
from modules.master_data.published import EmployeeRead
from modules.organization.models.company import OrgCompany
from security.ess_default_password import normalize_employee_code
from security.ess_login_captcha import verify_challenge
from security.jwt import JWTService, hash_user_agent
from security.password import PasswordHasher, validate_password_policy
from shared.text_safety import escape_html_text

logger = logging.getLogger(__name__)

# Users deactivated by HRMS sync (exited employees) cannot sign in.
BLOCKED_LOGIN_STATUSES = frozenset({"inactive"})

# Zero-width / BOM / NBSP often sneak in when copying credentials from HTML email.
_INVISIBLE_RE = re.compile(r"[\u200b\u200c\u200d\ufeff\u00a0]")


def _sanitize_login_text(value: str) -> str:
    text = _INVISIBLE_RE.sub("", value or "")
    # Fullwidth @ / digits sometimes appear after Outlook linkify + copy.
    text = text.replace("\uff20", "@").replace("＠", "@")
    return text.strip()


class AuthService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._users = UserRepository(db)
        self._sessions = SessionRepository(db)
        self._audit = AuditService(db)
        self._jwt = JWTService()
        self._store = SessionStore()

    def resolve_login_user(self, identifier: str) -> SecUser | None:
        """Resolve a sign-in id: work email, or an HRMS employee code linked to one login."""
        value = _sanitize_login_text(identifier)
        if not value:
            return None
        if "@" in value:
            return self._users.get_active_by_email(value)

        code = normalize_employee_code(value)
        if not code:
            return None
        rows = self._db.scalars(
            select(EmployeeRead.user_id).where(
                EmployeeRead.is_deleted.is_(False),
                EmployeeRead.user_id.is_not(None),
                func.upper(func.regexp_replace(EmployeeRead.employee_code, "[^A-Za-z0-9]", "", "g"))
                == code,
            )
        ).all()
        user_ids = {row for row in rows if row is not None}
        if len(user_ids) != 1:
            return None
        user = self._db.get(SecUser, next(iter(user_ids)))
        if user is None or user.is_deleted:
            return None
        return user

    def login(
        self,
        *,
        email: str,
        password: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
        mfa_trust_token: str | None = None,
    ) -> dict:
        import time

        from modules.platform.observability import log_path_metric

        started = time.perf_counter()
        success = False
        try:
            result = self._login_inner(
                identifier=email,
                password=password,
                ip_address=ip_address,
                user_agent=user_agent,
                mfa_trust_token=mfa_trust_token,
            )
            success = True
            return result
        finally:
            log_path_metric(
                "auth.login",
                latency_ms=(time.perf_counter() - started) * 1000,
                success=success,
            )

    def _login_inner(
        self,
        *,
        identifier: str,
        password: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
        mfa_trust_token: str | None = None,
    ) -> dict:
        # Block well-known demo credentials unless explicitly allowed (VAPT 7.1.1).
        demo_password = "Secure1!"
        demo_emails = {
            "admin@example.com",
            "tenant.admin@example.com",
        }
        allow_demo = settings.allow_demo_login
        identifier = _sanitize_login_text(identifier)
        password = _sanitize_login_text(password)

        # Per-IP brute-force throttle (account lockout still applies after resolve).
        if ip_address and settings.login_rate_limit > 0:
            attempts = self._store.increment_login_attempts(ip_address)
            if attempts > settings.login_rate_limit:
                self._audit.log_security_event(
                    tenant_id=None,
                    event_type="auth.login_rate_limited",
                    user_id=None,
                    ip_address=ip_address,
                )
                raise TooManyRequestsException(
                    "Too many sign-in attempts. Try again later."
                )

        if (
            not allow_demo
            and identifier.lower() in demo_emails
            and password == demo_password
        ):
            self._audit.log_security_event(
                tenant_id=None,
                event_type="auth.demo_login_blocked",
                user_id=None,
                ip_address=ip_address,
            )
            raise InvalidCredentialsException()

        user = self.resolve_login_user(identifier)
        password_ok = bool(user) and PasswordHasher.verify_password(password, user.password_hash)
        # Migration window: legacy fixed temps may still be stored while must_change is set.
        if user is not None and not password_ok and user.must_change_password:
            for stored in ("CacheDigi#123", "Cache@123"):
                if PasswordHasher.verify_password(stored, user.password_hash) and password in {
                    stored,
                    "Cache@123",
                    "cache@123",
                    "CACHE@123",
                    "CacheDigi#123",
                }:
                    password_ok = True
                    break
        if user is None or not password_ok:
            if user is not None:
                self._users.record_failed_login(user)
                if user.failed_login_count >= settings.account_lockout_threshold:
                    locked_until = datetime.now(timezone.utc) + timedelta(
                        minutes=settings.account_lockout_minutes
                    )
                    self._users.lock_account(user, locked_until)
            raise InvalidCredentialsException()

        if (
            not allow_demo
            and password == demo_password
            and user.email.lower() in demo_emails
        ):
            raise InvalidCredentialsException()

        # Generic failures only — do not reveal inactive/locked account state.
        if user.status in BLOCKED_LOGIN_STATUSES:
            raise InvalidCredentialsException()

        if user.locked_until and user.locked_until > datetime.now(timezone.utc):
            raise InvalidCredentialsException()
        if user.status == "locked":
            user.status = "active"

        if self._email_mfa_required(user):
            if self._mfa_trust_valid(user, mfa_trust_token, user_agent=user_agent):
                self._audit.log_security_event(
                    tenant_id=user.tenant_id,
                    event_type="auth.mfa_trust_accepted",
                    user_id=user.id,
                    ip_address=ip_address,
                )
                result = self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)
                # Slide trust window on successful password + trusted-device login.
                result["mfa_trust_token"] = self._issue_mfa_trust_token(
                    user, user_agent=user_agent
                )
                return result
            return self._start_email_mfa(
                user, ip_address=ip_address, user_agent=user_agent
            )

        return self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)

    def login_ess(
        self,
        *,
        company_code: str,
        employee_code: str,
        password: str,
        captcha_id: str | None = None,
        captcha_answer: str | None = None,
        ip_address: str | None = None,
        user_agent: str | None = None,
        mfa_trust_token: str | None = None,
    ) -> dict:
        if not verify_challenge(captcha_id, captcha_answer):
            raise InvalidCredentialsException("CAPTCHA verification failed")

        code = company_code.strip().upper()
        emp_code = normalize_employee_code(employee_code)
        company = self._db.scalar(
            select(OrgCompany).where(
                OrgCompany.company_code == code,
                OrgCompany.is_deleted.is_(False),
            )
        )
        if company is None:
            raise InvalidCredentialsException()

        candidates = list(
            self._db.scalars(
                select(MasterEmployee).where(
                    MasterEmployee.company_id == company.id,
                    MasterEmployee.is_deleted.is_(False),
                )
            ).all()
        )
        employee = None
        for row in candidates:
            if normalize_employee_code(row.employee_code) == emp_code:
                employee = row
                break
        if employee is None:
            raise InvalidCredentialsException()

        from modules.hr.models import HrEmployeeProfile
        from security.ess_default_password import verify_ess_dob_password

        profile = self._db.scalar(
            select(HrEmployeeProfile).where(
                HrEmployeeProfile.employee_id == employee.id,
                HrEmployeeProfile.is_deleted.is_(False),
            )
        )

        user = self._db.get(SecUser, employee.user_id) if employee.user_id else None

        password_valid = False
        if user and user.password_hash:
            password_valid = PasswordHasher.verify_password(password, user.password_hash)

        if (
            not password_valid
            and settings.ess_dob_password_enabled
            and profile
            and profile.date_of_birth
        ):
            if verify_ess_dob_password(password, employee.employee_code, profile.date_of_birth):
                password_valid = True
                if user is None:
                    user = SecUser(
                        tenant_id=employee.tenant_id,
                        email=employee.email or f"{emp_code.lower()}@{code.lower()}.local",
                        display_name=f"{employee.first_name} {employee.last_name or ''}".strip(),
                        user_type="employee",
                        status="active",
                        password_hash=PasswordHasher.hash_password(password, validate=False),
                    )
                    self._db.add(user)
                    self._db.flush()
                    employee.user_id = user.id
                    self._db.flush()
                else:
                    user.password_hash = PasswordHasher.hash_password(password, validate=False)
                    self._db.flush()

        if user is None or user.is_deleted or not password_valid:
            if user:
                self._users.record_failed_login(user)
                if user.failed_login_count >= settings.account_lockout_threshold:
                    locked_until = datetime.now(timezone.utc) + timedelta(
                        minutes=settings.account_lockout_minutes
                    )
                    self._users.lock_account(user, locked_until)
            raise InvalidCredentialsException()

        if user.locked_until and user.locked_until > datetime.now(timezone.utc):
            raise InvalidCredentialsException()

        if self._email_mfa_required(user):
            if self._mfa_trust_valid(user, mfa_trust_token, user_agent=user_agent):
                self._audit.log_security_event(
                    tenant_id=user.tenant_id,
                    event_type="auth.mfa_trust_accepted",
                    user_id=user.id,
                    ip_address=ip_address,
                )
                result = self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)
                result["mfa_trust_token"] = self._issue_mfa_trust_token(
                    user, user_agent=user_agent
                )
                return result
            return self._start_email_mfa(
                user, ip_address=ip_address, user_agent=user_agent
            )

        return self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)

    def _email_mfa_required(self, user: SecUser) -> bool:
        if not settings.mfa_email_otp_enabled:
            return False
        email = (user.email or "").strip()
        return bool(email and "@" in email and not email.lower().endswith(".local"))

    def _mfa_trust_valid(
        self,
        user: SecUser,
        token: str | None,
        *,
        user_agent: str | None = None,
    ) -> bool:
        if not token or not str(token).strip():
            return False
        try:
            payload = self._jwt.decode_token(token, expected_type="mfa_trust")
        except UnauthorizedException:
            return False
        if str(payload.get("sub")) != str(user.id):
            return False
        if str(payload.get("tenant_id")) != str(user.tenant_id):
            return False
        if settings.mfa_trust_bind_user_agent:
            expected_ua = str(payload.get("ua") or "")
            if expected_ua and expected_ua != hash_user_agent(user_agent):
                return False
        return True

    def _issue_mfa_trust_token(
        self,
        user: SecUser,
        *,
        user_agent: str | None = None,
    ) -> str:
        return self._jwt.create_mfa_trust_token(
            user_id=user.id,
            tenant_id=user.tenant_id,
            user_agent=user_agent,
            days=max(1, int(settings.mfa_trust_days or 3)),
        )

    @staticmethod
    def _mask_email(email: str) -> str:
        value = (email or "").strip()
        if "@" not in value:
            return "***"
        local, _, domain = value.partition("@")
        if len(local) <= 1:
            masked_local = "*"
        elif len(local) == 2:
            masked_local = local[0] + "*"
        else:
            masked_local = local[0] + "***" + local[-1]
        return f"{masked_local}@{domain}"

    def _start_email_mfa(
        self,
        user: SecUser,
        *,
        ip_address: str | None = None,
        user_agent: str | None = None,
        reuse_challenge: str | None = None,
    ) -> dict:
        if reuse_challenge:
            challenge_token = reuse_challenge
            payload = self._jwt.decode_token(challenge_token, expected_type="mfa_challenge")
            jti = str(payload.get("jti") or "")
            if not jti or str(payload.get("sub")) != str(user.id):
                raise InvalidCredentialsException()
        else:
            challenge_token = self._jwt.create_mfa_challenge_token(
                user_id=user.id,
                tenant_id=user.tenant_id,
            )
            payload = self._jwt.decode_token(challenge_token, expected_type="mfa_challenge")
            jti = str(payload.get("jti") or "")
            if not jti:
                raise InvalidCredentialsException()

        otp = f"{secrets.randbelow(1_000_000):06d}"
        minutes = max(1, int(settings.mfa_email_otp_minutes or 5))
        self._store.set_mfa_email_otp(
            jti=jti,
            user_id=user.id,
            otp_hash=SessionStore.hash_mfa_otp(otp),
            ttl_seconds=minutes * 60,
        )
        self._send_mfa_otp_email(user, otp, minutes)
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.mfa_email_otp_sent",
            user_id=user.id,
            ip_address=ip_address,
        )
        return {
            "mfa_required": True,
            "mfa_challenge_token": challenge_token,
            "mfa_channel": "email",
            "mfa_destination_hint": self._mask_email(user.email),
        }

    def _send_mfa_otp_email(self, user: SecUser, otp: str, minutes: int) -> None:
        from modules.foundation.service.notification_service import NotificationService

        if not settings.smtp_configured:
            # Dev fallback only — never log OTP in production.
            if settings.environment.lower() in {"development", "local", "test"} or settings.debug:
                logger.warning(
                    "MFA email OTP for %s (SMTP not configured): %s",
                    user.email,
                    otp,
                )
                return
            raise UnauthorizedException(
                "Sign-in MFA email is unavailable. Contact your administrator."
            )

        name = escape_html_text(user.display_name or user.email)
        code = escape_html_text(otp)
        body = (
            f"<p>Hello {name},</p>"
            "<p>Your iConnect Plus sign-in code is:</p>"
            f'<p style="font-size:24px;letter-spacing:0.2em;font-weight:700;">{code}</p>'
            f"<p>This code expires in {minutes} minutes. If you did not try to sign in, "
            "ignore this email and secure your account.</p>"
        )
        try:
            NotificationService(self._db).send_email(
                tenant_id=user.tenant_id,
                to_address=user.email,
                subject="Your iConnect Plus sign-in code",
                body_html=body,
                event_type="auth.mfa_email_otp",
                created_by=user.id,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("MFA OTP email failed for %s: %s", user.email, exc)
            if settings.environment.lower() in {"development", "local", "test"} or settings.debug:
                logger.warning("MFA email OTP fallback (send failed) for %s: %s", user.email, otp)
                return
            raise UnauthorizedException(
                "Could not send the sign-in code. Try again in a moment."
            ) from exc

    def verify_mfa(
        self,
        *,
        email: str,
        otp: str,
        mfa_challenge_token: str,
        remember_device: bool = True,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> dict:
        challenge = self._jwt.decode_token(mfa_challenge_token, expected_type="mfa_challenge")
        user = self.resolve_login_user(email)
        if user is None:
            raise InvalidCredentialsException()
        if str(user.id) != str(challenge.get("sub")):
            raise InvalidCredentialsException()
        if str(user.tenant_id) != str(challenge.get("tenant_id")):
            raise InvalidCredentialsException()

        jti = str(challenge.get("jti") or "")
        if not jti:
            raise InvalidCredentialsException()

        code = (otp or "").strip()
        if not code.isdigit() or len(code) != 6:
            raise InvalidCredentialsException()

        ttl = max(60, int(settings.mfa_email_otp_minutes or 5) * 60)
        attempts = self._store.increment_mfa_otp_attempts(jti, ttl_seconds=ttl)
        max_attempts = max(1, int(settings.mfa_email_otp_max_attempts or 5))
        if attempts > max_attempts:
            self._store.pop_mfa_email_otp(jti)
            self._audit.log_security_event(
                tenant_id=user.tenant_id,
                event_type="auth.mfa_email_otp_locked",
                user_id=user.id,
                ip_address=ip_address,
            )
            raise TooManyRequestsException(
                "Too many incorrect codes. Sign in again to get a new code."
            )

        stored = self._store.get_mfa_email_otp(jti)
        if stored is None or stored.get("user_id") != str(user.id):
            raise InvalidCredentialsException()
        if stored.get("otp_hash") != SessionStore.hash_mfa_otp(code):
            self._audit.log_security_event(
                tenant_id=user.tenant_id,
                event_type="auth.mfa_email_otp_failed",
                user_id=user.id,
                ip_address=ip_address,
            )
            raise InvalidCredentialsException()

        self._store.pop_mfa_email_otp(jti)
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.mfa_email_otp_verified",
            user_id=user.id,
            ip_address=ip_address,
        )
        result = self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)
        if remember_device and max(1, int(settings.mfa_trust_days or 3)) > 0:
            trust = self._issue_mfa_trust_token(user, user_agent=user_agent)
            result["mfa_trust_token"] = trust
            self._audit.log_security_event(
                tenant_id=user.tenant_id,
                event_type="auth.mfa_trust_issued",
                user_id=user.id,
                ip_address=ip_address,
            )
        return result

    def resend_mfa_otp(
        self,
        *,
        email: str,
        mfa_challenge_token: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> dict:
        challenge = self._jwt.decode_token(mfa_challenge_token, expected_type="mfa_challenge")
        user = self.resolve_login_user(email)
        if user is None or not self._email_mfa_required(user):
            raise InvalidCredentialsException()
        if str(user.id) != str(challenge.get("sub")):
            raise InvalidCredentialsException()
        if str(user.tenant_id) != str(challenge.get("tenant_id")):
            raise InvalidCredentialsException()

        cooldown = max(15, int(settings.mfa_email_otp_resend_cooldown_seconds or 60))
        if not self._store.mark_mfa_otp_resend(user.id, cooldown_seconds=cooldown):
            raise TooManyRequestsException(
                f"Wait {cooldown} seconds before requesting another code."
            )

        return self._start_email_mfa(
            user,
            ip_address=ip_address,
            user_agent=user_agent,
            reuse_challenge=mfa_challenge_token,
        )

    # -- password lifecycle -------------------------------------------------

    def request_password_reset(self, *, identifier: str, ip_address: str | None = None) -> None:
        """Start a reset without revealing whether the account exists."""
        if not settings.password_reset_self_service_enabled:
            self._audit.log_security_event(
                tenant_id=None,
                event_type="auth.password_reset_disabled",
                user_id=None,
                ip_address=ip_address,
            )
            return

        user = self.resolve_login_user(identifier)
        if user is None or user.status in BLOCKED_LOGIN_STATUSES:
            self._audit.log_security_event(
                tenant_id=None,
                event_type="auth.password_reset_unknown",
                user_id=None,
                ip_address=ip_address,
            )
            return

        token = secrets.token_urlsafe(32)
        minutes = max(5, int(settings.password_reset_token_minutes or 30))
        self._store.set_password_reset(token, user.id, ttl_seconds=minutes * 60)
        reset_url = f"{settings.frontend_url.rstrip('/')}/reset-password?token={token}"
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.password_reset_requested",
            user_id=user.id,
            ip_address=ip_address,
        )
        self._send_reset_email(user, reset_url, minutes)
        self._notify_erp_admins_of_reset(user)

    def _send_reset_email(self, user: SecUser, reset_url: str, minutes: int) -> None:
        from modules.foundation.service.notification_service import NotificationService

        if not settings.smtp_configured:
            logger.info("Password reset requested for %s but SMTP is not configured", user.email)
            return
        name = escape_html_text(user.display_name or user.email)
        link = escape_html_text(reset_url)
        body = (
            f"<p>Hello {name},</p>"
            "<p>We received a request to reset your iConnect Plus password.</p>"
            f'<p><a href="{link}">Reset your password</a></p>'
            f"<p>This link expires in {minutes} minutes. If you did not request this, ignore this email.</p>"
        )
        try:
            NotificationService(self._db).send_email(
                tenant_id=user.tenant_id,
                to_address=user.email,
                subject="Reset your iConnect Plus password",
                body_html=body,
                event_type="auth.password_reset",
                created_by=user.id,
            )
        except Exception as exc:  # noqa: BLE001 - reset request must not leak delivery errors
            logger.warning("Password reset email failed for %s: %s", user.email, exc)

    def _notify_erp_admins_of_reset(self, user: SecUser) -> None:
        """In-app heads-up so an ERP admin can issue a temporary password when mail is off."""
        from modules.platform.compat.notify_facade import PlatformNotifyFacade

        if user.user_type in ADMIN_USER_TYPES:
            return
        admins = self._db.scalars(
            select(SecUser).where(
                SecUser.tenant_id == user.tenant_id,
                SecUser.is_deleted.is_(False),
                SecUser.status == "active",
                SecUser.user_type.in_(tuple(ADMIN_USER_TYPES)),
                SecUser.id != user.id,
            )
        ).all()
        if not admins:
            return
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M")
        for admin in admins:
            try:
                PlatformNotifyFacade(self._db).send(
                    tenant_id=user.tenant_id,
                    template_code="auth.password_reset_requested",
                    event_type="auth.password_reset_requested",
                    recipient_user_id=admin.id,
                    payload_json={
                        "title": "Password reset requested",
                        "body": (
                            f"{user.display_name or user.email} ({user.email}) asked to reset their "
                            "password. Issue a temporary password from Organization → Users if "
                            "they cannot receive email."
                        ),
                        "kind": "auth_password_reset_requested",
                        "entity_type": "sec_user",
                        "entity_id": str(user.id),
                        "href": "/organization/users",
                    },
                    created_by=user.id,
                    channel="in_app",
                    idempotency_key=f"auth:reset:{user.id}:{admin.id}:{stamp}",
                    aggregate_id=user.id,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Could not notify ERP admin about reset: %s", exc)

    def _set_password(self, user: SecUser, new_password: str, *, must_change: bool) -> None:
        validate_password_policy(new_password)
        user.password_hash = PasswordHasher.hash_password(new_password, validate=False)
        user.must_change_password = must_change
        user.failed_login_count = 0
        user.locked_until = None
        if user.status == "locked":
            user.status = "active"
        self._db.flush()

    def reset_password(self, *, token: str, new_password: str) -> None:
        user_id = self._store.pop_password_reset(token)
        user = self._db.get(SecUser, user_id) if user_id else None
        if user is None or user.is_deleted or user.status in BLOCKED_LOGIN_STATUSES:
            raise PasswordResetTokenInvalidException()
        self._set_password(user, new_password, must_change=False)
        self._sessions.revoke_all_for_user(user.tenant_id, user.id, revoked_by=user.id)
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.password_reset_completed",
            user_id=user.id,
        )

    def change_password(
        self,
        *,
        user_id: UUID,
        current_password: str,
        new_password: str,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> dict:
        user = self._db.get(SecUser, user_id)
        if user is None or user.is_deleted:
            raise UnauthorizedException("User not found")
        current_password = _sanitize_login_text(current_password)
        current_ok = PasswordHasher.verify_password(current_password, user.password_hash)
        # Same temp-password migration window as login (legacy Cache@123 vs CacheDigi#123).
        if not current_ok and user.must_change_password:
            for stored in ("CacheDigi#123", "Cache@123"):
                if PasswordHasher.verify_password(stored, user.password_hash) and current_password in {
                    stored,
                    "Cache@123",
                    "cache@123",
                    "CACHE@123",
                    "CacheDigi#123",
                }:
                    current_ok = True
                    break
        if not current_ok:
            raise InvalidCredentialsException("Current password is incorrect")
        if current_password == new_password:
            raise InvalidCredentialsException("Choose a password you have not used just now")
        self._set_password(user, new_password, must_change=False)
        # Invalidate every prior session/refresh, then issue a fresh session for this client.
        self._sessions.revoke_all_for_user(user.tenant_id, user.id, revoked_by=user.id)
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.password_changed",
            user_id=user.id,
        )
        return self._issue_tokens(user, ip_address=ip_address, user_agent=user_agent)

    # -- sessions -----------------------------------------------------------

    def refresh(
        self,
        refresh_token: str,
        *,
        ip_address: str | None = None,
        user_agent: str | None = None,
    ) -> dict:
        payload = self._jwt.decode_token(refresh_token, expected_type="refresh")
        stored = self._sessions.get_refresh_token(refresh_token)
        if stored is None:
            # Refresh-token reuse: a previously rotated token presented again → kill family.
            if settings.refresh_reuse_detection:
                prior = self._sessions.get_refresh_token_any(refresh_token)
                if prior is not None and prior.revoked_at is not None:
                    self._sessions.revoke(prior.session_id, revoked_by=UUID(payload["sub"]))
                    self._sessions.revoke_all_refresh_for_session(prior.session_id)
                    self._store.delete_session(prior.session_id)
                    self._audit.log_security_event(
                        tenant_id=prior.tenant_id,
                        event_type="auth.refresh_reuse",
                        user_id=prior.user_id,
                    )
            raise UnauthorizedException("Refresh token revoked or invalid")

        user_id = UUID(payload["sub"])
        session_id = UUID(payload["session_id"])
        session = self._sessions.get_active(session_id)
        if session is None:
            raise UnauthorizedException("Session expired or revoked")

        # Session-to-client binding (VAPT 7.1.6) — reject replay from mismatched clients.
        if settings.session_bind_user_agent:
            issued_ua = (session.user_agent or "").strip()
            current_ua = (user_agent or "").strip()
            if issued_ua and current_ua and issued_ua != current_ua:
                self._sessions.revoke(session_id, revoked_by=user_id)
                self._store.delete_session(session_id)
                raise UnauthorizedException("Session binding mismatch — please sign in again")
        if settings.session_bind_ip:
            issued_ip = (session.ip_address or "").strip()
            current_ip = (ip_address or "").strip()
            if issued_ip and current_ip and issued_ip != current_ip:
                self._sessions.revoke(session_id, revoked_by=user_id)
                self._store.delete_session(session_id)
                raise UnauthorizedException("Session binding mismatch — please sign in again")

        user_model = self._db.get(SecUser, user_id)
        if user_model is None:
            raise UnauthorizedException("User not found")

        session_user_type = self._session_user_type(user_model)
        new_refresh, _ = self._jwt.create_refresh_token(user_id=user_id, session_id=session_id)
        refresh_days = settings.jwt_refresh_token_expire_days
        new_row = self._sessions.store_refresh_token(
            tenant_id=session.tenant_id,
            user_id=user_id,
            session_id=session_id,
            token=new_refresh,
            expires_at=datetime.now(timezone.utc) + timedelta(days=refresh_days),
        )
        self._sessions.revoke_refresh_token(stored, replaced_by=new_row.id)

        access = self._jwt.create_access_token(
            user_id=user_id,
            tenant_id=session.tenant_id,
            user_type=session_user_type,
            session_id=session_id,
        )
        # Keep Redis session alive alongside refreshed tokens.
        self._store.touch_session(session_id)
        return {
            "access_token": access,
            "refresh_token": new_refresh,
            "token_type": "bearer",
            "session_id": str(session_id),
        }

    def logout(self, session_id: UUID, user_id: UUID, tenant_id: UUID) -> None:
        self._sessions.revoke(session_id, revoked_by=user_id)
        self._store.delete_session(session_id)
        self._audit.log_security_event(
            tenant_id=tenant_id,
            event_type="auth.logout",
            user_id=user_id,
        )

    def _role_codes_for_user(self, user_id: UUID) -> list[str]:
        stmt = (
            select(SecRole.role_code)
            .join(SecUserRole, SecUserRole.role_id == SecRole.id)
            .where(SecUserRole.user_id == user_id, SecRole.is_deleted.is_(False))
        )
        return list(self._db.scalars(stmt).all())

    def _session_user_type(self, user: SecUser) -> str:
        return resolve_session_user_type(
            user.user_type,
            user.email,
            self._role_codes_for_user(user.id),
        )

    def _issue_tokens(
        self,
        user: SecUser,
        *,
        ip_address: str | None,
        user_agent: str | None,
    ) -> dict:
        user_type = self._session_user_type(user)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=settings.session_ttl_seconds)
        provisional_session_id = uuid4()
        session = self._sessions.create_session(
            tenant_id=user.tenant_id,
            user_id=user.id,
            session_token=str(provisional_session_id),
            ip_address=ip_address,
            user_agent=user_agent,
            expires_at=expires_at,
        )
        access = self._jwt.create_access_token(
            user_id=user.id,
            tenant_id=user.tenant_id,
            user_type=user_type,
            session_id=session.id,
        )
        refresh, _ = self._jwt.create_refresh_token(user_id=user.id, session_id=session.id)
        refresh_days = settings.jwt_refresh_token_expire_days
        self._sessions.store_refresh_token(
            tenant_id=user.tenant_id,
            user_id=user.id,
            session_id=session.id,
            token=refresh,
            expires_at=datetime.now(timezone.utc) + timedelta(days=refresh_days),
        )
        from modules.foundation.service.org_context_service import OrgContextService

        company_id, branch_id = OrgContextService(self._db).resolve_company_and_branch(
            user_id=user.id,
            tenant_id=user.tenant_id,
            user_type=user.user_type,
        )
        session_payload: dict[str, str | None] = {
            "user_id": str(user.id),
            "tenant_id": str(user.tenant_id),
            "ip": ip_address,
            "user_agent": user_agent,
        }
        if company_id:
            session_payload["company_id"] = str(company_id)
        if branch_id:
            session_payload["branch_id"] = str(branch_id)
        self._store.set_session(session.id, session_payload)
        self._users.record_successful_login(user)
        self._audit.log_security_event(
            tenant_id=user.tenant_id,
            event_type="auth.login",
            user_id=user.id,
            ip_address=ip_address,
        )
        return {
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "bearer",
            "session_id": str(session.id),
        }
