"""HttpOnly auth cookie helpers (VAPT: tokens not in localStorage)."""

from __future__ import annotations

from fastapi import Response

from core.config import settings

ACCESS_COOKIE = settings.auth_cookie_access
REFRESH_COOKIE = settings.auth_cookie_refresh
MFA_TRUST_COOKIE = settings.auth_cookie_mfa_trust


def _cookie_kwargs(*, max_age: int) -> dict:
    same_site = (settings.auth_cookie_samesite or "lax").lower()
    if same_site not in {"lax", "strict", "none"}:
        same_site = "lax"
    # Prefer AUTH_COOKIE_SECURE from env. Force insecure on plain http frontends
    # (localhost AND http://…sslip.io / LAN test VMs) — Secure cookies are dropped by the browser.
    secure = bool(settings.auth_cookie_secure)
    frontend = (settings.frontend_url or "").strip().lower()
    if frontend.startswith("http://"):
        secure = False
    elif same_site == "none":
        secure = True
    return {
        "httponly": True,
        "secure": secure,
        "samesite": same_site,
        "path": "/",
        "max_age": max_age,
    }


def set_auth_cookies(
    response: Response,
    *,
    access_token: str | None,
    refresh_token: str | None,
) -> None:
    if access_token:
        response.set_cookie(
            ACCESS_COOKIE,
            access_token,
            **_cookie_kwargs(max_age=settings.jwt_access_token_expire_minutes * 60),
        )
    if refresh_token:
        response.set_cookie(
            REFRESH_COOKIE,
            refresh_token,
            **_cookie_kwargs(max_age=settings.jwt_refresh_token_expire_days * 86400),
        )


def set_mfa_trust_cookie(response: Response, token: str) -> None:
    days = max(1, int(settings.mfa_trust_days or 3))
    response.set_cookie(
        MFA_TRUST_COOKIE,
        token,
        **_cookie_kwargs(max_age=days * 86400),
    )


def clear_auth_cookies(response: Response) -> None:
    """Clear session cookies. MFA trust is kept so logout does not force OTP again."""
    for name in (ACCESS_COOKIE, REFRESH_COOKIE):
        response.delete_cookie(name, path="/")


def clear_mfa_trust_cookie(response: Response) -> None:
    response.delete_cookie(MFA_TRUST_COOKIE, path="/")
