"""Server-side upload hardening (VAPT: stored XSS via HTML/SVG attachments)."""

from __future__ import annotations

import re
from pathlib import Path

# Active web content that executes under blob: / same-origin preview.
BLOCKED_EXTENSIONS = frozenset(
    {
        ".html",
        ".htm",
        ".xhtml",
        ".shtml",
        ".svg",
        ".svgz",
        ".js",
        ".mjs",
        ".jsx",
        ".ts",
        ".tsx",
        ".css",
        ".xml",
        ".xsl",
        ".xslt",
        ".hta",
        ".htaccess",
        ".php",
        ".phtml",
        ".asp",
        ".aspx",
        ".jsp",
        ".cgi",
        ".exe",
        ".bat",
        ".cmd",
        ".ps1",
        ".vbs",
        ".wsf",
        ".jar",
        ".war",
    }
)

# Outlook Save As exports used for vendor / OEM quotations:
# .msg (ANSI + Unicode / Outlook.File.msg.15), .eml, .oft, .txt, .htm/.html, .mht/.mhtml.
OUTLOOK_MAIL_EXPORT_EXTENSIONS = frozenset(
    {".msg", ".eml", ".oft", ".txt", ".htm", ".html", ".mht", ".mhtml"}
)
OUTLOOK_MAIL_EXPORT_HINT = (
    "Vendor quotation must be an Outlook Save As export "
    "(.msg, .eml, .oft, .txt, .htm, .mht)."
)
# Explorer Type "Outlook.File.msg.15" (Unicode MSG) often appears as name.msg.15.
_MSG_VERSIONED_SUFFIX_RE = re.compile(r"\.msg(?:\.\d+)?$", re.IGNORECASE)
_OUTLOOK_HTML_EXTENSIONS = frozenset({".htm", ".html", ".mht", ".mhtml"})
_OUTLOOK_OLE_EXTENSIONS = frozenset({".msg", ".oft"})

# Business documents + images commonly used in CRM / procurement.
# Archives excluded by default (VAPT: uninspected archive / malware surface).
ALLOWED_EXTENSIONS = frozenset(
    {
        ".pdf",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".tif",
        ".tiff",
        ".bmp",
        ".txt",
        ".csv",
        ".doc",
        ".docx",
        ".xls",
        ".xlsx",
        ".ppt",
        ".pptx",
        ".odt",
        ".ods",
        ".odp",
        ".rtf",
        ".msg",
        ".eml",
    }
)

_OLE_CFB_MAGIC = b"\xd0\xcf\x11\xe0"  # Compound File Binary (.msg)

# Never serve uploads inline — force download (VAPT stored XSS via attachments).
INLINE_SAFE_EXTENSIONS = frozenset()

BLOCKED_CONTENT_TYPES = frozenset(
    {
        "text/html",
        "application/xhtml+xml",
        "image/svg+xml",
        "text/javascript",
        "application/javascript",
        "application/x-javascript",
        "text/css",
        "application/xml",
        "text/xml",
    }
)

_SAFE_NAME_RE = re.compile(r"[^\w.\-()+ ]+", re.UNICODE)
_MULTI_DOT_RE = re.compile(r"\.{2,}")

DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024
DEFAULT_MAX_ATTACHMENTS_PER_ENTITY = 50
# Procurement PO commercial pack (Customer PO, Vendor Quote, and other SCM files).
PO_MAX_ATTACHMENTS = 20


class UnsafeUploadError(ValueError):
    """Raised when an upload fails extension, MIME, or content checks."""


def sanitize_filename(file_name: str, *, max_length: int = 180) -> str:
    """Strip path segments and dangerous characters from an upload name."""
    base = Path((file_name or "").strip().replace("\\", "/")).name
    cleaned = _SAFE_NAME_RE.sub("_", base).strip(" ._")
    cleaned = _MULTI_DOT_RE.sub(".", cleaned)
    if not cleaned:
        cleaned = "document"
    return cleaned[:max_length]


def file_extension(file_name: str) -> str:
    safe = sanitize_filename(file_name).lower()
    # Outlook Unicode MSG ProgID style: report.msg.15 → treat as .msg
    if _MSG_VERSIONED_SUFFIX_RE.search(safe):
        return ".msg"
    return Path(safe).suffix.lower()


def is_inline_safe(file_name: str, content_type: str | None = None) -> bool:
    ext = file_extension(file_name)
    if ext not in INLINE_SAFE_EXTENSIONS:
        return False
    media = (content_type or "").split(";")[0].strip().lower()
    if media in BLOCKED_CONTENT_TYPES:
        return False
    return True


def _looks_like_html_or_svg(raw: bytes) -> bool:
    head = raw[:4096].lstrip().lower()
    if not head:
        return False
    markers = (
        b"<!doctype html",
        b"<html",
        b"<svg",
        b"<script",
        b"<?xml",
    )
    return any(head.startswith(m) or m in head[:512] for m in markers)


def _looks_like_ole_cfb(raw: bytes) -> bool:
    if raw.startswith(_OLE_CFB_MAGIC):
        return True
    return _OLE_CFB_MAGIC in raw[:16]


def _looks_like_eml(raw: bytes) -> bool:
    head = raw[:8192].lstrip().lower()
    if head.startswith(b"\xef\xbb\xbf"):
        head = head[3:]
    markers = (
        b"from:",
        b"to:",
        b"subject:",
        b"date:",
        b"received:",
        b"mime-version:",
        b"content-type:",
        b"message-id:",
        b"x-mimeole:",
        b"x-ms-",
        b"x-microsoft-",
        b"return-path:",
        b"delivered-to:",
    )
    sample = head[:4096]
    return any(marker in sample for marker in markers)


def _looks_like_mhtml(raw: bytes) -> bool:
    head = raw[:8192].lstrip().lower()
    return b"multipart/related" in head or b"content-location:" in head or _looks_like_eml(raw)


def _looks_like_outlook_mail_export(ext: str, raw: bytes) -> bool:
    """Lightweight content check for Outlook Save As exports."""
    if ext in _OUTLOOK_OLE_EXTENSIONS:
        # Classic / Unicode .msg and .oft are OLE Compound File Binary.
        return _looks_like_ole_cfb(raw)
    if ext == ".eml":
        return _looks_like_eml(raw)
    if ext == ".txt":
        # Text Only Save As — accept any non-empty payload.
        return len(raw) > 0
    if ext in {".htm", ".html"}:
        return _looks_like_html_or_svg(raw) or b"<html" in raw[:4096].lower()
    if ext in {".mht", ".mhtml"}:
        return _looks_like_mhtml(raw)
    return False


def _default_outlook_content_type(ext: str, media: str | None) -> str | None:
    if media and media not in {"application/octet-stream", "binary/octet-stream"}:
        return media
    if ext in _OUTLOOK_OLE_EXTENSIONS:
        return "application/vnd.ms-outlook"
    if ext == ".eml":
        return "message/rfc822"
    if ext in {".htm", ".html"}:
        return "text/html"
    if ext in {".mht", ".mhtml"}:
        return "multipart/related"
    if ext == ".txt":
        return "text/plain"
    return media


def validate_upload(
    *,
    file_name: str,
    content_type: str | None,
    raw: bytes | None = None,
    max_bytes: int = DEFAULT_MAX_UPLOAD_BYTES,
    allowed_extensions: frozenset[str] | None = None,
    skip_antivirus: bool = False,
) -> tuple[str, str | None]:
    """Validate upload metadata/bytes. Returns (safe_name, normalized_content_type)."""
    safe_name = sanitize_filename(file_name)
    ext = file_extension(safe_name)
    allowed = allowed_extensions if allowed_extensions is not None else ALLOWED_EXTENSIONS
    outlook_only = allowed == OUTLOOK_MAIL_EXPORT_EXTENSIONS

    if not ext:
        raise UnsafeUploadError("Uploaded file must include a valid extension")
    # Vendor/OEM Outlook HTML/MHT saves are intentionally allowed (still force-download).
    if ext in BLOCKED_EXTENSIONS and not (outlook_only and ext in allowed):
        raise UnsafeUploadError(
            f"File type '{ext}' is not allowed. Upload documents or images only."
        )
    if ext not in allowed:
        if outlook_only:
            raise UnsafeUploadError(OUTLOOK_MAIL_EXPORT_HINT)
        raise UnsafeUploadError(
            f"File type '{ext}' is not allowed. Allowed types include PDF, Office, and images."
        )

    media = (content_type or "").split(";")[0].strip().lower() or None
    if media and media in BLOCKED_CONTENT_TYPES:
        if not (outlook_only and ext in _OUTLOOK_HTML_EXTENSIONS):
            raise UnsafeUploadError(f"Content type '{media}' is not allowed")

    if raw is not None:
        if len(raw) <= 0:
            raise UnsafeUploadError("Uploaded file is empty")
        if len(raw) > max_bytes:
            raise UnsafeUploadError(
                f"Uploaded file exceeds the maximum size of {max_bytes // (1024 * 1024)} MB"
            )
        # .eml / Outlook HTML saves embed markup — do not treat as blocked HTML upload.
        if not outlook_only and _looks_like_html_or_svg(raw):
            raise UnsafeUploadError(
                "File content looks like HTML/SVG and cannot be uploaded"
            )
        if outlook_only and not _looks_like_outlook_mail_export(ext, raw):
            raise UnsafeUploadError(
                "File content does not look like an Outlook Save As export "
                "(.msg/.eml/.oft/.txt/.htm/.mht)."
            )
        # Antivirus (ClamAV) — VAPT 7.1.25
        # System-generated Excel-import stubs skip the scan (ClamAV timeouts hang bulk import).
        if not skip_antivirus:
            try:
                from shared.antivirus import (
                    AntivirusUnavailableError,
                    MalwareDetectedError,
                    scan_bytes,
                )

                scan_bytes(raw)
            except MalwareDetectedError as exc:
                raise UnsafeUploadError(str(exc)) from exc
            except AntivirusUnavailableError as exc:
                raise UnsafeUploadError(str(exc)) from exc

    if outlook_only:
        media = _default_outlook_content_type(ext, media)

    return safe_name, media


def content_disposition_type(file_name: str, content_type: str | None = None) -> str:
    # Always force download — never inline-render user uploads (VAPT XSS).
    _ = file_name, content_type
    return "attachment"
