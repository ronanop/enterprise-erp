"""ESS employee profile selfie storage — isolated from feed/docs.

Keys: ``hr/ess/profile-photos/...`` (MinIO) or ``var/ess-profile-photos/`` (local).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from pathlib import Path

from core import object_storage
from core.exceptions import AppException, NotFoundException
from shared.upload_safety import UnsafeUploadError, sanitize_filename, validate_upload

PHOTO_LOCAL_PREFIX = "ess-profile-photo:"
SOCIAL_LOCAL_PREFIX = "ess-social-photo:"
MAX_PHOTO_BYTES = 5 * 1024 * 1024
IMAGE_EXTENSIONS = frozenset({".jpg", ".jpeg", ".png", ".webp"})

UPLOAD_ROOT = Path(__file__).resolve().parents[3] / "var" / "ess-profile-photos"
SOCIAL_UPLOAD_ROOT = Path(__file__).resolve().parents[3] / "var" / "ess-social-photos"


@dataclass(frozen=True)
class ProfilePhotoDownload:
    filename: str
    media_type: str
    path: str | None = None
    content: bytes | None = None


def guess_media_type(file_name: str) -> str:
    ext = Path(file_name).suffix.lower()
    return {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
    }.get(ext, "image/jpeg")


def save_profile_photo_bytes(
    *,
    company_id: uuid.UUID,
    employee_id: uuid.UUID,
    file_name: str,
    raw: bytes,
) -> tuple[str, str, int]:
    try:
        safe_name, media_type = validate_upload(
            file_name=file_name,
            content_type=None,
            raw=raw,
            max_bytes=MAX_PHOTO_BYTES,
            allowed_extensions=IMAGE_EXTENSIONS,
        )
    except UnsafeUploadError as exc:
        raise AppException(str(exc)) from exc

    stored_name = f"{uuid.uuid4()}_{sanitize_filename(safe_name, max_length=180)}"
    rel = f"{company_id}/{employee_id}/{stored_name}"
    content_type = media_type or guess_media_type(file_name)

    if object_storage.is_enabled():
        key = object_storage.module_key("hr", "ess", "profile-photos", rel)
        uri = object_storage.put_bytes(key, raw, content_type)
        return uri, content_type, len(raw)

    UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
    dest_dir = UPLOAD_ROOT / str(company_id) / str(employee_id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / stored_name
    dest.write_bytes(raw)
    return f"{PHOTO_LOCAL_PREFIX}{rel}", content_type, len(raw)


def resolve_local_path(storage_uri: str) -> Path:
    if storage_uri.startswith(SOCIAL_LOCAL_PREFIX):
        prefix = SOCIAL_LOCAL_PREFIX
        root = SOCIAL_UPLOAD_ROOT
        label = "Social photo"
    elif storage_uri.startswith(PHOTO_LOCAL_PREFIX):
        prefix = PHOTO_LOCAL_PREFIX
        root = UPLOAD_ROOT
        label = "Profile photo"
    else:
        raise NotFoundException("Profile photo is not available for download")
    rel = storage_uri[len(prefix) :]
    if ".." in rel.replace("\\", "/"):
        raise NotFoundException(f"Invalid {label.lower()} storage path")
    full = (root / rel).resolve()
    root_resolved = root.resolve()
    try:
        full.relative_to(root_resolved)
    except ValueError as exc:
        raise NotFoundException(f"Invalid {label.lower()} storage path") from exc
    if not full.is_file():
        raise NotFoundException(f"{label} file not found on server")
    return full


def save_social_photo_bytes(
    *,
    company_id: uuid.UUID,
    employee_id: uuid.UUID,
    file_name: str,
    raw: bytes,
) -> tuple[str, str, int]:
    try:
        safe_name, media_type = validate_upload(
            file_name=file_name,
            content_type=None,
            raw=raw,
            max_bytes=MAX_PHOTO_BYTES,
            allowed_extensions=IMAGE_EXTENSIONS,
        )
    except UnsafeUploadError as exc:
        raise AppException(str(exc)) from exc

    stored_name = f"{uuid.uuid4()}_{sanitize_filename(safe_name, max_length=180)}"
    rel = f"{company_id}/{employee_id}/{stored_name}"
    content_type = media_type or guess_media_type(file_name)

    if object_storage.is_enabled():
        key = object_storage.module_key("hr", "ess", "social-photos", rel)
        uri = object_storage.put_bytes(key, raw, content_type)
        return uri, content_type, len(raw)

    SOCIAL_UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
    dest_dir = SOCIAL_UPLOAD_ROOT / str(company_id) / str(employee_id)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / stored_name
    dest.write_bytes(raw)
    return f"{SOCIAL_LOCAL_PREFIX}{rel}", content_type, len(raw)


def load_profile_photo_download(
    storage_uri: str, *, content_type: str | None = None
) -> ProfilePhotoDownload:
    filename = "profile-photo.jpg"
    media_type = content_type or "image/jpeg"
    if object_storage.is_object_uri(storage_uri):
        content = object_storage.get_bytes(storage_uri)
        stored_name = storage_uri.rsplit("/", 1)[-1]
        suffix = Path(stored_name).suffix
        if suffix:
            filename = f"profile-photo{suffix}"
            media_type = content_type or guess_media_type(filename)
        return ProfilePhotoDownload(
            filename=filename, media_type=media_type, content=content
        )

    path = resolve_local_path(storage_uri)
    suffix = path.suffix
    if suffix:
        filename = f"profile-photo{suffix}"
        media_type = content_type or guess_media_type(filename)
    return ProfilePhotoDownload(
        filename=filename, media_type=media_type, path=str(path)
    )
