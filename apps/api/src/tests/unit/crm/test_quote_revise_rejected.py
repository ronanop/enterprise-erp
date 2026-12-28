"""A quote rejected by Management can open the next version or be resent."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest

from core.exceptions import ConflictException
from modules.crm.service import approval_task_service
from modules.crm.service.quote_service import QuoteService


def _quote(**overrides):
    base = dict(
        id=uuid4(),
        company_id=uuid4(),
        branch_id=uuid4(),
        quote_no="CD-2026-60/Q1",
        quote_revision=1,
        quote_stage="draft",
        approval_status="rejected",
        locked=False,
        freight=Decimal("0"),
        valid_until=None,
        grand_total=Decimal("200"),
        avg_margin_pct=Decimal("5"),
        total_margin_amount=Decimal("10"),
        owner_name=None,
        created_at=datetime.now(timezone.utc),
    )
    base.update(overrides)
    return SimpleNamespace(**base)


class _Revisions:
    def __init__(self):
        self.rows: dict[int, SimpleNamespace] = {}

    def get_for_revision(self, ctx, quote_id, revision_no, **_):
        return self.rows.get(revision_no)

    def list_for_quote(self, ctx, quote_id):
        return [self.rows[k] for k in sorted(self.rows)]

    def soft_delete_revision(self, ctx, quote_id, revision_no):
        return self.rows.pop(revision_no, None) is not None

    def upsert_snapshot(self, ctx, *, revision_no, remark=None, payload_json=None, **fields):
        now = datetime.now(timezone.utc)
        row = SimpleNamespace(
            revision_no=revision_no,
            remark=remark,
            payload_json=payload_json,
            created_at=now,
            updated_at=now,
            avg_margin_pct=fields["avg_margin_pct"],
            grand_total=fields["grand_total"],
            total_margin_amount=fields["total_margin_amount"],
        )
        self.rows[revision_no] = row
        return row


def _svc(quote):
    svc = QuoteService.__new__(QuoteService)
    svc._db = object()
    svc._revisions = _Revisions()
    svc.logs = []

    def update(ctx, quote_id, **fields):
        for key, value in fields.items():
            setattr(quote, key, value)
        return quote

    svc._repo = SimpleNamespace(update=update)
    svc._lines = SimpleNamespace(
        list_for_quote=lambda ctx, qid: [],
        delete=lambda ctx, lid: None,
        create=lambda ctx, **fields: None,
    )
    svc.get = lambda ctx, qid: quote
    svc._recompute = lambda ctx, qid: quote
    svc._quote_no_for_revision = lambda q, rev: f"CD-2026-60/Q{rev}"
    svc._quote_print_header = lambda q, revision_no: {
        "quote_stage": q.quote_stage,
        "approval_status": q.approval_status,
        "grand_total": str(q.grand_total),
    }
    svc._log = lambda ctx, q, frm, to, action, remark: svc.logs.append(action)
    return svc


def _ctx():
    return SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())


def test_rejected_draft_offers_new_version_and_resend():
    actions = QuoteService.blueprint_actions(_quote())
    assert "revise_rejected" in actions
    assert "send_for_approval" in actions


def test_fresh_draft_does_not_offer_rejected_revision():
    actions = QuoteService.blueprint_actions(_quote(approval_status="not_required"))
    assert actions == ["lost", "send_for_approval"]


def test_approved_v1_still_hides_send_for_approval():
    actions = QuoteService.blueprint_actions(_quote(approval_status="approved"))
    assert "send_for_approval" not in actions


def test_revise_rejected_keeps_reviewed_snapshot_and_opens_v2():
    quote = _quote()
    svc = _svc(quote)
    ctx = _ctx()
    reviewed = {"quote": {"quote_stage": "draft", "grand_total": "100"}, "lines": []}
    svc._revisions.upsert_snapshot(
        ctx,
        revision_no=1,
        avg_margin_pct=Decimal("4"),
        grand_total=Decimal("100"),
        total_margin_amount=Decimal("4"),
        payload_json=reviewed,
    )

    svc.apply_blueprint_action(ctx, quote.id, "revise_rejected", {"remark": "rework"})

    assert quote.quote_revision == 2
    assert quote.quote_no == "CD-2026-60/Q2"
    assert quote.quote_stage == "draft"
    assert quote.approval_status == "not_required"
    assert svc.logs == ["revise_rejected"]
    v1 = svc._revisions.rows[1]
    assert v1.grand_total == Decimal("100")
    assert v1.payload_json["quote"]["grand_total"] == "100"

    rows = svc.list_revisions(ctx, quote.id)
    assert [r["is_rejected"] for r in rows] == [True, False]
    with pytest.raises(ConflictException, match="rejected"):
        svc.revision_print_payload(ctx, quote.id, 1)


def test_revise_rejected_snapshots_when_none_exists():
    quote = _quote()
    svc = _svc(quote)
    svc.apply_blueprint_action(_ctx(), quote.id, "revise_rejected", {})
    assert svc._revisions.rows[1].payload_json["rejected_internally"] is True


def test_revise_rejected_requires_rejection():
    quote = _quote(approval_status="not_required")
    svc = _svc(quote)
    with pytest.raises(ConflictException, match="rejects"):
        svc.apply_blueprint_action(_ctx(), quote.id, "revise_rejected", {})
    assert quote.quote_revision == 1


def test_discarding_v2_restores_rejected_v1_as_rejected(monkeypatch):
    class _Tasks:
        def __init__(self, db):
            pass

        def list(self, ctx, **_):
            return []

    monkeypatch.setattr(approval_task_service, "ApprovalTaskService", _Tasks)
    quote = _quote()
    svc = _svc(quote)
    ctx = _ctx()
    svc.apply_blueprint_action(ctx, quote.id, "revise_rejected", {})

    svc.discard_current_revision(ctx, quote.id)

    assert quote.quote_revision == 1
    assert quote.quote_stage == "draft"
    assert quote.approval_status == "rejected"
    assert "revise_rejected" in QuoteService.blueprint_actions(quote)
