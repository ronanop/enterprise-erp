"""Public landing access-gate (demo / iConnectPlus sign-in codes)."""

from __future__ import annotations

import hmac
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, Field

from core.config import settings
from core.exceptions import UnauthorizedException
from security.jwt import JWTService
from shared.schemas import APIResponse

router = APIRouter(prefix="/public/access-gate", tags=["Public - Access Gate"])

_TARGETS: dict[str, tuple[Literal["demo", "connectplus"], str]] = {
    "demo": ("demo", "/demo"),
    "connectplus": ("connectplus", "/login"),
}


class AccessGateVerifyRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=128)


class AccessGateVerifyData(BaseModel):
    target: Literal["demo", "connectplus"]
    redirect_path: str
    token: str
    expires_in_hours: int


class AccessGateSessionData(BaseModel):
    target: Literal["demo", "connectplus"]
    redirect_path: str


def _normalized_code_match(provided: str, expected: str) -> bool:
    """Case-insensitive compare; unequal lengths return False (never raise)."""
    left = (provided or "").strip().upper().encode("utf-8")
    right = (expected or "").strip().upper().encode("utf-8")
    if not left or not right or len(left) != len(right):
        return False
    return hmac.compare_digest(left, right)


def _resolve_target(code: str) -> Literal["demo", "connectplus"] | None:
    if _normalized_code_match(code, settings.access_code_demo):
        return "demo"
    if _normalized_code_match(code, settings.access_code_connectplus):
        return "connectplus"
    return None


@router.post("/verify", response_model=APIResponse[AccessGateVerifyData])
def verify_access_code(body: AccessGateVerifyRequest) -> APIResponse[AccessGateVerifyData]:
    target = _resolve_target(body.code)
    if target is None:
        raise UnauthorizedException("Invalid access code")
    label, redirect_path = _TARGETS[target]
    token = JWTService().create_access_gate_token(target=label)
    return APIResponse(
        message="Access granted",
        data=AccessGateVerifyData(
            target=label,
            redirect_path=redirect_path,
            token=token,
            expires_in_hours=int(settings.access_gate_token_hours or 12),
        ),
    )


@router.get("/session", response_model=APIResponse[AccessGateSessionData])
def access_gate_session(
    authorization: Annotated[str | None, Header()] = None,
) -> APIResponse[AccessGateSessionData]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise UnauthorizedException("Missing access gate token")
    token = authorization.split(" ", 1)[1].strip()
    payload = JWTService().decode_token(token, expected_type="access_gate")
    target = payload.get("target")
    if target not in _TARGETS:
        raise UnauthorizedException("Invalid access gate token")
    label, redirect_path = _TARGETS[target]
    return APIResponse(
        message="OK",
        data=AccessGateSessionData(target=label, redirect_path=redirect_path),
    )