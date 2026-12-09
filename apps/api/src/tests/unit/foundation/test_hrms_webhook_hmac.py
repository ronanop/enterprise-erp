"""HMAC + contract helpers for HRMS inbound webhooks."""

from __future__ import annotations

import hashlib
import hmac
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from core.exceptions import AppException, UnauthorizedException
from modules.foundation.hrms_contract import (
    EVENT_ATTENDANCE_PUNCH,
    EVENT_LEAVE_STATUS,
    WEBHOOK_EVENT_TYPES,
    canonicalize_event_type,
)
from modules.foundation.service.hrms_webhook_service import HrmsWebhookService


def test_webhook_event_types_include_frozen_names() -> None:
    assert EVENT_ATTENDANCE_PUNCH in WEBHOOK_EVENT_TYPES
    assert EVENT_LEAVE_STATUS in WEBHOOK_EVENT_TYPES
    assert "leave.status_changed" in WEBHOOK_EVENT_TYPES
    assert "leave_balance.changed" in WEBHOOK_EVENT_TYPES
    assert "employee.created" in WEBHOOK_EVENT_TYPES


def test_canonicalize_aliases() -> None:
    assert canonicalize_event_type("leave.request_status_changed") == "leave.status_changed"
    assert canonicalize_event_type("employee.upserted") == "employee.updated"
    assert canonicalize_event_type("leave.status_changed") == "leave.status_changed"


def test_verify_signature_accepts_valid_hmac() -> None:
    tenant_id = uuid4()
    secret = "test-webhook-secret"
    body = b'{"event_id":"1","event_type":"attendance.punch_upserted","resource":{}}'
    sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()

    svc = HrmsWebhookService(MagicMock())
    svc._raw_setting = MagicMock(return_value=secret)  # type: ignore[method-assign]
    svc.verify_signature(
        tenant_id=tenant_id,
        body=body,
        signature_header=f"sha256={sig}",
        timestamp_header=None,
    )


def test_verify_signature_rejects_bad_hmac() -> None:
    tenant_id = uuid4()
    svc = HrmsWebhookService(MagicMock())
    svc._raw_setting = MagicMock(return_value="secret")  # type: ignore[method-assign]
    with pytest.raises(UnauthorizedException):
        svc.verify_signature(
            tenant_id=tenant_id,
            body=b"{}",
            signature_header="deadbeef",
            timestamp_header=None,
        )


def test_verify_signature_requires_secret() -> None:
    tenant_id = uuid4()
    svc = HrmsWebhookService(MagicMock())
    svc._raw_setting = MagicMock(return_value=None)  # type: ignore[method-assign]
    with pytest.raises(AppException):
        svc.verify_signature(
            tenant_id=tenant_id,
            body=b"{}",
            signature_header="abc",
            timestamp_header=None,
        )


def test_process_event_acks_apply_errors_without_raising() -> None:
    """Apply misses must return 2xx-shaped result so HRMS does not retry forever."""
    tenant_id = uuid4()
    db = MagicMock()
    db.scalar.return_value = None

    svc = HrmsWebhookService(db)
    svc.webhook_enabled = MagicMock(return_value=True)  # type: ignore[method-assign]
    svc._dispatch = MagicMock(  # type: ignore[method-assign]
        side_effect=AppException("Matching ERP request not found for status webhook")
    )

    out = svc.process_event(
        tenant_id=tenant_id,
        envelope={
            "event_id": "evt_test_ack_error",
            "event_type": "on_duty.status_changed",
            "employee_code": "CT5336",
            "resource": {"status": "approved", "duty_date": "2026-12-09"},
        },
    )
    assert out["result"] == "error"
    assert "Matching ERP request not found" in (out.get("detail") or "")
    db.add.assert_called()
    db.flush.assert_called()


def test_version_mixin_sets_version_before_insert() -> None:
    from database.mixins import VersionMixin, _version_mixin_default_on_insert

    class _Target(VersionMixin):
        pass

    target = _Target()
    target.version = None  # type: ignore[assignment]
    _version_mixin_default_on_insert(None, None, target)
    assert target.version == 1
