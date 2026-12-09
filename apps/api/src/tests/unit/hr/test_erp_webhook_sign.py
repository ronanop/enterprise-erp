"""Unit tests for HRMS→ERP webhook signing (no network)."""

from modules.hr.erp_webhook.emitter import build_event_body, sign_body
from modules.hr.erp_webhook.events import ATTENDANCE_PUNCH_UPSERTED, ALL_EVENT_TYPES


def test_frozen_event_types():
    assert "attendance.punch_upserted" in ALL_EVENT_TYPES
    assert "leave.status_changed" in ALL_EVENT_TYPES
    assert len(ALL_EVENT_TYPES) == 8


def test_sign_body_stable():
    raw = b'{"event_id":"evt_1","event_type":"attendance.punch_upserted"}'
    assert sign_body("whsec_test", raw) == sign_body("whsec_test", raw)
    assert sign_body("whsec_test", raw).startswith("sha256=")
    assert sign_body("a", raw) != sign_body("b", raw)


def test_build_event_envelope_uses_resource_not_payload():
    body = build_event_body(
        event_type=ATTENDANCE_PUNCH_UPSERTED,
        employee_code="ct5345",
        resource={"attendance_date": "2026-12-09", "source": "biometric"},
        event_id="evt_test_1",
    )
    assert body["event_id"] == "evt_test_1"
    assert body["event_type"] == "attendance.punch_upserted"
    assert body["employee_code"] == "CT5345"
    assert "resource" in body
    assert "payload" not in body
    assert body["resource"]["source"] == "biometric"
