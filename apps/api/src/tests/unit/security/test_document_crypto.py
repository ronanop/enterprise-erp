"""Document / blob AES-GCM encryption."""

from security.document_crypto import (
    MAGIC,
    decrypt_bytes,
    encrypt_bytes,
    is_encrypted_blob,
    reset_document_crypto_cache,
)


def setup_function() -> None:
    reset_document_crypto_cache()


def test_encrypt_decrypt_roundtrip() -> None:
    plain = b"%PDF-1.4 fake document bytes for Aadhaar scan"
    cipher = encrypt_bytes(plain)
    assert cipher is not None
    assert is_encrypted_blob(cipher)
    assert cipher.startswith(MAGIC)
    assert cipher != plain
    assert decrypt_bytes(cipher) == plain


def test_encrypt_is_idempotent() -> None:
    once = encrypt_bytes(b"photo-bytes")
    twice = encrypt_bytes(once)
    assert once == twice
    assert decrypt_bytes(twice) == b"photo-bytes"


def test_legacy_plaintext_passes_through() -> None:
    legacy = b"\xff\xd8\xff jpeg-legacy-unencrypted"
    assert not is_encrypted_blob(legacy)
    assert decrypt_bytes(legacy) == legacy


def test_disabled_skips_encryption(monkeypatch) -> None:
    from core.config import settings

    monkeypatch.setattr(settings, "document_encryption_enabled", False)
    reset_document_crypto_cache()
    plain = b"leave-plain"
    assert encrypt_bytes(plain) == plain
