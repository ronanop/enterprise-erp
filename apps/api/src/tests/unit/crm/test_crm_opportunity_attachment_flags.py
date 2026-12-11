"""Opportunity attachment flags must only move for the changed category."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.attachment_service import AttachmentService


class _Db:
    def flush(self) -> None:  # noqa: D401
        return None


def _service(opp, live_count: int) -> AttachmentService:
    svc = AttachmentService.__new__(AttachmentService)
    svc._db = _Db()
    svc._load_parent_row = lambda ctx, et, eid: opp  # type: ignore[method-assign]
    svc._live_attachment_count = lambda ctx, et, eid, cats: live_count  # type: ignore[method-assign]
    return svc


def _opp(**flags):
    base = dict(
        boq_attached=True,
        sow_attached=True,
        oem_quote_attached=True,
        customer_po_attached=False,
        version=3,
        updated_at=None,
        updated_by=None,
    )
    base.update(flags)
    return SimpleNamespace(**base)


def _ctx():
    return SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())


def test_create_boq_does_not_reset_oem_quote_flag():
    opp = _opp()
    _service(opp, live_count=1)._sync_opportunity_attachment_flags(
        _ctx(), uuid4(), category="boq", deleted=False
    )
    assert opp.oem_quote_attached is True
    assert opp.sow_attached is True


def test_create_sets_only_its_flag():
    opp = _opp(customer_po_attached=False)
    _service(opp, live_count=1)._sync_opportunity_attachment_flags(
        _ctx(), uuid4(), category="customer_po", deleted=False
    )
    assert opp.customer_po_attached is True
    assert opp.version == 4


def test_delete_keeps_flag_when_another_file_of_category_remains():
    opp = _opp()
    _service(opp, live_count=1)._sync_opportunity_attachment_flags(
        _ctx(), uuid4(), category="oem_quote", deleted=True
    )
    assert opp.oem_quote_attached is True


def test_delete_last_file_lowers_only_that_flag():
    opp = _opp()
    _service(opp, live_count=0)._sync_opportunity_attachment_flags(
        _ctx(), uuid4(), category="oem_quote", deleted=True
    )
    assert opp.oem_quote_attached is False
    assert opp.boq_attached is True
    assert opp.sow_attached is True


def test_unrelated_category_is_ignored():
    opp = _opp()
    _service(opp, live_count=0)._sync_opportunity_attachment_flags(
        _ctx(), uuid4(), category="contract", deleted=True
    )
    assert opp.oem_quote_attached is True
    assert opp.version == 3
