"""Active pose challenge + dual-frame motion liveness for ESS face capture.

Uses YuNet landmarks (eyes/nose) — no separate anti-spoof model required.
Fail-closed: missing face / wrong pose / static frames raise ValueError.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import numpy as np

from core.config import settings
from modules.ess.face_match import FaceNotDetectedError, _load_engines
from modules.ess.face_utils import fingerprints_match, image_fingerprint

PoseInstruction = Literal["look_left", "look_right", "look_straight", "look_up"]

POSE_INSTRUCTIONS: tuple[PoseInstruction, ...] = (
    "look_left",
    "look_right",
    "look_straight",
    "look_up",
)

POSE_COPY: dict[PoseInstruction, str] = {
    "look_left": "Turn your face toward your LEFT shoulder, then capture",
    "look_right": "Turn your face toward your RIGHT shoulder, then capture",
    "look_straight": "Look straight at the camera, face centered, then capture",
    "look_up": "Tilt your chin slightly UP, then capture",
}


@dataclass(frozen=True)
class FaceGeometry:
    cx: float
    cy: float
    w: float
    h: float
    yaw: float
    pitch: float
    score: float
    img_w: int
    img_h: int


@dataclass(frozen=True)
class LivenessResult:
    instruction: PoseInstruction
    yaw: float
    pitch: float
    center_delta: float
    frame_hamming: int
    primary_fingerprint: str
    secondary_fingerprint: str


def _decode_bgr(raw: bytes):
    from modules.ess.face_match import _decode_image_bgr

    return _decode_image_bgr(raw)


def _geometry_from_face(face, *, img_w: int, img_h: int) -> FaceGeometry | None:
    """YuNet row: x,y,w,h, re_x,re_y, le_x,le_y, nose_x,nose_y, rm, lm, score."""
    try:
        arr = [float(v) for v in face]
    except (TypeError, ValueError):
        return None
    if len(arr) < 15:
        return None
    x, y, fw, fh = arr[0], arr[1], arr[2], arr[3]
    if fw <= 1 or fh <= 1:
        return None
    re_x, re_y = arr[4], arr[5]
    le_x, le_y = arr[6], arr[7]
    nose_x, nose_y = arr[8], arr[9]
    score = arr[-1]
    eye_mid_x = (re_x + le_x) / 2.0
    eye_mid_y = (re_y + le_y) / 2.0
    half_w = max(fw / 2.0, 1.0)
    half_h = max(fh / 2.0, 1.0)
    yaw = (nose_x - eye_mid_x) / half_w
    pitch = (eye_mid_y - nose_y) / half_h  # positive ≈ chin up / nose higher
    return FaceGeometry(
        cx=x + fw / 2.0,
        cy=y + fh / 2.0,
        w=fw,
        h=fh,
        yaw=float(yaw),
        pitch=float(pitch),
        score=float(score),
        img_w=img_w,
        img_h=img_h,
    )


def detect_face_geometry(raw: bytes) -> FaceGeometry:
    """Largest detectable face geometry (orig + mirrored views)."""
    import cv2

    from modules.ess.face_match import _detect_faces_on, _resize_for_detect

    detector, _recognizer = _load_engines()
    original = _decode_bgr(raw)
    try:
        detector.setScoreThreshold(0.45)
    except Exception:  # noqa: BLE001
        pass

    best: FaceGeometry | None = None
    best_area = -1.0
    for view in (original, cv2.flip(original, 1)):
        scaled, _scale = _resize_for_detect(view)
        faces = _detect_faces_on(detector, scaled)
        if faces is None:
            continue
        sh, sw = scaled.shape[:2]
        for face in faces:
            geo = _geometry_from_face(face, img_w=sw, img_h=sh)
            if geo is None:
                continue
            area = geo.w * geo.h
            if area > best_area:
                best_area = area
                best = geo
    if best is None:
        raise FaceNotDetectedError("No face detected for liveness. Center your face and retry.")
    return best


def pose_matches(
    instruction: PoseInstruction,
    geo: FaceGeometry,
    *,
    yaw_threshold: float | None = None,
    pitch_threshold: float | None = None,
) -> bool:
    yaw_thr = float(
        yaw_threshold
        if yaw_threshold is not None
        else (getattr(settings, "ess_face_pose_yaw_threshold", 0.10) or 0.10)
    )
    pitch_thr = float(
        pitch_threshold
        if pitch_threshold is not None
        else (getattr(settings, "ess_face_pose_pitch_threshold", 0.08) or 0.08)
    )
    straight_max = max(0.04, yaw_thr * 0.55)

    if instruction == "look_left":
        return geo.yaw <= -yaw_thr
    if instruction == "look_right":
        return geo.yaw >= yaw_thr
    if instruction == "look_up":
        return geo.pitch >= pitch_thr
    # look_straight
    return abs(geo.yaw) <= straight_max


def _fingerprint_bytes(raw: bytes) -> str:
    import base64

    return image_fingerprint(base64.b64encode(raw).decode("ascii"))


def _hamming_hex(a: str, b: str) -> int:
    try:
        return (int(a, 16) ^ int(b, 16)).bit_count()
    except ValueError:
        return 64


def verify_capture_liveness(
    *,
    instruction: PoseInstruction,
    primary_bytes: bytes,
    secondary_bytes: bytes,
    motion_min_hamming: int | None = None,
    motion_min_center_delta: float | None = None,
    pose_yaw_threshold: float | None = None,
    pose_pitch_threshold: float | None = None,
) -> LivenessResult:
    """Validate pose on primary frame + motion between primary/secondary.

    ``secondary`` should be captured ~300–700ms before ``primary`` from the
    same live camera session (not a duplicate file upload).
    """
    if not primary_bytes or not secondary_bytes:
        raise ValueError("Two live camera frames are required for face capture")
    if primary_bytes == secondary_bytes:
        raise ValueError(
            "Liveness failed: both frames are identical. Keep the camera open and move slightly."
        )

    primary_fp = _fingerprint_bytes(primary_bytes)
    secondary_fp = _fingerprint_bytes(secondary_bytes)
    hamming = _hamming_hex(primary_fp, secondary_fp)
    min_hamming = int(
        motion_min_hamming
        if motion_min_hamming is not None
        else (getattr(settings, "ess_face_motion_min_hamming", 4) or 4)
    )
    if hamming < min_hamming:
        raise ValueError(
            "Liveness failed: frames look static (possible photo-of-photo). "
            "Move slightly, then capture again."
        )
    if hamming > 48:
        raise ValueError(
            "Liveness failed: the two frames do not look like the same capture session."
        )

    primary_geo = detect_face_geometry(primary_bytes)
    secondary_geo = detect_face_geometry(secondary_bytes)

    if not pose_matches(
        instruction,
        primary_geo,
        yaw_threshold=pose_yaw_threshold,
        pitch_threshold=pose_pitch_threshold,
    ):
        hint = POSE_COPY.get(instruction, "Follow the on-screen pose instruction")
        raise ValueError(f"Pose check failed. {hint}.")

    # Normalized face-center movement across frames.
    denom_x = max(float(primary_geo.img_w), 1.0)
    denom_y = max(float(primary_geo.img_h), 1.0)
    dx = abs(primary_geo.cx / denom_x - secondary_geo.cx / max(float(secondary_geo.img_w), 1.0))
    dy = abs(primary_geo.cy / denom_y - secondary_geo.cy / max(float(secondary_geo.img_h), 1.0))
    center_delta = float(np.hypot(dx, dy))
    min_delta = float(
        motion_min_center_delta
        if motion_min_center_delta is not None
        else (getattr(settings, "ess_face_motion_min_center_delta", 0.018) or 0.018)
    )

    # Pose challenges already force head movement; straight needs clearer motion.
    required_delta = min_delta * (0.55 if instruction != "look_straight" else 1.0)
    if center_delta < required_delta and hamming < max(min_hamming + 6, 10):
        raise ValueError(
            "Liveness failed: not enough natural motion between frames. "
            "Hold the phone steady, blink or shift slightly, then capture."
        )

    return LivenessResult(
        instruction=instruction,
        yaw=primary_geo.yaw,
        pitch=primary_geo.pitch,
        center_delta=center_delta,
        frame_hamming=hamming,
        primary_fingerprint=primary_fp,
        secondary_fingerprint=secondary_fp,
    )


def is_near_enrolled_fingerprint(
    enrolled_fp: str | None,
    probe_fp: str,
    *,
    max_hamming: int | None = None,
) -> bool:
    if not enrolled_fp or not probe_fp:
        return False
    max_h = int(
        max_hamming
        if max_hamming is not None
        else (getattr(settings, "ess_face_enrolled_fp_max_hamming", 10) or 10)
    )
    return fingerprints_match(enrolled_fp, probe_fp, max_hamming=max_h)


def parse_instruction(raw: str | None) -> PoseInstruction:
    value = (raw or "").strip().lower()
    if value in POSE_INSTRUCTIONS:
        return value  # type: ignore[return-value]
    raise ValueError("Invalid face pose instruction")
