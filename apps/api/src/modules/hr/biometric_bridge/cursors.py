"""Redis watermarks + lock for biometric bridge pulls."""

from __future__ import annotations

import logging

from redis.exceptions import RedisError

from core.redis import get_redis

logger = logging.getLogger(__name__)

_PREFIX = "hr:biometric_bridge:cursor:"
_LOCK_KEY = "hr:biometric_bridge:pull"


def cursor_key(tenant_id: str, resource: str) -> str:
    return f"{_PREFIX}{tenant_id}:{resource}"


def get_cursor(tenant_id: str, resource: str) -> str | None:
    try:
        raw = get_redis().get(cursor_key(tenant_id, resource))
    except RedisError as exc:
        logger.warning("Biometric bridge cursor get failed: %s", exc)
        return None
    if raw is None:
        return None
    text = str(raw).strip()
    return text or None


def set_cursor(tenant_id: str, resource: str, value: str) -> None:
    if not value:
        return
    try:
        get_redis().set(cursor_key(tenant_id, resource), value)
    except RedisError as exc:
        logger.warning("Biometric bridge cursor set failed: %s", exc)


def acquire_pull_lock(ttl_seconds: int) -> bool:
    ttl = max(5, int(ttl_seconds))
    try:
        return bool(get_redis().set(_LOCK_KEY, "1", nx=True, ex=ttl))
    except RedisError as exc:
        logger.warning("Biometric bridge pull lock acquire failed (proceeding): %s", exc)
        return True


def release_pull_lock() -> None:
    try:
        get_redis().delete(_LOCK_KEY)
    except RedisError as exc:
        logger.warning("Biometric bridge pull lock release failed: %s", exc)
