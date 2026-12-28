"""CRM admins can delete a vendor quote and reopen the attach step."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from core.exceptions import ForbiddenException
from modules.crm.service import blueprint_service, crm_module_admin
from modules.crm.service.attachment_service import AttachmentService
from modules.crm.service.crm_notification_service import should_notify_opportunity_stage


def _setup(monkeypatch, *, admin=True, remaining=0, state="quote_ready", quote_id=None):
    admins = MagicMock()
    if not admin:
        admins.ensure_admin.side_effect = ForbiddenException("CRM module admin access required")
    monkeypatch.setattr(crm_module_admin, "CrmModuleAdminService", lambda db: admins)
    history = MagicMock()
    monkeypatch.setattr(blueprint_service, "log_state_history", history)

    opp = SimpleNamespace(
        id=uuid4(),
        company_id=uuid4(),
        branch_id=uuid4(),
        blueprint_state=state,
        locked=False,
        oem_quote_attached=True,
        oem_quotation_received=True,
        version=1,
        updated_at=None,
        updated_by=None,
    )
    row = SimpleNamespace(
        id=uuid4(),
        entity_type="opportunity",
        entity_id=opp.id,
        category="oem_quote",
        file_name="wrong.eml",
    )
    svc = AttachmentService.__new__(AttachmentService)
    svc._db = MagicMock()
    svc._db.scalar.return_value = quote_id
    svc._repo = MagicMock()
    svc._repo.get.return_value = row
    svc._repo.delete.return_value = True
    svc._load_parent_row = lambda ctx, et, eid: opp
    svc._live_attachment_count = lambda ctx, et, eid, cats: remaining
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    return svc, ctx, row, opp, history


def test_non_admin_cannot_delete(monkeypatch):
    svc, ctx, row, _, _ = _setup(monkeypatch, admin=False)
    with pytest.raises(ForbiddenException):
        svc.admin_delete(ctx, row.id)
    svc._repo.delete.assert_not_called()


def test_last_vendor_quote_reopens_attach_step(monkeypatch):
    svc, ctx, row, opp, history = _setup(monkeypatch)
    svc.admin_delete(ctx, row.id)
    assert opp.blueprint_state == "oem_pending"
    assert opp.oem_quote_attached is False
    assert opp.oem_quotation_received is False
    assert history.call_args.kwargs["action"] == "delete_oem_quote"


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        ({"remaining": 1}, "quote_ready"),
        ({"state": "quote_in_progress"}, "quote_in_progress"),
        ({"quote_id": uuid4()}, "quote_ready"),
    ],
)
def test_stage_is_kept_when_reopen_does_not_apply(monkeypatch, kwargs, expected):
    svc, ctx, row, opp, history = _setup(monkeypatch, **kwargs)
    svc.admin_delete(ctx, row.id)
    svc._repo.delete.assert_called_once()
    assert opp.blueprint_state == expected
    history.assert_not_called()


def test_reopen_does_not_send_stage_notification():
    assert not should_notify_opportunity_stage(
        from_state="quote_ready", to_state="oem_pending", action="delete_oem_quote"
    )
