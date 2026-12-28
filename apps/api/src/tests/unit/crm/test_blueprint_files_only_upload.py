"""Blueprint uploads sent only in ``files[]`` are stored and emailed."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from modules.crm.schemas import BlueprintActionRequest
from modules.crm.service import blueprint_service
from modules.crm.service.blueprint_service import OpportunityBlueprintService


def _payload() -> dict:
    return BlueprintActionRequest(
        file_name="po.pdf",
        content_type="application/pdf",
        files=[
            {"file_name": "po.pdf", "content_type": "application/pdf", "content_base64": "QUJD"}
        ],
        terms_accepted=True,
    ).to_payload()


def test_attach_po_stores_files_only_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    service = OpportunityBlueprintService(MagicMock())
    opp = SimpleNamespace(
        id=uuid4(),
        company_id=uuid4(),
        branch_id=uuid4(),
        blueprint_state="quote_accepted",
        locked=False,
        customer_po_attached=False,
    )
    service.get = MagicMock(return_value=opp)
    service._enroll_null_blueprint = MagicMock(return_value=opp)
    service._reconcile_post_lead_docs = MagicMock(return_value=opp)
    service._require_blueprint = MagicMock(return_value="quote_accepted")
    service._heal_stale_opportunity_lock = MagicMock(return_value=opp)
    service._blueprint_overlay_transitions = MagicMock(return_value=None)
    service._attachments = MagicMock()
    service._build_po_approval_updates = MagicMock(return_value={})
    service._repo = MagicMock()
    monkeypatch.setattr(blueprint_service, "uses_cloud_consumption_flow", lambda _opp: False)
    monkeypatch.setattr(
        blueprint_service.sales_blueprint_engine, "transition", lambda *a, **k: "po_approval"
    )
    monkeypatch.setattr(blueprint_service, "log_state_history", lambda *a, **k: None)

    service.perform_action(MagicMock(), opp.id, "attach_po", _payload())

    service._attachments.create.assert_called_once()
    assert service._attachments.create.call_args.kwargs["content_base64"] == "QUJD"
    assert service._repo.update.call_args.kwargs["customer_po_attached"] is True


def test_po_email_uses_files_only_payload() -> None:
    service = OpportunityBlueprintService(MagicMock())
    service._attachment_email_dict = MagicMock(return_value=None)

    rows = service._po_approval_email_attachments(
        MagicMock(), SimpleNamespace(id=uuid4()), _payload()
    )

    assert rows == [
        {"filename": "po.pdf", "content_base64": "QUJD", "content_type": "application/pdf"}
    ]
