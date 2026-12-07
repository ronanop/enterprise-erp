"""blob_store encrypts on write and decrypts on read (local file backend)."""

from pathlib import Path

import pytest

from core import blob_store
from security.document_crypto import MAGIC, is_encrypted_blob, reset_document_crypto_cache


@pytest.fixture(autouse=True)
def _reset_crypto(monkeypatch, tmp_path: Path):
    reset_document_crypto_cache()
    monkeypatch.setattr(blob_store, "_VAR_ROOT", tmp_path)
    monkeypatch.setattr("core.object_storage.is_enabled", lambda: False)
    yield
    reset_document_crypto_cache()


def test_store_and_load_roundtrip_encrypted():
    uri = blob_store.store_bytes(
        module="hr",
        category="docs",
        owner_id="emp-1",
        file_name="aadhaar.pdf",
        data=b"%PDF-fake-aadhaar",
        content_type="application/pdf",
    )
    assert uri.startswith("file:")
    # On-disk bytes must be ciphertext
    rel = uri[len(blob_store.FILE_URI_PREFIX) :].lstrip("/")
    on_disk = (blob_store._VAR_ROOT / rel).read_bytes()
    assert is_encrypted_blob(on_disk)
    assert on_disk.startswith(MAGIC)
    assert b"%PDF-fake-aadhaar" not in on_disk

    plain, name = blob_store.load_bytes(uri)
    assert plain == b"%PDF-fake-aadhaar"
    assert "aadhaar" in name


def test_load_legacy_plaintext_file(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(blob_store, "_VAR_ROOT", tmp_path)
    dest = tmp_path / "hr" / "docs" / "emp-1"
    dest.mkdir(parents=True)
    legacy = dest / "old.pdf"
    legacy.write_bytes(b"legacy-plain-pdf")
    plain, _ = blob_store.load_bytes(f"file:hr/docs/emp-1/old.pdf")
    assert plain == b"legacy-plain-pdf"
