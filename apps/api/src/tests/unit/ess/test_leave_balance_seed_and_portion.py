"""ESS leave: HRMS balance seed + half-day portion → 0.5 days."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from core.exceptions import AppException
from modules.ess.service import EssService
from modules.hr.service.leave_service import LeaveRequestService


def test_half_day_portion_sets_half_day_count() -> None:
    svc = LeaveRequestService(MagicMock())
    svc._scope = MagicMock()
    svc._scope.resolve_company_id.return_value = uuid4()
    svc._master = MagicMock()
    leave_type = SimpleNamespace(id=uuid4(), status="active", monthly_credit_days=None)
    svc._types = MagicMock()
    svc._types.get.return_value = leave_type
    svc._apply_sandwich_days = MagicMock(return_value=Decimal("1"))
    svc._find_open_balance = MagicMock(return_value=None)
    svc._numbers = MagicMock()
    svc._numbers.generate.return_value = "LR-TEST-1"
    created = SimpleNamespace(id=uuid4(), days_count=Decimal("0.5"))
    svc._repo = MagicMock()
    svc._repo.create.return_value = created

    day = date(2026, 12, 10)
    out = svc.create(
        MagicMock(),
        branch_id=uuid4(),
        employee_id=uuid4(),
        company_id=uuid4(),
        leave_type_id=leave_type.id,
        start_date=day,
        end_date=day,
        days_count=Decimal("1"),
        portion="first_half",
        reason="test",
    )
    assert out is created
    kwargs = svc._repo.create.call_args.kwargs
    assert kwargs["days_count"] == Decimal("0.5")
    assert "portion" not in kwargs


def test_half_day_portion_rejects_multi_day() -> None:
    svc = LeaveRequestService(MagicMock())
    svc._scope = MagicMock()
    svc._scope.resolve_company_id.return_value = uuid4()
    svc._master = MagicMock()
    leave_type = SimpleNamespace(id=uuid4(), status="active")
    svc._types = MagicMock()
    svc._types.get.return_value = leave_type
    svc._apply_sandwich_days = MagicMock(return_value=Decimal("2"))

    with pytest.raises(AppException, match="Half-day leave"):
        svc.create(
            MagicMock(),
            branch_id=uuid4(),
            employee_id=uuid4(),
            company_id=uuid4(),
            leave_type_id=leave_type.id,
            start_date=date(2026, 12, 10),
            end_date=date(2026, 12, 11),
            days_count=Decimal("2"),
            portion="second_half",
        )


def test_ensure_leave_balance_from_hrms_seeds_when_missing() -> None:
    db = MagicMock()
    emp = SimpleNamespace(
        id=uuid4(),
        company_id=uuid4(),
        branch_id=uuid4(),
    )
    leave_type_id = uuid4()
    lt = SimpleNamespace(
        id=leave_type_id,
        leave_type_code="CL",
        is_deleted=False,
    )
    profile = SimpleNamespace(
        leave_balances=[
            {
                "leave_type_code": "CL",
                "leave_type_name": "Casual Leave",
                "opening_balance": 2,
                "accrued": 0,
                "used": 0,
                "closing_balance": 2,
            }
        ]
    )

    ess = EssService(db)
    ess._leave_balances = MagicMock()
    ess._leave_balances.list.return_value = []
    db.get.return_value = lt
    db.scalar.return_value = profile

    created: list[dict] = []

    class _BalSvc:
        def __init__(self, _db):
            pass

        def create(self, _ctx, **kwargs):
            created.append(kwargs)
            return SimpleNamespace(**kwargs)

    with patch(
        "modules.hr.service.leave_service.LeaveBalanceService",
        _BalSvc,
    ):
        ctx = MagicMock()
        ctx.tenant_id = uuid4()
        ess._ensure_leave_balance_from_hrms(
            ctx,
            emp=emp,
            leave_type_id=leave_type_id,
            start_date=date(2026, 12, 10),
        )

    assert len(created) == 1
    assert created[0]["leave_type_id"] == leave_type_id
    assert created[0]["balance_year"] == 2026
    assert created[0]["closing_balance"] == Decimal("2")
    assert created[0]["status"] == "open"


def test_ensure_leave_balance_skips_when_open_exists() -> None:
    db = MagicMock()
    emp = SimpleNamespace(id=uuid4(), company_id=uuid4(), branch_id=uuid4())
    leave_type_id = uuid4()
    ess = EssService(db)
    ess._leave_balances = MagicMock()
    ess._leave_balances.list.return_value = [
        SimpleNamespace(
            leave_type_id=leave_type_id,
            balance_year=2026,
            status="open",
            is_deleted=False,
        )
    ]
    ess._ensure_leave_balance_from_hrms(
        MagicMock(tenant_id=uuid4()),
        emp=emp,
        leave_type_id=leave_type_id,
        start_date=date(2026, 12, 10),
    )
    db.get.assert_not_called()
    db.scalar.assert_not_called()
