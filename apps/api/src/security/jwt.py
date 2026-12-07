"""JWT token encoding and decoding."""

import hashlib
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

import jwt

from core.config import settings
from core.exceptions import UnauthorizedException


_DEFAULT_JWT_SECRET = "change-me-in-production"


def hash_user_agent(user_agent: str | None) -> str:
    """Stable short fingerprint for soft device binding (not a secret)."""
    raw = (user_agent or "").strip().encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


class JWTService:
    def __init__(self) -> None:
        # PyJWT recommends >= 32 bytes for HS256; pad short local secrets so encode never fails.
        secret = (settings.jwt_secret_key or "").strip() or _DEFAULT_JWT_SECRET
        if not settings.is_development and secret == _DEFAULT_JWT_SECRET:
            raise RuntimeError(
                "JWT_SECRET_KEY must be set to a non-default value outside development"
            )
        if len(secret.encode("utf-8")) < 32:
            secret = (secret * ((32 // max(len(secret), 1)) + 1))[:48]
        self._secret = secret
        self._algorithm = settings.jwt_algorithm
        self._access_minutes = settings.jwt_access_token_expire_minutes
        self._refresh_days = settings.jwt_refresh_token_expire_days

    def create_access_token(
        self,
        *,
        user_id: UUID,
        tenant_id: UUID,
        user_type: str,
        session_id: UUID,
        expires_minutes: int | None = None,
    ) -> str:
        now = datetime.now(timezone.utc)
        ttl = expires_minutes if expires_minutes is not None else self._access_minutes
        # Privileged roles get a shorter hijack window (VAPT 7.1.6).
        if expires_minutes is None and user_type in {
            "super_admin",
            "platform_admin",
            "tenant_admin",
        }:
            ttl = min(
                ttl,
                int(getattr(settings, "jwt_privileged_access_token_expire_minutes", 15) or 15),
            )
        payload = {
            "sub": str(user_id),
            "tenant_id": str(tenant_id),
            "user_type": user_type,
            "session_id": str(session_id),
            "type": "access",
            "iat": now,
            "exp": now + timedelta(minutes=max(1, ttl)),
        }
        return jwt.encode(payload, self._secret, algorithm=self._algorithm)

    def create_refresh_token(self, *, user_id: UUID, session_id: UUID) -> tuple[str, str]:
        token_id = str(uuid4())
        now = datetime.now(timezone.utc)
        payload = {
            "sub": str(user_id),
            "session_id": str(session_id),
            "jti": token_id,
            "type": "refresh",
            "iat": now,
            "exp": now + timedelta(days=self._refresh_days),
        }
        token = jwt.encode(payload, self._secret, algorithm=self._algorithm)
        return token, token_id

    def create_access_gate_token(self, *, target: str, hours: int | None = None) -> str:
        """Short-lived token proving a landing access code was verified."""
        now = datetime.now(timezone.utc)
        ttl = hours if hours is not None else settings.access_gate_token_hours
        payload = {
            "type": "access_gate",
            "target": target,
            "jti": str(uuid4()),
            "iat": now,
            "exp": now + timedelta(hours=max(1, ttl)),
        }
        return jwt.encode(payload, self._secret, algorithm=self._algorithm)

    def create_mfa_challenge_token(self, *, user_id: UUID, tenant_id: UUID) -> str:
        """Short-lived MFA step-up token — not usable as an API access credential."""
        now = datetime.now(timezone.utc)
        payload = {
            "sub": str(user_id),
            "tenant_id": str(tenant_id),
            "type": "mfa_challenge",
            "jti": str(uuid4()),
            "iat": now,
            "exp": now + timedelta(minutes=5),
        }
        return jwt.encode(payload, self._secret, algorithm=self._algorithm)

    def create_mfa_trust_token(
        self,
        *,
        user_id: UUID,
        tenant_id: UUID,
        user_agent: str | None = None,
        days: int | None = None,
    ) -> str:
        """Browser trust after successful email OTP — skips MFA until expiry."""
        now = datetime.now(timezone.utc)
        ttl_days = max(1, int(days if days is not None else settings.mfa_trust_days or 3))
        payload: dict[str, Any] = {
            "sub": str(user_id),
            "tenant_id": str(tenant_id),
            "type": "mfa_trust",
            "jti": str(uuid4()),
            "iat": now,
            "exp": now + timedelta(days=ttl_days),
        }
        if settings.mfa_trust_bind_user_agent:
            payload["ua"] = hash_user_agent(user_agent)
        return jwt.encode(payload, self._secret, algorithm=self._algorithm)

    def decode_token(self, token: str, *, expected_type: str | None = None) -> dict[str, Any]:
        try:
            payload = jwt.decode(token, self._secret, algorithms=[self._algorithm])
        except jwt.PyJWTError as exc:
            raise UnauthorizedException("Invalid or expired token") from exc
        if expected_type and payload.get("type") != expected_type:
            raise UnauthorizedException("Invalid token type")
        return payload
