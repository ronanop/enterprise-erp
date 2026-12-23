"""Unit tests for SCM OVF → vendor PO handoff service."""

from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import pytest

from core.exceptions import ConflictException, ForbiddenException
from modules.foundation.domain.enums import WorkflowStatus
from modules.procurement.domain.enums import OrderStatus
from modules.procurement.domain.exceptions import InvalidDocumentState
from modules.procurement.service.scm_handoff_service import ScmHandoffService, _grn_badge, _header_grn_badge


def test_grn_badge_helpers():
    assert _grn_badge(quantity=10, quantity_received=0, line_status="open") == "pending"
    assert _grn_badge(quantity=10, quantity_received=4, line_status="partially_received") == "partial"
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


def test_create_po_reuses_draft_keeps_company_po_number():
    ovf_id = uuid4()
    vendor_id = uuid4()
    other_vendor_id = uuid4()
    existing = SimpleNamespace(
        id=uuid4(),
        document_number="PO-000080",
        vendor_id=vendor_id,
        status=OrderStatus.DRAFT.value,
        entity_code="CMT",
        company_po_number="CDT PO/26-27/080M",
        document_date=date.today(),
        baseline_amount=10,
        negotiation_status="not_required",
        negotiated_savings_amount=0,
        negotiation_decided_at=None,
        negotiation_decided_by=None,
        negotiation_decided_by_name=None,
    )
    svc = ScmHandoffService.__new__(ScmHandoffService)
    svc._crm = SimpleNamespace(
        get_handoff=lambda *_a, **_k: {
            "ovf_id": ovf_id,
            "vendor_lines": [{"product_name": "X", "qty": 1, "unit_price": 10, "line_total": 10}],
            "company_id": uuid4(),
            "branch_id": uuid4(),
            "vendor_payment_days": 0,
        },
        set_scm_on_hold=lambda *_a, **_k: None,
    )
    svc._assert_ovf_allows_product_po = lambda *_a, **_k: None
    svc._master = SimpleNamespace(get_vendor=lambda *_a, **_k: SimpleNamespace())
    svc._assert_vendor_has_supply_state = lambda *_a, **_k: None
    svc._scope = SimpleNamespace(
        validate_company_access=lambda *_a, **_k: None,
        validate_branch_access=lambda *_a, **_k: None,
    )
    repo = _FakeOrdersRepo()
    repo.by_source = existing
    svc._orders = repo
    svc._order_service = SimpleNamespace(get_order=lambda *_a, **_k: existing)
    svc._db = SimpleNamespace(flush=lambda: None)
    svc._audit = SimpleNamespace(log_entity_change=lambda **_k: None)
    svc._ovf_vendor_baseline_amount = lambda *_a, **_k: 10
    result = svc.create_po_from_ovf(
        SimpleNamespace(user_id=uuid4(), tenant_id=uuid4()),
        ovf_id=ovf_id,
        vendor_id=other_vendor_id,
        document_date=date.today(),
        entity_code="CMT",
        existing_order_id=existing.id,
    )
    assert result.id == existing.id
    assert result.company_po_number == "CDT PO/26-27/080M"


def test_create_po_blocks_duplicate(monkeypatch):
    ovf_id = uuid4()
    vendor_id = uuid4()
    existing = SimpleNamespace(
        id=uuid4(),
        document_number="PO-000001",
        vendor_id=vendor_id,
        status=OrderStatus.SENT.value,
    )
    svc = ScmHandoffService.__new__(ScmHandoffService)
    svc._crm = SimpleNamespace(
        get_handoff=lambda *_a, **_k: {
            "ovf_id": ovf_id,
            "vendor_lines": [{"product_name": "X", "qty": 1, "unit_price": 10, "line_total": 10}],
            "company_id": uuid4(),
            "branch_id": uuid4(),
        }
    )
    repo = _FakeOrdersRepo()
    repo.by_source = existing
    svc._orders = repo
    with pytest.raises(ConflictException, match="already exists"):
        svc.create_po_from_ovf(
            SimpleNamespace(),
            ovf_id=ovf_id,
            vendor_id=vendor_id,
            document_date=date.today(),
            entity_code="CT",
        )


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
    bl = SimpleNamespace(quantity=5, billing_quantity=5, delivery_challan_quantity=0, serial_numbers=["S1"])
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
    assert (
        svc._ovf_vendor_baseline_amount(handoff, distributor_name="Ingram Micro India")
        == 1180.0
    )


def _pending_scm_order(**overrides):
    values = dict(
        id=uuid4(),
        source_module="crm",
        source_document_type="ovf",
        status=OrderStatus.SUBMITTED.value,
        workflow_status=WorkflowStatus.IN_PROGRESS.value,
        scm_approval_stage="accept_po",
        company_po_number="PO/CDT/042",
        version=1,
        created_by=uuid4(),
        lines=[],
    )
    values.update(overrides)
    return SimpleNamespace(**values)


def _draft_return_service(order):
    svc = ScmHandoffService.__new__(ScmHandoffService)
    svc._order_service = _FakeOrderService(order)
    svc._db = SimpleNamespace(flush=lambda: None)
    svc._audit = SimpleNamespace(log_entity_change=lambda **_k: None)
    svc._approvers = SimpleNamespace(can_decide_stage=lambda *_a, **_k: True)
    svc._order_has_recorded_grn = lambda *_a, **_k: False
    return svc


def test_withdraw_finalize_approval_keeps_company_po_number():
    requester = uuid4()
    order = _pending_scm_order(created_by=requester)
    svc = _draft_return_service(order)
    svc._finalize_requester_user_id = lambda *_a, **_k: requester
    svc._approvers = SimpleNamespace(can_decide_stage=lambda *_a, **_k: False)
    ctx = SimpleNamespace(user_id=requester, tenant_id=uuid4())
    result = svc.withdraw_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value
    assert result.workflow_status == WorkflowStatus.CANCELLED.value
    assert result.scm_approval_stage is None
    assert result.company_po_number == "PO/CDT/042"


def test_reopen_accept_stage_clears_stage_and_keeps_po_number():
    order = _pending_scm_order()
    svc = _draft_return_service(order)
    svc._ensure_can_decide_stage = lambda *_a, **_k: None
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.reopen_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value
    assert result.workflow_status == WorkflowStatus.CANCELLED.value
    assert result.scm_approval_stage is None
    assert result.company_po_number == "PO/CDT/042"


def test_reopen_after_accept_restarts_full_approval_cycle():
    order = _pending_scm_order(scm_approval_stage="management")
    svc = _draft_return_service(order)
    svc._ensure_can_decide_stage = lambda *_a, **_k: None
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.reopen_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value
    assert result.workflow_status == WorkflowStatus.CANCELLED.value
    assert result.scm_approval_stage is None
    assert result.company_po_number == "PO/CDT/042"


def test_reopen_issued_unsent_po_keeps_number_and_resumes_management():
    order = _pending_scm_order(
        status=OrderStatus.SENT.value,
        workflow_status=WorkflowStatus.APPROVED.value,
        scm_approval_stage=None,
        fulfillment_stage="vendor_dispatch_recorded",
        po_sent_to_vendor_at=None,
        vendor_response_status="pending",
    )
    svc = _draft_return_service(order)
    svc._approvers = SimpleNamespace(can_decide_stage=lambda *_a, **_k: True)
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.reopen_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value
    assert result.workflow_status == WorkflowStatus.CANCELLED.value
    assert result.scm_approval_stage is None
    assert result.fulfillment_stage is None
    assert result.vendor_response_status == "pending"
    assert result.po_sent_to_vendor_at is None
    assert result.company_po_number == "PO/CDT/042"


def test_reopen_cancelled_po_keeps_company_po_number():
    order = _pending_scm_order(
        status=OrderStatus.CANCELLED.value,
        workflow_status=WorkflowStatus.CANCELLED.value,
        scm_approval_stage=None,
        fulfillment_stage=None,
        po_sent_to_vendor_at=None,
        vendor_response_status="pending",
    )
    svc = _draft_return_service(order)
    svc._approvers = SimpleNamespace(can_decide_stage=lambda *_a, **_k: True)
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.reopen_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value
    assert result.company_po_number == "PO/CDT/042"
    assert result.scm_approval_stage is None


def test_reopen_issued_po_blocked_after_grn():
    order = _pending_scm_order(
        status=OrderStatus.SENT.value,
        workflow_status=WorkflowStatus.APPROVED.value,
        scm_approval_stage=None,
        fulfillment_stage="vendor_dispatch_recorded",
        po_sent_to_vendor_at=None,
    )
    svc = _draft_return_service(order)
    svc._order_has_recorded_grn = lambda *_a, **_k: True
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    with pytest.raises(InvalidDocumentState, match="already has a GRN"):
        svc.reopen_finalize_approval(ctx, order.id)


def test_request_finalize_after_reopen_starts_at_accept_po():
    order = _pending_scm_order(
        status=OrderStatus.DRAFT.value,
        workflow_status=WorkflowStatus.CANCELLED.value,
        scm_approval_stage="management",
        lines=[SimpleNamespace(is_deleted=False)],
    )
    svc = _draft_return_service(order)
    svc._is_ovf_sourced = lambda *_a, **_k: False
    svc._store_po_print_pdf = lambda *_a, **_k: None
    svc._po_print_email_attachments = lambda *_a, **_k: []
    svc._notify_po_step_owners = lambda *_a, **_k: None
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.request_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.SUBMITTED.value
    assert result.scm_approval_stage == "accept_po"


def test_reopen_issued_unsent_po_requires_admin_or_management():
    order = _pending_scm_order(
        status=OrderStatus.SENT.value,
        workflow_status=WorkflowStatus.APPROVED.value,
        scm_approval_stage=None,
        fulfillment_stage="awaiting_vendor_send",
        po_sent_to_vendor_at=None,
    )
    svc = _draft_return_service(order)
    svc._approvers = SimpleNamespace(can_decide_stage=lambda *_a, **_k: False)
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    with pytest.raises(ForbiddenException, match="Only Accept PO, Management, or admin"):
        svc.reopen_finalize_approval(ctx, order.id)


def test_reopen_issued_po_allows_accept_po_owner():
    order = _pending_scm_order(
        status=OrderStatus.SENT.value,
        workflow_status=WorkflowStatus.APPROVED.value,
        scm_approval_stage=None,
        fulfillment_stage="vendor_dispatch_recorded",
        po_sent_to_vendor_at=None,
    )
    svc = _draft_return_service(order)
    svc._approvers = SimpleNamespace(
        can_decide_stage=lambda _ctx, stage: stage == "accept_po"
    )
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    result = svc.reopen_finalize_approval(ctx, order.id)
    assert result.status == OrderStatus.DRAFT.value


def test_replace_draft_lines_updates_same_po_line_numbers():
    from modules.procurement.service.order_service import OrderService

    existing = SimpleNamespace(
        is_deleted=False,
        line_number=1,
        product_name="Old name",
        quantity=1,
        unit_cost=10,
        discount_amount=0,
        tax_rate=18,
        tax_amount=1.8,
        line_total=11.8,
        rate_currency="INR",
        updated_at=None,
        updated_by=None,
    )
    order = SimpleNamespace(
        id=uuid4(),
        status=OrderStatus.DRAFT.value,
        lines=[existing],
        currency_code="INR",
        subtotal_amount=10,
        discount_amount=0,
        tax_amount=1.8,
        total_amount=11.8,
    )
    inserted = []
    svc = OrderService.__new__(OrderService)
    svc.get_order = lambda *_a, **_k: order
    svc._repo = SimpleNamespace(
        add_line=lambda *_a, **fields: inserted.append(fields) or SimpleNamespace(
            **fields,
            is_deleted=False,
            discount_amount=0,
            tax_amount=0,
            line_total=0,
        )
    )
    svc._db = SimpleNamespace(flush=lambda: None)
    ctx = SimpleNamespace(user_id=uuid4(), tenant_id=uuid4())
    kept, result = svc.replace_draft_lines(
        ctx,
        order.id,
        [
            {
                "line_number": 1,
                "product_name": "USB-RJ45 Network Adapter",
                "quantity": 5,
                "unit_cost": 100,
                "tax_rate": 18,
            }
        ],
    )
    assert result is order
    assert inserted == []
    assert kept == [existing]
    assert existing.line_number == 1
    assert existing.product_name == "USB-RJ45 Network Adapter"
    assert existing.quantity == 5
    assert existing.is_deleted is False
