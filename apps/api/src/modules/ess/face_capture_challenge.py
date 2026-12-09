"""One-time face capture challenges (nonce + session binding + replay block).

Stored in Redis (fail-closed when capture security is enabled).
"""

from __future__ import annotations

import json
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal
from uuid import UUID  # noqa: TC003 — runtime UUID keys

from redis.exceptions import RedisError

from core.config import settings
from core.exceptions import AppException, ForbiddenException, RedisUnavailableException
from core.logging import get_logger
from core.redis import get_redis
from modules.ess.face_liveness import (
    POSE_COPY,
    POSE_INSTRUCTIONS,
    PoseInstruction,
    parse_instruction,
)

logger = get_logger(__name__)

Purpose = Literal["enroll", "punch", "verify"]


@dataclass(frozen=True)
class FaceCaptureChallenge:
    challenge_id: str
    nonce: str
    session_token: str
    purpose: Purpose
    instruction: PoseInstruction
    instruction_text: str
    expires_in_seconds: int
    min_live_probes: int


def capture_security_enabled(*, override: bool | None = None) -> bool:
    if getattr(settings, "ess_store_review_mode", False):
        return False
    if override is not None:
        return bool(override)
    return bool(getattr(settings, "ess_face_capture_security", True))


def _ttl(override: int | None = None) -> int:
    raw = (
        override
        if override is not None
        else (getattr(settings, "ess_face_challenge_ttl_seconds", 90) or 90)
    )
    return max(30, int(raw))


def _replay_ttl(override: int | None = None) -> int:
    raw = (
        override
        if override is not None
        else (getattr(settings, "ess_face_replay_ttl_seconds", 86_400) or 86_400)
    )
    return max(300, int(raw))


def _min_probes(override: int | None = None) -> int:
    raw = (
        override
        if override is not None
        else (getattr(settings, "ess_face_min_live_probes", 1) or 1)
    )
    return max(0, int(raw))


def _chal_key(tenant_id: UUID, employee_id: UUID, challenge_id: str) -> str:
    return f"ess:face_chal:{tenant_id}:{employee_id}:{challenge_id}"


def _replay_key(tenant_id: UUID, employee_id: UUID, fingerprint: str) -> str:
    return f"ess:face_fp:{tenant_id}:{employee_id}:{fingerprint}"


def _redis():
    return get_redis()


def issue_challenge(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    user_id: UUID | None,
    purpose: Purpose,
    capture_security: bool | None = None,
    challenge_ttl_seconds: int | None = None,
    min_live_probes: int | None = None,
) -> FaceCaptureChallenge:
    if purpose not in ("enroll", "punch", "verify"):
        raise AppException("Invalid capture purpose")
    secured = capture_security_enabled(override=capture_security)
    ttl = _ttl(challenge_ttl_seconds)
    probes_needed = _min_probes(min_live_probes)
    if not secured:
        # Deterministic placeholder so clients can still send fields optionally.
        cid = str(uuid.uuid4())
        nonce = secrets.token_hex(16)
        session = secrets.token_hex(16)
        instruction: PoseInstruction = "look_straight"
        return FaceCaptureChallenge(
            challenge_id=cid,
            nonce=nonce,
            session_token=session,
            purpose=purpose,
            instruction=instruction,
            instruction_text=POSE_COPY[instruction],
            expires_in_seconds=ttl,
            min_live_probes=0,
        )

    instruction = secrets.choice(list(POSE_INSTRUCTIONS))
    challenge_id = str(uuid.uuid4())
    nonce = secrets.token_hex(24)
    session_token = secrets.token_hex(24)
    now = datetime.now(timezone.utc)
    payload = {
        "challenge_id": challenge_id,
        "nonce": nonce,
        "session_token": session_token,
        "purpose": purpose,
        "instruction": instruction,
        "tenant_id": str(tenant_id),
        "employee_id": str(employee_id),
        "user_id": str(user_id) if user_id else None,
        "created_at": now.isoformat(),
        "live_probe_count": 0,
        "min_live_probes": probes_needed,
        "used": False,
    }
    key = _chal_key(tenant_id, employee_id, challenge_id)
    try:
        _redis().setex(key, ttl, json.dumps(payload))
    except RedisError as exc:
        logger.error("Redis unavailable for face challenge issue: %s", exc)
        raise RedisUnavailableException(
            "Face capture temporarily unavailable (challenge store unreachable)"
        ) from exc

    return FaceCaptureChallenge(
        challenge_id=challenge_id,
        nonce=nonce,
        session_token=session_token,
        purpose=purpose,
        instruction=instruction,
        instruction_text=POSE_COPY[instruction],
        expires_in_seconds=ttl,
        min_live_probes=probes_needed,
    )


def _load_challenge(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    challenge_id: str,
) -> dict[str, Any]:
    key = _chal_key(tenant_id, employee_id, challenge_id)
    try:
        raw = _redis().get(key)
    except RedisError as exc:
        logger.error("Redis unavailable for face challenge load: %s", exc)
        raise RedisUnavailableException(
            "Face capture temporarily unavailable (challenge store unreachable)"
        ) from exc
    if not raw:
        raise ForbiddenException(
            "Face capture challenge expired or invalid. Open the camera again."
        )
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise AppException("Corrupt face capture challenge") from exc
    if not isinstance(data, dict):
        raise AppException("Corrupt face capture challenge")
    return data


def _save_challenge(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    challenge_id: str,
    payload: dict[str, Any],
    ttl_seconds: int | None = None,
) -> None:
    key = _chal_key(tenant_id, employee_id, challenge_id)
    ttl = ttl_seconds
    if ttl is None:
        try:
            ttl = int(_redis().ttl(key) or 0)
        except RedisError:
            ttl = _ttl()
        if ttl <= 0:
            ttl = _ttl()
    try:
        _redis().setex(key, ttl, json.dumps(payload))
    except RedisError as exc:
        logger.error("Redis unavailable for face challenge save: %s", exc)
        raise RedisUnavailableException(
            "Face capture temporarily unavailable (challenge store unreachable)"
        ) from exc


def stamp_live_probe(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    challenge_id: str,
    session_token: str,
    capture_security: bool | None = None,
) -> int:
    """Bind an advisory face-check probe to the active capture session."""
    if not capture_security_enabled(override=capture_security):
        return 0
    if not challenge_id or not session_token:
        return 0
    data = _load_challenge(tenant_id=tenant_id, employee_id=employee_id, challenge_id=challenge_id)
    if data.get("used"):
        raise ForbiddenException("Face capture challenge already used")
    if not secrets.compare_digest(str(data.get("session_token") or ""), session_token):
        raise ForbiddenException("Face capture session token mismatch")
    count = int(data.get("live_probe_count") or 0) + 1
    data["live_probe_count"] = count
    _save_challenge(
        tenant_id=tenant_id,
        employee_id=employee_id,
        challenge_id=challenge_id,
        payload=data,
    )
    return count


def consume_challenge(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    user_id: UUID | None,
    purpose: Purpose,
    challenge_id: str | None,
    nonce: str | None,
    session_token: str | None,
    capture_security: bool | None = None,
    min_live_probes: int | None = None,
) -> PoseInstruction:
    """Atomically validate + consume a one-time challenge. Returns pose instruction."""
    if not capture_security_enabled(override=capture_security):
        return "look_straight"

    if not challenge_id or not nonce or not session_token:
        raise ForbiddenException(
            "Live camera challenge required. Open the in-app camera and capture again."
        )

    key = _chal_key(tenant_id, employee_id, challenge_id)
    try:
        client = _redis()
        getdel = getattr(client, "getdel", None)
        if callable(getdel):
            raw = getdel(key)
        else:
            raw = client.get(key)
            if raw is not None:
                client.delete(key)
    except RedisError as exc:
        logger.error("Redis unavailable for face challenge consume: %s", exc)
        raise RedisUnavailableException(
            "Face capture temporarily unavailable (challenge store unreachable)"
        ) from exc

    if not raw:
        raise ForbiddenException(
            "Face capture challenge expired or already used. Open the camera again."
        )
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise AppException("Corrupt face capture challenge") from exc
    if not isinstance(data, dict):
        raise AppException("Corrupt face capture challenge")

    if data.get("used"):
        raise ForbiddenException("Face capture challenge already used")
    if str(data.get("purpose") or "") != purpose:
        raise ForbiddenException("Face capture challenge purpose mismatch")
    if str(data.get("tenant_id") or "") != str(tenant_id):
        raise ForbiddenException("Face capture challenge tenant mismatch")
    if str(data.get("employee_id") or "") != str(employee_id):
        raise ForbiddenException("Face capture challenge employee mismatch")
    if user_id and data.get("user_id") and str(data.get("user_id")) != str(user_id):
        raise ForbiddenException("Face capture challenge user mismatch")
    if not secrets.compare_digest(str(data.get("nonce") or ""), nonce):
        raise ForbiddenException("Face capture nonce mismatch")
    if not secrets.compare_digest(str(data.get("session_token") or ""), session_token):
        raise ForbiddenException("Face capture session token mismatch")

    probes = int(data.get("live_probe_count") or 0)
    needed = int(data.get("min_live_probes") or _min_probes(min_live_probes))
    if probes < needed:
        raise ForbiddenException(
            "Camera session not verified. Keep your face in the circle until the "
            "guide responds, then capture."
        )

    return parse_instruction(str(data.get("instruction") or ""))


def assert_fingerprint_not_replayed(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    fingerprint: str,
    capture_security: bool | None = None,
    replay_ttl_seconds: int | None = None,
) -> None:
    if not capture_security_enabled(override=capture_security) or not fingerprint:
        return
    key = _replay_key(tenant_id, employee_id, fingerprint)
    try:
        client = _redis()
        # SET NX — first use wins; replay within TTL is rejected.
        created = client.set(key, "1", nx=True, ex=_replay_ttl(replay_ttl_seconds))
    except RedisError as exc:
        logger.error("Redis unavailable for face replay check: %s", exc)
        raise RedisUnavailableException(
            "Face capture temporarily unavailable (replay store unreachable)"
        ) from exc
    if not created:
        raise ForbiddenException("This selfie was already used. Capture a fresh live photo.")


def remember_fingerprint(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    fingerprint: str,
    capture_security: bool | None = None,
    replay_ttl_seconds: int | None = None,
) -> None:
    """Mark fingerprint as used (idempotent). Prefer assert_fingerprint_not_replayed."""
    if not capture_security_enabled(override=capture_security) or not fingerprint:
        return
    key = _replay_key(tenant_id, employee_id, fingerprint)
    try:
        _redis().set(key, "1", nx=True, ex=_replay_ttl(replay_ttl_seconds))
    except RedisError as exc:
        logger.warning("Redis unavailable for face replay remember: %s", exc)


def _nearmiss_key(tenant_id: UUID) -> str:
    return f"ess:face_nearmiss:{tenant_id}"


def _failstreak_key(tenant_id: UUID, employee_id: UUID) -> str:
    return f"ess:face_failstreak:{tenant_id}:{employee_id}"


def record_near_miss(
    *,
    tenant_id: UUID,
    employee_id: UUID,
    score: float,
    threshold: float,
    action: str = "punch",
) -> None:
    entry = {
        "at": datetime.now(timezone.utc).isoformat(),
        "employee_id": str(employee_id),
        "score": round(float(score), 4),
        "threshold": round(float(threshold), 4),
        "action": action,
    }
    key = _nearmiss_key(tenant_id)
    try:
        client = _redis()
        client.lpush(key, json.dumps(entry))
        client.ltrim(key, 0, 99)
        client.expire(key, 7 * 86_400)
    except RedisError as exc:
        logger.warning("Redis unavailable for face near-miss log: %s", exc)


def list_near_misses(*, tenant_id: UUID, limit: int = 50) -> list[dict[str, Any]]:
    key = _nearmiss_key(tenant_id)
    try:
        raw_rows = _redis().lrange(key, 0, max(0, limit - 1))
    except RedisError as exc:
        logger.warning("Redis unavailable for face near-miss list: %s", exc)
        return []
    out: list[dict[str, Any]] = []
    for raw in raw_rows or []:
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            out.append(data)
    return out


def bump_match_fail_streak(*, tenant_id: UUID, employee_id: UUID) -> int:
    key = _failstreak_key(tenant_id, employee_id)
    try:
        count = int(_redis().incr(key))
        _redis().expire(key, 7 * 86_400)
        return count
    except RedisError:
        return 0


def clear_match_fail_streak(*, tenant_id: UUID, employee_id: UUID) -> None:
    try:
        _redis().delete(_failstreak_key(tenant_id, employee_id))
    except RedisError:
        pass
