"""Services-only leads and opportunities follow the SOW-only document path."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from modules.crm.domain.product_types import product_type_is_services_only
from modules.crm.service.approval_step_owner_service import ApprovalStepOwnerService
from modules.crm.service.blueprint_service import OpportunityBlueprintService
from modules.crm.service.crm_settings_service import CrmSettingsService
from modules.crm.service.lead_service import LeadService


@pytest.fixture(autouse=True)
def _default_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(CrmSettingsService, "get_effective", lambda *_a, **_k: {})


def _lead(product_type: str, **overrides) -> SimpleNamespace:
    contact = str(uuid4())
    values = {
        "id": uuid4(),
        "company_id": uuid4(),
        "branch_id": uuid4(),
        "company_account_id": uuid4(),
        "product_type": product_type,
        "sub_product_category": None,
        "sub_product": None,
        "sub_product_other": None,
        "blueprint_state": "open",
        "locked": False,
        "requires_boq": True,
        "requires_sow": False,
        "boq_attached": False,
        "sow_attached": False,
        "project_title": "Managed services",
        "first_name": "A",
        "last_name": "B",
        "lead_code": "CD-1",
        "presales_call_aligned": True,
        "presales_call_contact_name": "Pre Sales",
        "presales_call_by_product": json.dumps(
            {"Services": {"aligned": True, "contact_name": "Pre Sales", "contact_user_id": contact}}
        ),
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def _service(lead: SimpleNamespace) -> LeadService:
    service = LeadService(MagicMock())
    service.get = MagicMock(return_value=lead)

    def _update(_ctx, _id, **fields):
        for key, value in fields.items():
            setattr(lead, key, value)
        return lead

    service._repo = MagicMock()
    service._repo.update.side_effect = _update
    return service


@pytest.mark.parametrize(
    ("product_type", "expected"),
    [
        ("Services", True),
        (" services ", True),
        ("Hardware, Services", False),
        ("Software & Services", False),
        ("Hardware", False),
        (None, False),
    ],
)
def test_services_only_detection(product_type, expected) -> None:
    assert product_type_is_services_only(product_type) is expected


@pytest.mark.parametrize(
    ("product_type", "boq", "sow"),
    [
        ("Services", False, True),
        ("Hardware", True, False),
        ("Software", True, False),
        ("Hardware, Services", True, True),
        ("Software, Services", True, True),
    ],
)
def test_lead_doc_requirements(product_type, boq, sow) -> None:
    lead = _lead(product_type)
    _service(lead)._apply_sales_doc_requirements(MagicMock(), lead)
    assert lead.requires_boq is boq
    assert lead.requires_sow is sow


def test_stale_services_only_lead_drops_boq_and_routes_sow(monkeypatch: pytest.MonkeyPatch) -> None:
    lead = _lead("Services", requires_sow=True, locked=True)
    stale = SimpleNamespace(id=uuid4(), action="provide_boq_attachment", status="pending")
    tasks = MagicMock()
    tasks.list.return_value = [stale]
    monkeypatch.setattr(
        "modules.crm.service.approval_task_service.ApprovalTaskService", lambda _db: tasks
    )
    monkeypatch.setattr(ApprovalStepOwnerService, "list_user_ids", lambda *_a, **_k: [])
    monkeypatch.setattr(
        CrmSettingsService, "approval_step_meta", staticmethod(lambda *_a: ("SOW", "presales"))
    )
    service = _service(lead)
    service.convert = MagicMock()
    service.maybe_auto_convert_after_docs(MagicMock(), lead.id)

    assert lead.requires_boq is False
    assert tasks._repo.update.call_args.kwargs["status"] == "cancelled"
    routed = tasks.route_approval.call_args.kwargs
    assert routed["action"] == "provide_sow_attachment"
    assert len(routed["assigned_user_ids"]) == 1
    service.convert.assert_not_called()

    lead.sow_attached = True
    service.maybe_auto_convert_after_docs(MagicMock(), lead.id)
    service.convert.assert_called_once()


@pytest.mark.parametrize(
    ("product_type", "expected"),
    [("Services", "oem_pending"), ("Services, Software", "boq_pending")],
)
def test_approved_sow_after_boq_rejection(product_type, expected) -> None:
    opp = SimpleNamespace(
        id=uuid4(),
        product_type=product_type,
        blueprint_state="boq_pending",
        locked=False,
        boq_attached=False,
        boq_approved=False,
        sow_attached=True,
        sow_approved=True,
        sow_skipped=False,
        deal_reg_number="CD-2026-62",
        opportunity_code="CD-2026-62",
    )
    service = OpportunityBlueprintService(MagicMock())
    service._repo = MagicMock()
    service._repo.update.side_effect = lambda _c, _i, **f: SimpleNamespace(**{**vars(opp), **f})

    assert service._reconcile_post_lead_docs(MagicMock(), opp).blueprint_state == expected


def test_services_only_opportunity_hides_boq_request() -> None:
    opp = SimpleNamespace(
        product_type="Services",
        has_services=True,
        has_hardware=False,
        has_software=False,
        locked=False,
        boq_attached=False,
        boq_approved=False,
        sow_attached=False,
        sow_approved=False,
        deal_reg_number=None,
        opportunity_code=None,
    )
    allowed = OpportunityBlueprintService._filter_document_step_actions(
        ["send_boq_for_attachment", "send_sow_for_attachment"], opp
    )
    assert allowed == ["send_sow_for_attachment"]

    opp.sow_attached = opp.sow_approved = True
    allowed = OpportunityBlueprintService._ensure_peer_document_actions(["deal_reg"], opp, "deal_reg")
    assert "send_boq_for_attachment" not in allowed
