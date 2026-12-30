"""OVF Shipping State must not fall back to the company billing state."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.ovf_service import OvfService


def test_ovf_shipping_state_does_not_use_company_billing_state():
    svc = OvfService.__new__(OvfService)
    svc._owner_label = lambda ctx, owner_id: None
    account = SimpleNamespace(
        customer_name="SMC Corporation",
        billing_street="A4, Dadri Main Road Sector 88, Phase-2, Noida,",
        billing_city="Noida",
        billing_code="201301",
        billing_state="Uttar Pradesh",
        billing_country="India",
        shipping_street=None,
        shipping_city=None,
        shipping_code=None,
        shipping_state=None,
        shipping_country=None,
    )
    quote = SimpleNamespace(
        entity_name="CACHE DIGITECH PVT LTD (Delhi)",
        account_name="SMC Corporation",
        subject="Requirement for the Cisco Network Switch",
        project_title=None,
        entity_address=None,
        billing_country="India",
        shipping_country="India",
        entity_contact="18003094333",
        owner_name="Kush Manjhi",
    )
    opp = SimpleNamespace(owner_employee_id=None)
    resolved = svc._snapshot_fields_from_related(
        SimpleNamespace(),
        quote=quote,
        opp=opp,
        account=account,
        current={},
    )
    assert resolved["billing_state"] == "Uttar Pradesh"
    assert resolved["shipping_state"] is None


def test_ovf_shipping_state_keeps_company_shipping_state():
    svc = OvfService.__new__(OvfService)
    svc._owner_label = lambda ctx, owner_id: None
    account = SimpleNamespace(
        customer_name="SMC Corporation",
        billing_street="Noida",
        billing_city="Noida",
        billing_code="201301",
        billing_state="Uttar Pradesh",
        billing_country="India",
        shipping_street="Tada",
        shipping_city="Tada",
        shipping_code="524401",
        shipping_state="Andhra Pradesh",
        shipping_country="India",
    )
    quote = SimpleNamespace(
        entity_name="SMC Corporation",
        account_name="SMC Corporation",
        subject="Cisco",
        project_title=None,
        entity_address=None,
        billing_country="India",
        shipping_country=None,
        entity_contact=None,
        owner_name=None,
    )
    resolved = svc._snapshot_fields_from_related(
        SimpleNamespace(),
        quote=quote,
        opp=SimpleNamespace(owner_employee_id=None),
        account=account,
        current={},
    )
    assert resolved["shipping_state"] == "Andhra Pradesh"
    assert account.billing_state == "Uttar Pradesh"
