"""Tenant-overridable ESS face security / accuracy settings.

Resolution order: tenant DB row → env/core.config defaults.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import settings
from modules.hr.models.ess_face_settings import HrEssFaceSettings


@dataclass(frozen=True)
class FaceRuntimeSettings:
    capture_security: bool = False
    match_threshold: float = 0.40
    challenge_ttl_seconds: int = 90
    replay_ttl_seconds: int = 86_400
    min_live_probes: int = 0
    pose_yaw_threshold: float = 0.05
    pose_pitch_threshold: float = 0.04
    motion_min_center_delta: float = 0.008
    motion_min_hamming: int = 2
    enrolled_fp_max_hamming: int = 10
    strict_quality_gate: bool = True
    max_templates: int = 3
    near_miss_floor: float = 0.30
    reenroll_fail_streak: int = 3
    recent_punch_fp_max_hamming: int = 8


FIELD_META: list[dict[str, Any]] = [
    {
        "key": "capture_security",
        "label": "Capture security",
        "type": "bool",
        "help": "Optional pose/liveness challenge. Off = reliable enroll + attendance match flow.",
    },
    {
        "key": "match_threshold",
        "label": "Face match threshold",
        "type": "float",
        "min": 0.10,
        "max": 0.99,
        "step": 0.01,
        "help": "Accept attendance when capture matches enrolled selfie at or above this (0.40 = 40% AuraFace).",
    },
    {
        "key": "challenge_ttl_seconds",
        "label": "Challenge TTL (seconds)",
        "type": "int",
        "min": 30,
        "max": 600,
        "help": "How long a capture challenge stays valid.",
    },
    {
        "key": "replay_ttl_seconds",
        "label": "Replay block TTL (seconds)",
        "type": "int",
        "min": 300,
        "max": 604_800,
        "help": "Block reused selfie fingerprints for this long.",
    },
    {
        "key": "min_live_probes",
        "label": "Min live camera probes",
        "type": "int",
        "min": 0,
        "max": 10,
        "help": "Advisory face-check stamps required before submit (session binding).",
    },
    {
        "key": "pose_yaw_threshold",
        "label": "Pose yaw threshold",
        "type": "float",
        "min": 0.02,
        "max": 0.5,
        "step": 0.01,
        "help": "How far left/right the face must turn for look_left / look_right.",
    },
    {
        "key": "pose_pitch_threshold",
        "label": "Pose pitch threshold",
        "type": "float",
        "min": 0.02,
        "max": 0.5,
        "step": 0.01,
        "help": "Chin-up amount for look_up challenges.",
    },
    {
        "key": "motion_min_center_delta",
        "label": "Motion center delta",
        "type": "float",
        "min": 0.001,
        "max": 0.2,
        "step": 0.001,
        "help": "Min face-center movement between the two live frames.",
    },
    {
        "key": "motion_min_hamming",
        "label": "Motion min Hamming",
        "type": "int",
        "min": 1,
        "max": 32,
        "help": "Min aHash distance between the two live frames.",
    },
    {
        "key": "enrolled_fp_max_hamming",
        "label": "Enrolled photo replay Hamming",
        "type": "int",
        "min": 0,
        "max": 32,
        "help": "Reject punch selfies this close to the saved profile photo file.",
    },
    {
        "key": "strict_quality_gate",
        "label": "Strict quality gate",
        "type": "bool",
        "help": "Require clear, large, centered face on enroll and punch (same as green ring).",
    },
    {
        "key": "max_templates",
        "label": "Max face templates",
        "type": "int",
        "min": 1,
        "max": 5,
        "help": "Store up to N embeddings per employee; punch matches the best template.",
    },
    {
        "key": "near_miss_floor",
        "label": "Near-miss floor",
        "type": "float",
        "min": 0.0,
        "max": 0.99,
        "step": 0.01,
        "help": "Log scores ≥ floor and < match threshold for tuning (admin near-miss list).",
    },
    {
        "key": "reenroll_fail_streak",
        "label": "Re-enroll fail streak",
        "type": "int",
        "min": 1,
        "max": 20,
        "help": "After this many consecutive match fails, prompt the employee to re-upload selfie.",
    },
    {
        "key": "recent_punch_fp_max_hamming",
        "label": "Recent punch replay Hamming",
        "type": "int",
        "min": 0,
        "max": 32,
        "help": "Reject selfies matching recent check-in/out hashes.",
    },
]


def _env_defaults() -> FaceRuntimeSettings:
    return FaceRuntimeSettings(
        capture_security=bool(getattr(settings, "ess_face_capture_security", False)),
        match_threshold=float(getattr(settings, "ess_face_match_threshold", 0.40) or 0.40),
        challenge_ttl_seconds=int(
            getattr(settings, "ess_face_challenge_ttl_seconds", 90) or 90
        ),
        replay_ttl_seconds=int(
            getattr(settings, "ess_face_replay_ttl_seconds", 86_400) or 86_400
        ),
        min_live_probes=int(getattr(settings, "ess_face_min_live_probes", 0) or 0),
        pose_yaw_threshold=float(
            getattr(settings, "ess_face_pose_yaw_threshold", 0.05) or 0.05
        ),
        pose_pitch_threshold=float(
            getattr(settings, "ess_face_pose_pitch_threshold", 0.04) or 0.04
        ),
        motion_min_center_delta=float(
            getattr(settings, "ess_face_motion_min_center_delta", 0.008) or 0.008
        ),
        motion_min_hamming=int(getattr(settings, "ess_face_motion_min_hamming", 2) or 2),
        enrolled_fp_max_hamming=int(
            getattr(settings, "ess_face_enrolled_fp_max_hamming", 10) or 10
        ),
        strict_quality_gate=True,
        max_templates=3,
        near_miss_floor=0.30,
        reenroll_fail_streak=3,
        recent_punch_fp_max_hamming=8,
    )


def _clamp(values: dict[str, Any]) -> dict[str, Any]:
    out = dict(values)
    meta_by_key = {m["key"]: m for m in FIELD_META}
    for key, meta in meta_by_key.items():
        if key not in out:
            continue
        raw = out[key]
        if meta["type"] == "bool":
            out[key] = bool(raw)
            continue
        try:
            num = float(raw) if meta["type"] == "float" else int(float(raw))
        except (TypeError, ValueError):
            continue
        lo = meta.get("min")
        hi = meta.get("max")
        if lo is not None:
            num = max(lo, num)
        if hi is not None:
            num = min(hi, num)
        out[key] = float(num) if meta["type"] == "float" else int(num)
    return out


def defaults_dict() -> dict[str, Any]:
    return asdict(_env_defaults())


def resolve_face_settings(db: Session | None, tenant_id: UUID | None) -> FaceRuntimeSettings:
    base = defaults_dict()
    if db is not None and tenant_id is not None:
        row = db.scalar(
            select(HrEssFaceSettings).where(
                HrEssFaceSettings.tenant_id == tenant_id,
                HrEssFaceSettings.is_deleted.is_(False),
            )
        )
        if row is not None and isinstance(row.settings_json, dict):
            merged = {**base, **row.settings_json}
            base = _clamp(merged)
    # Store-review always disables capture security regardless of tenant override.
    if getattr(settings, "ess_store_review_mode", False):
        base["capture_security"] = False
    return FaceRuntimeSettings(**{k: base[k] for k in asdict(_env_defaults())})


def get_or_create_row(db: Session, tenant_id: UUID, *, actor_user_id: UUID | None):
    row = db.scalar(
        select(HrEssFaceSettings).where(
            HrEssFaceSettings.tenant_id == tenant_id,
            HrEssFaceSettings.is_deleted.is_(False),
        )
    )
    if row is not None:
        return row
    now = datetime.now(timezone.utc)
    row = HrEssFaceSettings(
        id=uuid4(),
        tenant_id=tenant_id,
        settings_json={},
        created_at=now,
        updated_at=now,
        created_by=actor_user_id,
        updated_by=actor_user_id,
        version=1,
        is_deleted=False,
    )
    db.add(row)
    db.flush()
    return row


def upsert_face_settings(
    db: Session,
    *,
    tenant_id: UUID,
    patch: dict[str, Any],
    actor_user_id: UUID | None,
) -> FaceRuntimeSettings:
    allowed = {m["key"] for m in FIELD_META}
    cleaned = {k: v for k, v in patch.items() if k in allowed}
    cleaned = _clamp(cleaned)
    row = get_or_create_row(db, tenant_id, actor_user_id=actor_user_id)
    current = dict(row.settings_json or {})
    current.update(cleaned)
    row.settings_json = _clamp(current)
    row.updated_at = datetime.now(timezone.utc)
    row.updated_by = actor_user_id
    row.version = int(row.version or 1) + 1
    db.flush()
    return resolve_face_settings(db, tenant_id)


def admin_face_settings_payload(db: Session, tenant_id: UUID) -> dict[str, Any]:
    effective = resolve_face_settings(db, tenant_id)
    row = db.scalar(
        select(HrEssFaceSettings).where(
            HrEssFaceSettings.tenant_id == tenant_id,
            HrEssFaceSettings.is_deleted.is_(False),
        )
    )
    overrides = dict(row.settings_json) if row and isinstance(row.settings_json, dict) else {}
    return {
        "effective": asdict(effective),
        "overrides": overrides,
        "defaults": defaults_dict(),
        "fields": FIELD_META,
        "updated_at": row.updated_at.isoformat() if row and row.updated_at else None,
    }
