"""OVF Approved-by must be the final My Jobs approver, not the OVF owner."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.ovf_service import OvfService


def test_resolve_approver_prefers_custom_fields_over_owner():
    svc = OvfService.__new__(OvfService)
    ovf = SimpleNamespace(
        id=uuid4(),
        owner_name="Meenakshi",
        custom_fields={"approved_by_name": "Vinod Finance"},
    )
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    assert svc._resolve_ovf_approver_name(ctx, ovf) == "Vinod Finance"


def test_resolve_approver_returns_none_when_missing():
    svc = OvfService.__new__(OvfService)
    svc._db = SimpleNamespace(scalars=lambda stmt: SimpleNamespace(first=lambda: None))
    ovf = SimpleNamespace(id=uuid4(), owner_name="Meenakshi", custom_fields={})
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    assert svc._resolve_ovf_approver_name(ctx, ovf) is None
