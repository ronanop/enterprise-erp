"""Tests for ESS employee document storage helpers."""

import uuid
from pathlib import Path

import pytest

from core.exceptions import AppException, NotFoundException
from modules.ess.employee_document_storage import (
    load_document_download,
    resolve_document_path,
    save_employee_document_bytes,
)
from security.document_crypto import MAGIC, is_encrypted_blob, reset_document_crypto_cache


@pytest.fixture(autouse=True)
def _crypto_and_local_blob(tmp_path, monkeypatch):
    import core.blob_store as blob_store
    import modules.ess.employee_document_storage as storage

    reset_document_crypto_cache()
    monkeypatch.setattr(storage, "UPLOAD_ROOT", tmp_path / "ess-legacy")
    monkeypatch.setattr(blob_store, "_VAR_ROOT", tmp_path / "blobs")
    monkeypatch.setattr("core.object_storage.is_enabled", lambda: False)
    yield
    reset_document_crypto_cache()


def test_save_and_load_roundtrip_encrypted():
    cid = uuid.uuid4()
    eid = uuid.uuid4()
    uri = save_employee_document_bytes(
        company_id=cid,
        employee_id=eid,
        file_name="passport.pdf",
        raw=b"%PDF-1.4 test",
    )
    assert uri.startswith("file:")
    # On-disk ciphertext
    import core.blob_store as blob_store

    rel = uri[len(blob_store.FILE_URI_PREFIX) :].lstrip("/")
    on_disk = (blob_store._VAR_ROOT / rel).read_bytes()
    assert is_encrypted_blob(on_disk)
    assert on_disk.startswith(MAGIC)
    assert b"%PDF-1.4 test" not in on_disk

    dl = load_document_download(uri, "passport.pdf")
    assert dl.content == b"%PDF-1.4 test"
    assert dl.media_type == "application/pdf"


def test_rejects_oversized_file(monkeypatch):
    import modules.ess.employee_document_storage as storage

    monkeypatch.setattr(storage, "MAX_UPLOAD_BYTES", 10)
    with pytest.raises(AppException):
        save_employee_document_bytes(
            company_id=uuid.uuid4(),
            employee_id=uuid.uuid4(),
            file_name="big.pdf",
            raw=b"x" * 20,
        )


def test_resolve_unknown_uri_raises():
    with pytest.raises(NotFoundException):
        resolve_document_path("https://example.com/file.pdf")


def test_legacy_ess_doc_path_decrypts_if_wrapped(tmp_path, monkeypatch):
    import modules.ess.employee_document_storage as storage
    from security.document_crypto import encrypt_bytes

    monkeypatch.setattr(storage, "UPLOAD_ROOT", tmp_path)
    rel = Path("co") / "emp" / "old.pdf"
    full = tmp_path / rel
    full.parent.mkdir(parents=True)
    full.write_bytes(encrypt_bytes(b"legacy-wrapped") or b"")
    uri = f"{storage.ESS_DOC_PREFIX}{rel.as_posix()}"
    dl = load_document_download(uri, "old.pdf")
    assert dl.content == b"legacy-wrapped"
