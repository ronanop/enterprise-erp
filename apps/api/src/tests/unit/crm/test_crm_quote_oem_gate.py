"""Quote create must not dead-end when ``oem_quote_attached`` drifted from the blueprint state."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest

from core.exceptions import ConflictException
from modules.crm.service.quote_service import QuoteService


class _Reached(Exception):
    """Raised right after the OEM/state gate to prove the gate passed."""


class _Db:
    def flush(self) -> None:
        return None


class _Leads:
    def get(self, ctx, lead_id):  # noqa: ANN001
        raise _Reached


def _svc(opp, *, has_file: bool) -> QuoteService:
    svc = QuoteService.__new__(QuoteService)
    svc._db = _Db()
    svc._leads = _Leads()
    svc._get_opportunity = lambda ctx, oid: opp  # type: ignore[method-assign]
    svc._has_vendor_quote_file = lambda ctx, o: has_file  # type: ignore[method-assign]
    return svc


def _opp(state: str, flag: bool):
    return SimpleNamespace(
        id=uuid4(),
        blueprint_state=state,
        oem_quote_attached=flag,
        locked=False,
        lead_id=uuid4(),
        version=1,
        updated_at=None,
        updated_by=None,
    )


def _create(svc: QuoteService):
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    return svc.create(ctx, opportunity_id=uuid4(), branch_id=uuid4())


def test_quote_ready_with_drifted_flag_is_healed_and_passes_gate():
    opp = _opp("quote_ready", False)
    with pytest.raises(_Reached):
        _create(_svc(opp, has_file=False))
    assert opp.oem_quote_attached is True


def test_quote_in_progress_with_drifted_flag_passes_gate():
    opp = _opp("quote_in_progress", False)
    with pytest.raises(_Reached):
        _create(_svc(opp, has_file=False))
    assert opp.oem_quote_attached is True


def test_wrong_state_without_file_still_blocked():
    opp = _opp("oem_pending", False)
    with pytest.raises(ConflictException, match="OEM quote is attached"):
        _create(_svc(opp, has_file=False))
    assert opp.oem_quote_attached is False


def test_wrong_state_with_file_still_blocked_by_state():
    opp = _opp("oem_pending", False)
    with pytest.raises(ConflictException, match="quote_ready"):
        _create(_svc(opp, has_file=True))
