"""Authentication router."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from database.session import get_db
from modules.foundation.auth_cookies import (
    MFA_TRUST_COOKIE,
    clear_auth_cookies,
    clear_mfa_trust_cookie,
    set_auth_cookies,
    set_mfa_trust_cookie,
)
from modules.foundation.dependencies import get_client_ip, get_current_user, get_tenant_context
from modules.foundation.domain.erp_modules import resolve_session_user_type
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser
from modules.foundation.schemas import (
    ChangePasswordRequest,
    EssLoginRequest,
    ForgotPasswordRequest,
    LoginRequest,
    MfaResendRequest,
    MfaVerifyRequest,
    RefreshRequest,
    ResetPasswordRequest,
    TokenResponse,
)
from modules.foundation.service.auth_service import AuthService
from modules.foundation.service.rbac_service import RBACService
from modules.foundation.service.user_service import UserService
from shared.schemas import APIResponse

router = APIRouter(prefix="/auth", tags=["Authentication"])

FORGOT_PASSWORD_MESSAGE = (
    "If an account exists for that ID, we sent password reset instructions by email. "
    "Check your inbox and spam folder."
)
FORGOT_PASSWORD_DISABLED_MESSAGE = (
    "Self-service password reset is disabled. Contact your ERP administrator "
    "to receive a temporary password."
)


def _apply_auth_cookies(response: Response, result: dict) -> None:
    set_auth_cookies(
        response,
        access_token=result.get("access_token"),
        refresh_token=result.get("refresh_token"),
    )
    trust = result.pop("mfa_trust_token", None)
    if trust:
        set_mfa_trust_cookie(response, trust)


def _token_response(result: dict) -> TokenResponse:
    # Never echo MFA trust JWT in JSON — HttpOnly cookie only.
    payload = {k: v for k, v in result.items() if k != "mfa_trust_token"}
    return TokenResponse(**payload)


@router.post("/login", response_model=APIResponse[TokenResponse])
def login(
    body: LoginRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[TokenResponse]:
    """Sign in with a work email or HRMS employee code plus password."""
    service = AuthService(db)
    result = service.login(
        email=body.email,
        password=body.password,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        mfa_trust_token=request.cookies.get(MFA_TRUST_COOKIE),
    )
    db.commit()
    if result.get("access_token"):
        _apply_auth_cookies(response, result)
    return APIResponse(message="Login successful", data=_token_response(result))


@router.post("/ess/login", response_model=APIResponse[TokenResponse], deprecated=True)
def login_ess_alias(
    body: EssLoginRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[TokenResponse]:
    """Short-lived alias for older ESS clients. New clients call POST /auth/login."""
    service = AuthService(db)
    result = service.login_ess(
        company_code=body.company_code,
        employee_code=body.employee_code,
        password=body.password,
        captcha_id=body.captcha_id,
        captcha_answer=body.captcha_answer,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        mfa_trust_token=request.cookies.get(MFA_TRUST_COOKIE),
    )
    db.commit()
    if result.get("access_token"):
        _apply_auth_cookies(response, result)
    return APIResponse(message="Login successful", data=_token_response(result))


@router.post("/mfa/verify", response_model=APIResponse[TokenResponse])
def verify_mfa(
    body: MfaVerifyRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[TokenResponse]:
    service = AuthService(db)
    result = service.verify_mfa(
        email=body.email,
        otp=body.otp,
        mfa_challenge_token=body.mfa_challenge_token,
        remember_device=body.remember_device,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    db.commit()
    _apply_auth_cookies(response, result)
    if not body.remember_device:
        clear_mfa_trust_cookie(response)
    return APIResponse(message="MFA verified", data=_token_response(result))


@router.post("/mfa/resend", response_model=APIResponse[TokenResponse])
def resend_mfa(
    body: MfaResendRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[TokenResponse]:
    """Resend email OTP for an active MFA challenge (rate-limited)."""
    service = AuthService(db)
    result = service.resend_mfa_otp(
        email=body.email,
        mfa_challenge_token=body.mfa_challenge_token,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    db.commit()
    return APIResponse(message="Sign-in code sent", data=TokenResponse(**result))


@router.post("/password/forgot", response_model=APIResponse[None])
def forgot_password(
    body: ForgotPasswordRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[None]:
    """Always returns the same message so user ids cannot be enumerated."""
    from core.config import settings

    AuthService(db).request_password_reset(
        identifier=body.user_id, ip_address=get_client_ip(request)
    )
    db.commit()
    message = (
        FORGOT_PASSWORD_MESSAGE
        if settings.password_reset_self_service_enabled
        else FORGOT_PASSWORD_DISABLED_MESSAGE
    )
    return APIResponse(message=message, data=None)


@router.post("/password/reset", response_model=APIResponse[None])
def reset_password(
    body: ResetPasswordRequest,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[None]:
    AuthService(db).reset_password(token=body.token, new_password=body.new_password)
    db.commit()
    # Password reset invalidates browser MFA trust — next login requires OTP again.
    clear_mfa_trust_cookie(response)
    return APIResponse(message="Password updated. Sign in with your new password.", data=None)


@router.post("/password/change", response_model=APIResponse[TokenResponse])
def change_password(
    body: ChangePasswordRequest,
    request: Request,
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[TokenResponse]:
    assert ctx.user_id is not None
    result = AuthService(db).change_password(
        user_id=ctx.user_id,
        current_password=body.current_password,
        new_password=body.new_password,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    db.commit()
    _apply_auth_cookies(response, result)
    clear_mfa_trust_cookie(response)
    return APIResponse(message="Password changed", data=_token_response(result))


@router.post("/refresh", response_model=APIResponse[TokenResponse])
def refresh(
    body: RefreshRequest,
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[TokenResponse]:
    from modules.foundation.auth_cookies import REFRESH_COOKIE

    # Prefer HttpOnly cookie over body. A stale in-memory refresh_token from
    # another tab must not override a freshly rotated cookie (reuse detection
    # would revoke the whole session family).
    cookie_refresh = request.cookies.get(REFRESH_COOKIE)
    refresh_token = cookie_refresh or body.refresh_token
    if not refresh_token:
        from core.exceptions import UnauthorizedException

        raise UnauthorizedException("Missing refresh token")
    service = AuthService(db)
    result = service.refresh(
        refresh_token,
        ip_address=get_client_ip(request),
        user_agent=request.headers.get("User-Agent"),
    )
    db.commit()
    _apply_auth_cookies(response, result)
    return APIResponse(message="Token refreshed", data=_token_response(result))


@router.post("/logout", response_model=APIResponse[None])
def logout(
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
    response: Response,
) -> APIResponse[None]:
    service = AuthService(db)
    assert ctx.session_id is not None
    service.logout(ctx.session_id, ctx.user_id, ctx.tenant_id)
    db.commit()
    # Keep MFA trust cookie so re-login within MFA_TRUST_DAYS skips email OTP.
    clear_auth_cookies(response)
    return APIResponse(message="Logged out", data=None)


@router.get("/me", response_model=APIResponse[dict])
def me(
    user: Annotated[SecUser, Depends(get_current_user)],
    ctx: Annotated[TenantContext, Depends(get_tenant_context)],
    db: Annotated[Session, Depends(get_db)],
) -> APIResponse[dict]:
    rbac = RBACService(db)
    permissions = sorted(rbac.get_user_permissions(ctx.user_id, ctx.tenant_id))
    service = UserService(db)
    user_entity = service.get_user(ctx.tenant_id, ctx.user_id)
    user_entity.user_type = resolve_session_user_type(
        user_entity.user_type,
        user_entity.email,
        user_entity.role_codes,
    )
    module_keys = service.effective_modules_for_user(user_entity)
    admin_module_keys = service.effective_admin_modules_for_user(user_entity)
    from modules.foundation.repository.user_module_repository import UserModuleRepository

    module_roles = UserModuleRepository(db).list_roles_for_user(ctx.tenant_id, ctx.user_id)
    data = {
        "user": UserService.to_response(user_entity),
        "permissions": permissions,
        "module_keys": module_keys,
        "admin_module_keys": admin_module_keys,
        "module_roles": module_roles,
    }
    from modules.hr.service.hr_module_admin import HrModuleAdminService

    data["hr_module_admin"] = HrModuleAdminService(db).is_admin(ctx)
    return APIResponse(message="Current user", data=data)
