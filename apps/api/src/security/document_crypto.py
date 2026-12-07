"""AES-256-GCM encryption for document / blob bytes at rest.

Wire format (version 1)::

    magic (8) | version (1) | key_id (1) | nonce (12) | ciphertext+tag

``magic`` = ``ERPDOC1\\0`` so legacy plaintext blobs still load unchanged.
"""

from __future__ import annotations

import hashlib
import os
from functools import lru_cache

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from core.config import settings

MAGIC = b"ERPDOC1\0"
VERSION = 1
NONCE_LEN = 12
_HEADER_LEN = len(MAGIC) + 1 + 1 + NONCE_LEN  # 22
_DEFAULT_PII_KEY = "change-me-in-production"
_SALT = b"erp-doc-aesgcm-v1"


def is_encrypted_blob(data: bytes | None) -> bool:
    return isinstance(data, bytes) and data.startswith(MAGIC)


def _resolve_passphrase() -> str:
    dedicated = (settings.document_encryption_key or "").strip()
    if dedicated:
        return dedicated
    pii = (settings.pii_encryption_key or "").strip()
    if pii:
        return pii
    raise RuntimeError(
        "DOCUMENT_ENCRYPTION_KEY (or PII_ENCRYPTION_KEY) is required for document encryption"
    )


@lru_cache(maxsize=1)
def _aesgcm_and_key_id() -> tuple[AESGCM, int]:
    raw = _resolve_passphrase()
    allow_legacy = os.environ.get("ALLOW_LEGACY_PII_KEY", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    if (
        not settings.is_development
        and raw == _DEFAULT_PII_KEY
        and not allow_legacy
        and not (settings.document_encryption_key or "").strip()
    ):
        raise RuntimeError(
            "DOCUMENT_ENCRYPTION_KEY must be set to a non-default value outside development "
            "(or set ALLOW_LEGACY_PII_KEY=true for migration)"
        )
    digest = hashlib.pbkdf2_hmac("sha256", raw.encode(), _SALT, 120_000, dklen=32)
    # key_id reserved for future rotation; currently always 1 for PBKDF2-derived key.
    return AESGCM(digest), 1


def reset_document_crypto_cache() -> None:
    _aesgcm_and_key_id.cache_clear()


def encrypt_bytes(plain: bytes | None) -> bytes | None:
    """Encrypt document bytes. Idempotent for already-wrapped blobs."""
    if plain is None:
        return None
    if not settings.document_encryption_enabled:
        return plain
    if is_encrypted_blob(plain):
        return plain
    aesgcm, key_id = _aesgcm_and_key_id()
    nonce = os.urandom(NONCE_LEN)
    ciphertext = aesgcm.encrypt(nonce, plain, None)
    return MAGIC + bytes([VERSION, key_id & 0xFF]) + nonce + ciphertext


def decrypt_bytes(data: bytes | None) -> bytes | None:
    """Decrypt ERPDOC1 blobs; pass through legacy plaintext unchanged."""
    if data is None:
        return None
    if not is_encrypted_blob(data):
        return data
    if len(data) < _HEADER_LEN + 16:
        raise ValueError("Truncated encrypted document")
    version = data[len(MAGIC)]
    if version != VERSION:
        raise ValueError(f"Unsupported document encryption version: {version}")
    # key_id at data[len(MAGIC)+1] reserved for multi-key unwrap later
    nonce = data[len(MAGIC) + 2 : len(MAGIC) + 2 + NONCE_LEN]
    ciphertext = data[len(MAGIC) + 2 + NONCE_LEN :]
    aesgcm, _ = _aesgcm_and_key_id()
    try:
        return aesgcm.decrypt(nonce, ciphertext, None)
    except Exception as exc:  # InvalidTag etc.
        raise ValueError("Unable to decrypt document blob") from exc
