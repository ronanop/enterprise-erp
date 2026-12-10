"""Unit tests for SCM OVF → vendor PO handoff service."""

from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from core.exceptions import ConflictException
from modules.procurement.domain.enums import OrderStatus
from modules.procurement.domain.exceptions import InvalidDocumentState
from modules.procurement.service.scm_handoff_service import (
    ScmHandoffService,
    _grn_badge,
    _header_grn_badge,
)


def test_grn_badge_helpers():
    assert _grn_badge(quantity=10, quantity_received=0, line_status="open") == "pending"
    assert (
        _grn_badge(quantity=10, quantity_received=4, line_status="partially_received") == "partial"
    )
    assert _grn_badge(quantity=10, quantity_received=10, line_status="received") == "delivered"

    lines = [
        SimpleNamespace(is_deleted=False, quantity=5, quantity_received=5, status="received"),
        SimpleNamespace(is_deleted=False, quantity=2, quantity_received=2, status="received"),
    ]
    assert _header_grn_badge(lines) == "closed"

    lines[1].quantity_received = 1
    lines[1].status = "partially_received"
    assert _header_grn_badge(lines) == "partial"


class _FakeOrdersRepo:
    def __init__(self) -> None:
        self.by_source = None
        self.updated = {}

    def find_by_source(self, *_a, **_k):
        return self.by_source

    def list_by_source(self, *_a, **_k):
        return [self.by_source] if self.by_source is not None else []

    def update_order(self, _ctx, order_id, **fields):
        self.updated[order_id] = fields
        if self.by_source and self.by_source.id == order_id:
            for k, v in fields.items():
                setattr(self.by_source, k, v)
            return self.by_source
        return None

    def list_orders_with_lines(self, *_a, **_k):
        return []


class _FakeOrderService:
    def __init__(self, order) -> None:
        self.order = order

    def get_order(self, _ctx, _order_id):
        return self.order


def test_finalize_rejects_non_scm_source():
    order = SimpleNamespace(
        id=uuid4(),
        source_module="procurement",
        source_document_type="requisition",
        status=OrderStatus.DRAFT.value,
        lines=[SimpleNamespace(is_deleted=False)],
    )
    svc = ScmHandoffService.__new__(ScmHandoffService)
    svc._order_service = _FakeOrderService(order)
    svc._orders = _FakeOrdersRepo()
    with pytest.raises(InvalidDocumentState):
        svc.finalize_scm_po(SimpleNamespace(), order.id)


def test_finalize_allows_inventory_initiated(monkeypatch):
    order = SimpleNamespace(
        id=uuid4(),
        source_module="procurement",
        source_document_type="inventory_initiated",
        status=OrderStatus.DRAFT.value,
        lines=[SimpleNamespace(is_deleted=False)],
        entity_code="CDT",
        company_po_number="PO/CDT/001",
        company_id=uuid4(),
        version=1,
    )
    svc = ScmHandoffService.__new__(ScmHandoffService)
    svc._order_service = _FakeOrderService(order)
    svc._orders = _FakeOrdersRepo()
    svc._db = SimpleNamespace(flush=lambda: None)
    svc._audit = SimpleNamespace(log_entity_change=lambda **_k: None)
    monkeypatch.setattr(
        "modules.procurement.service.scm_handoff_service.utcnow",
        lambda: date.today(),
    )
    result = svc.finalize_scm_po(SimpleNamespace(user_id=uuid4(), tenant_id=uuid4()), order.id)
    assert result.status == OrderStatus.SENT.value


def test_create_po_reuses_open_vendor_draft(monkeypatch):
    ovf_id = uuid4()
    vendor_id = uuid4()
    existing = SimpleNamespace(
        id=uuid4(),
        document_number="PO-000001",
        vendor_id=vendor_id,
        status=OrderStatus.SENT.value,
        entity_code="CT",
        document_date=date.today(),
        company_po_number="PO-CO-1",
    )
    svc = ScmHandoffService.__new__(ScmHandoffService)
    handoff = {
        "ovf_id": ovf_id,
        "vendor_lines": [{"product_name": "X", "qty": 1, "unit_price": 10, "line_total": 10}],
        "company_id": uuid4(),
        "branch_id": uuid4(),
    }
    svc._crm = SimpleNamespace(
        get_handoff=lambda *_a, **_k: handoff,
        set_scm_on_hold=lambda *_a, **_k: None,
    )
    svc._scope = SimpleNamespace(
        validate_company_access=lambda *_a, **_k: None,
        validate_branch_access=lambda *_a, **_k: None,
    )
    svc._master = SimpleNamespace(get_vendor=lambda *_a, **_k: SimpleNamespace())
    svc._db = SimpleNamespace(flush=lambda: None)
    svc._audit = SimpleNamespace(log_entity_change=lambda **_k: None)
    svc._order_service = SimpleNamespace(
        create=MagicMock(),
        add_lines=MagicMock(return_value=([], existing)),
        replace_draft_lines=MagicMock(),
    )
    repo = _FakeOrdersRepo()
    repo.by_source = existing
    svc._orders = repo
    existing.status = OrderStatus.DRAFT.value
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    with patch(
        "modules.procurement.service.scm_handoff_service.peek_next_company_po_number",
        return_value="PO-CO-2",
    ):
        result = svc.create_po_from_ovf(
            ctx,
            ovf_id=ovf_id,
            vendor_id=vendor_id,
            document_date=date.today(),
            entity_code="CT",
        )
    assert result is existing


def test_inventory_stock_lots_excludes_billed_and_dc():
    bl = SimpleNamespace(
        quantity=5,
        billing_quantity=2,
        delivery_challan_quantity=0,
        serial_numbers=["S1", "S2", "S3", "S4", "S5"],
    )
    lots = ScmHandoffService._inventory_stock_lots_from_batch_line(bl)
    assert len(lots) == 3
    assert lots[0] == (3, "S3", 1.0)
    assert lots[2] == (5, "S5", 1.0)


def test_inventory_stock_lots_dc_not_in_warehouse():
    bl = SimpleNamespace(
        quantity=5,
        billing_quantity=2,
        delivery_challan_quantity=3,
        serial_numbers=["S1", "S2", "S3", "S4", "S5"],
    )
    assert ScmHandoffService._inventory_stock_lots_from_batch_line(bl) == []


def test_inventory_stock_lots_all_billed_empty():
    bl = SimpleNamespace(
        quantity=5, billing_quantity=5, delivery_challan_quantity=0, serial_numbers=["S1"]
    )
    assert ScmHandoffService._inventory_stock_lots_from_batch_line(bl) == []


def test_item_plan_stock_and_vendor_separate():
    plan = ScmHandoffService._item_plan(
        [
            {
                "product_name": "Switch",
                "qty": 2,
                "distributor_name": "IN STOCK",
                "fulfillment_source": "inventory",
            },
            {
                "product_name": "Firewall",
                "qty": 1,
                "distributor_name": "Acme Dist",
                "fulfillment_source": "purchase_order",
            },
        ],
        [{"product_name": "Switch", "on_hand_qty": 5, "allocated_qty": 0}],
    )
    assert plan["delivery"] == "separate"
    assert "stock" in plan["delivery_note"].lower()
    assert plan["lines"][0]["action"] == "book_stock"
    assert plan["lines"][0]["in_stock"] is True
    assert plan["lines"][1]["action"] == "create_po"
    assert plan["lines"][1]["distributor_name"] == "Acme Dist"


def test_item_plan_stock_short_and_together():
    plan = ScmHandoffService._item_plan(
        [
            {
                "product_name": "AP",
                "qty": 4,
                "distributor_name": "IN STOCK",
                "fulfillment_source": "inventory",
            },
        ],
        [{"product_name": "AP", "on_hand_qty": 1, "allocated_qty": 0}],
    )
    assert plan["delivery"] == "together"
    assert plan["lines"][0]["action"] == "stock_short"
    assert plan["lines"][0]["book_qty"] == 1
    assert plan["lines"][0]["po_qty"] == 3


def test_ovf_vendor_baseline_uses_crm_totals_with_tax_not_negotiated_rates():
    svc = ScmHandoffService.__new__(ScmHandoffService)
    handoff = {
        "vendor_lines": [
            {
                "product_name": "Adapter",
                "qty": 10,
                "unit_price": 100,
                "line_total": 1000,
                "gst_pct": 18,
                "gst_amount": 180,
                "total_with_gst": 1180,
                "distributor_name": "Ingram Micro India",
            },
            {
                "product_name": "Stock Item",
                "qty": 2,
                "unit_price": 50,
                "line_total": 100,
                "total_with_gst": 118,
                "distributor_name": "IN STOCK",
                "fulfillment_source": "inventory",
            },
            {
                "product_name": "Other Dist Line",
                "qty": 1,
                "unit_price": 500,
                "line_total": 500,
                "total_with_gst": 590,
                "distributor_name": "Redington India",
            },
        ]
    }
    # Full OVF vendor baseline excludes IN STOCK.
    assert svc._ovf_vendor_baseline_amount(handoff) == 1770.0
    # Distributor-scoped baseline for the PO vendor.
    assert svc._ovf_vendor_baseline_amount(handoff, distributor_name="Ingram Micro India") == 1180.0
