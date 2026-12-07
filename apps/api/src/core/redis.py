"""Redis client and session cache."""

import hashlib
import json
import logging
from typing import Any, cast
from uuid import UUID

import redis
from redis.exceptions import RedisError

from core.config import settings
from core.exceptions import RedisUnavailableException

logger = logging.getLogger(__name__)

_redis_client: redis.Redis | None = None

# Fail fast when VM Redis is unreachable so FastAPI is not blocked (~260s Windows TCP).
_REDIS_SOCKET_TIMEOUT = 1.5


def get_redis() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        _redis_client = redis.from_url(
            settings.redis_url,
            decode_responses=True,
            socket_connect_timeout=_REDIS_SOCKET_TIMEOUT,
            socket_timeout=_REDIS_SOCKET_TIMEOUT,
            retry_on_timeout=False,
            health_check_interval=30,
        )
    return _redis_client


class SessionStore:
    def __init__(self, client: redis.Redis | None = None) -> None:
        self._client = client or get_redis()
        self._ttl = settings.session_ttl_seconds

    def set_session(self, session_id: UUID, payload: dict[str, Any]) -> None:
        key = f"session:{session_id}"
        try:
            self._client.setex(key, self._ttl, json.dumps(payload))
        except RedisError as exc:
            logger.warning("Redis unavailable for set_session: %s", exc)

    def get_session(self, session_id: UUID) -> dict[str, Any] | None:
        try:
            raw = cast(str | None, self._client.get(f"session:{session_id}"))
        except RedisError as exc:
            logger.warning("Redis unavailable for get_session: %s", exc)
            return None
        if raw is None:
            return None
        return json.loads(raw)

    def delete_session(self, session_id: UUID) -> None:
        try:
            self._client.delete(f"session:{session_id}")
        except RedisError as exc:
            logger.warning("Redis unavailable for delete_session: %s", exc)

    def set_permissions(self, user_id: UUID, permissions: set[str]) -> None:
        key = f"permissions:{user_id}"
        ttl = settings.jwt_access_token_expire_minutes * 60
        try:
            self._client.setex(key, ttl, json.dumps(list(permissions)))
        except RedisError as exc:
            logger.warning("Redis unavailable for set_permissions: %s", exc)

    def get_permissions(self, user_id: UUID) -> set[str] | None:
        try:
            raw = cast(str | None, self._client.get(f"permissions:{user_id}"))
        except RedisError as exc:
            logger.warning("Redis unavailable for get_permissions: %s", exc)
            return None
        if raw is None:
            return None
        return set(json.loads(raw))

    def invalidate_permissions(self, user_id: UUID) -> None:
        try:
            self._client.delete(f"permissions:{user_id}")
        except RedisError as exc:
            logger.warning("Redis unavailable for invalidate_permissions: %s", exc)

    def touch_session(self, session_id: UUID, payload: dict[str, Any] | None = None) -> None:
        """Refresh session TTL; optionally replace cached payload."""
        key = f"session:{session_id}"
        try:
            if payload is not None:
                self._client.setex(key, self._ttl, json.dumps(payload))
                return
            raw = cast(str | None, self._client.get(key))
            if raw is not None:
                self._client.setex(key, self._ttl, raw)
        except RedisError as exc:
            logger.warning("Redis unavailable for touch_session: %s", exc)

    def increment_login_attempts(self, ip: str) -> int:
        """Return attempt count. When login_rate_limit <= 0, rate limiting is disabled."""
        if settings.login_rate_limit <= 0:
            return 0
        key = f"rate_limit:login:{ip}"
        try:
            count = cast(int, self._client.incr(key))
            if count == 1:
                self._client.expire(key, settings.login_rate_window_seconds)
            return count
        except RedisError as exc:
            logger.warning("Redis unavailable for increment_login_attempts: %s", exc)
            return 0

    @staticmethod
    def _password_reset_key(token: str) -> str:
        digest = hashlib.sha256(token.encode("utf-8")).hexdigest()
        return f"password_reset:{digest}"

    def set_password_reset(self, token: str, user_id: UUID, *, ttl_seconds: int) -> None:
        """Store only a hash of the reset token (never the raw token)."""
        key = self._password_reset_key(token)
        try:
            self._client.setex(key, max(60, int(ttl_seconds)), str(user_id))
        except RedisError as exc:
            logger.error("Redis unavailable for set_password_reset: %s", exc)
            raise RedisUnavailableException(
                "Password reset temporarily unavailable (session store unreachable)"
            ) from exc

    @staticmethod
    def _mfa_otp_key(jti: str) -> str:
        digest = hashlib.sha256(jti.encode("utf-8")).hexdigest()
        return f"mfa_email_otp:{digest}"

    @staticmethod
    def _mfa_otp_attempts_key(jti: str) -> str:
        digest = hashlib.sha256(jti.encode("utf-8")).hexdigest()
        return f"mfa_email_otp_attempts:{digest}"

    @staticmethod
    def _mfa_otp_resend_key(user_id: UUID) -> str:
        return f"mfa_email_otp_resend:{user_id}"

    @staticmethod
    def hash_mfa_otp(otp: str) -> str:
        pepper = (settings.jwt_secret_key or "erp-mfa").encode("utf-8")
        return hashlib.sha256(pepper + b":" + otp.strip().encode("utf-8")).hexdigest()

    def set_mfa_email_otp(
        self,
        *,
        jti: str,
        user_id: UUID,
        otp_hash: str,
        ttl_seconds: int,
    ) -> None:
        """Store hashed email MFA OTP bound to the challenge jti (never store raw OTP)."""
        key = self._mfa_otp_key(jti)
        payload = json.dumps({"user_id": str(user_id), "otp_hash": otp_hash})
        try:
            self._client.setex(key, max(60, int(ttl_seconds)), payload)
            self._client.delete(self._mfa_otp_attempts_key(jti))
        except RedisError as exc:
            logger.error("Redis unavailable for set_mfa_email_otp: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def get_mfa_email_otp(self, jti: str) -> dict[str, str] | None:
        key = self._mfa_otp_key(jti)
        try:
            raw = cast(str | None, self._client.get(key))
        except RedisError as exc:
            logger.error("Redis unavailable for get_mfa_email_otp: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc
        if not raw:
            return None
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return None
        if not isinstance(data, dict) or "user_id" not in data or "otp_hash" not in data:
            return None
        return {"user_id": str(data["user_id"]), "otp_hash": str(data["otp_hash"])}

    def pop_mfa_email_otp(self, jti: str) -> dict[str, str] | None:
        key = self._mfa_otp_key(jti)
        try:
            getdel = getattr(self._client, "getdel", None)
            if callable(getdel):
                raw = cast(str | None, getdel(key))
            else:
                raw = cast(str | None, self._client.get(key))
                if raw is not None:
                    self._client.delete(key)
            self._client.delete(self._mfa_otp_attempts_key(jti))
        except RedisError as exc:
            logger.error("Redis unavailable for pop_mfa_email_otp: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc
        if not raw:
            return None
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return None
        if not isinstance(data, dict) or "user_id" not in data or "otp_hash" not in data:
            return None
        return {"user_id": str(data["user_id"]), "otp_hash": str(data["otp_hash"])}

    def increment_mfa_otp_attempts(self, jti: str, *, ttl_seconds: int) -> int:
        key = self._mfa_otp_attempts_key(jti)
        try:
            count = cast(int, self._client.incr(key))
            if count == 1:
                self._client.expire(key, max(60, int(ttl_seconds)))
            return count
        except RedisError as exc:
            logger.warning("Redis unavailable for increment_mfa_otp_attempts: %s", exc)
            return 0

    def mark_mfa_otp_resend(self, user_id: UUID, *, cooldown_seconds: int) -> bool:
        """Return True if resend is allowed and mark cooldown; False if still cooling down."""
        key = self._mfa_otp_resend_key(user_id)
        try:
            ok = self._client.set(
                key,
                "1",
                nx=True,
                ex=max(15, int(cooldown_seconds)),
            )
            return bool(ok)
        except RedisError as exc:
            logger.warning("Redis unavailable for mark_mfa_otp_resend: %s", exc)
            return True

    def pop_password_reset(self, token: str) -> UUID | None:
        """Atomically consume a one-time password-reset token."""
        key = self._password_reset_key(token)
        try:
            getdel = getattr(self._client, "getdel", None)
            if callable(getdel):
                raw = cast(str | None, getdel(key))
            else:
                raw = cast(str | None, self._client.get(key))
                if raw is not None:
                    self._client.delete(key)
        except RedisError as exc:
            logger.error("Redis unavailable for pop_password_reset: %s", exc)
            raise RedisUnavailableException(
                "Password reset temporarily unavailable (session store unreachable)"
            ) from exc
        if raw is None:
            return None
        try:
            return UUID(str(raw))
        except ValueError:
            return None

    def set_oauth_state(
        self, state: str, payload: dict[str, Any], *, ttl_seconds: int = 600
    ) -> None:
        try:
            self._client.setex(f"oauth:state:{state}", ttl_seconds, json.dumps(payload))
        except RedisError as exc:
            logger.error("Redis unavailable for set_oauth_state: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def pop_oauth_state(self, state: str) -> dict[str, Any] | None:
        key = f"oauth:state:{state}"
        try:
            raw = cast(str | None, self._client.get(key))
            if raw is None:
                return None
            self._client.delete(key)
            return json.loads(raw)
        except RedisError as exc:
            logger.error("Redis unavailable for pop_oauth_state: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def set_oauth_exchange(
        self, exchange_code: str, payload: dict[str, Any], *, ttl_seconds: int = 120
    ) -> None:
        try:
            self._client.setex(
                f"oauth:exchange:{exchange_code}", ttl_seconds, json.dumps(payload)
            )
        except RedisError as exc:
            logger.error("Redis unavailable for set_oauth_exchange: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def get_oauth_exchange(self, exchange_code: str) -> dict[str, Any] | None:
        """Read OAuth exchange result without deleting (idempotent callback support)."""
        key = f"oauth:exchange:{exchange_code}"
        try:
            raw = cast(str | None, self._client.get(key))
            if raw is None:
                return None
            data = json.loads(raw)
            return data if isinstance(data, dict) else None
        except RedisError as exc:
            logger.error("Redis unavailable for get_oauth_exchange: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def pop_oauth_exchange(self, exchange_code: str) -> dict[str, Any] | None:
        key = f"oauth:exchange:{exchange_code}"
        try:
            raw = cast(str | None, self._client.get(key))
            if raw is None:
                return None
            self._client.delete(key)
            return json.loads(raw)
        except RedisError as exc:
            logger.error("Redis unavailable for pop_oauth_exchange: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def pop_oauth_state_atomic(self, state: str) -> dict[str, Any] | None:
        """Atomically get-and-delete OAuth state (GETDEL when available)."""
        key = f"oauth:state:{state}"
        try:
            getdel = getattr(self._client, "getdel", None)
            if callable(getdel):
                raw = cast(str | None, getdel(key))
            else:
                raw = cast(str | None, self._client.get(key))
                if raw is not None:
                    self._client.delete(key)
            if raw is None:
                return None
            data = json.loads(raw)
            return data if isinstance(data, dict) else None
        except RedisError as exc:
            logger.error("Redis unavailable for pop_oauth_state_atomic: %s", exc)
            raise RedisUnavailableException(
                "Sign-in temporarily unavailable (session store unreachable)"
            ) from exc

    def set_user_avatar(
        self,
        user_id: UUID,
        *,
        content_type: str,
        data_b64: str,
        ttl_seconds: int = 86_400,
    ) -> None:
        key = f"avatar:{user_id}"
        try:
            self._client.setex(
                key,
                ttl_seconds,
                json.dumps({"content_type": content_type, "data_b64": data_b64}),
            )
            self._client.delete(f"avatar:miss:{user_id}")
        except RedisError as exc:
            logger.warning("Redis unavailable for set_user_avatar: %s", exc)

    def get_user_avatar(self, user_id: UUID) -> dict[str, str] | None:
        try:
            raw = cast(str | None, self._client.get(f"avatar:{user_id}"))
        except RedisError as exc:
            logger.warning("Redis unavailable for get_user_avatar: %s", exc)
            return None
        if raw is None:
            return None
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            return None
        content_type = payload.get("content_type")
        data_b64 = payload.get("data_b64")
        if not isinstance(content_type, str) or not isinstance(data_b64, str):
            return None
        return {"content_type": content_type, "data_b64": data_b64}

    def set_user_avatar_miss(self, user_id: UUID, *, ttl_seconds: int = 3_600) -> None:
        try:
            self._client.setex(f"avatar:miss:{user_id}", ttl_seconds, "1")
        except RedisError as exc:
            logger.warning("Redis unavailable for set_user_avatar_miss: %s", exc)

    def has_user_avatar_miss(self, user_id: UUID) -> bool:
        try:
            return bool(self._client.exists(f"avatar:miss:{user_id}"))
        except RedisError as exc:
            logger.warning("Redis unavailable for has_user_avatar_miss: %s", exc)
            return False
