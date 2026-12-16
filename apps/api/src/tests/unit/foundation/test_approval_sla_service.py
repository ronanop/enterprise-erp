"""Approval SLA settings: deadlines from catalog defaults."""

from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock
from uuid import uuid4

from modules.foundation.service.approval_sla_service import ApprovalSlaService


def test_deadlines_for_quote_approval_uses_default_one_day():
    db = MagicMock()
    db.scalar.return_value = None
    svc = ApprovalSlaService(db)
    # Force empty overlay without hitting ORM entity mapping.
    svc._overlay_map = lambda _tid: {}  # type: ignore[method-assign]
    start = datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc)
    out = svc.deadlines_for(uuid4(), "approve_internally", created_at=start)
    assert out == {"due_at": start + timedelta(days=1)}


def test_deadlines_for_boq_attachment_include_response_window():
    db = MagicMock()
    svc = ApprovalSlaService(db)
    svc._overlay_map = lambda _tid: {}  # type: ignore[method-assign]
    start = datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc)
    out = svc.deadlines_for(uuid4(), "provide_boq_attachment", created_at=start)
    assert out["due_at"] == start + timedelta(hours=6)
    assert out["response_due_at"] == start + timedelta(hours=1)


def test_disabled_type_returns_no_deadlines():
    db = MagicMock()
    svc = ApprovalSlaService(db)
    svc._overlay_map = lambda _tid: {  # type: ignore[method-assign]
        "crm_quote_approval": {"key": "crm_quote_approval", "enabled": False}
    }
    assert svc.deadlines_for(uuid4(), "approve_internally") == {}


def test_custom_hours_override():
    db = MagicMock()
    svc = ApprovalSlaService(db)
    svc._overlay_map = lambda _tid: {  # type: ignore[method-assign]
        "crm_ovf_approval": {
            "key": "crm_ovf_approval",
            "enabled": True,
            "due_days": 0,
            "due_hours": 4,
            "due_minutes": 30,
        }
    }
    start = datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc)
    out = svc.deadlines_for(uuid4(), "approve", created_at=start)
    assert out == {"due_at": start + timedelta(hours=4, minutes=30)}
