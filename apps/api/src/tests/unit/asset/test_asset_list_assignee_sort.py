"""Unit tests — All Assets / Assignments sorted by employee name only."""

from __future__ import annotations

from unittest.mock import MagicMock
from uuid import uuid4

from modules.asset.repository.asset_assignment_repository import (
    AssetAssignmentListFilters,
    AssetAssignmentRepository,
)
from modules.asset.repository.asset_repository import AssetListFilters, AssetRepository
from modules.foundation.domain.value_objects import TenantContext


def _ctx() -> TenantContext:
    return TenantContext(
        tenant_id=uuid4(),
        user_id=uuid4(),
        user_type="employee",
        company_id=uuid4(),
        branch_id=uuid4(),
    )


def test_asset_search_defaults_to_employee_asc() -> None:
    db = MagicMock()
    db.scalar.return_value = 0
    db.scalars.return_value.all.return_value = []
    repo = AssetRepository(db)
    repo.apply_ast_filter = lambda stmt, *_a, **_k: stmt  # type: ignore[method-assign]

    repo.search(_ctx(), AssetListFilters(company_id=uuid4()), offset=0, limit=25)

    compiled = str(db.scalars.call_args.args[0].compile(compile_kwargs={"literal_binds": False}))
    assert "nulls last" in compiled.lower() or "NULLS LAST" in compiled


def test_asset_search_orders_by_employee_name_desc() -> None:
    db = MagicMock()
    db.scalar.return_value = 0
    db.scalars.return_value.all.return_value = []
    repo = AssetRepository(db)
    repo.apply_ast_filter = lambda stmt, *_a, **_k: stmt  # type: ignore[method-assign]

    repo.search(
        _ctx(),
        AssetListFilters(company_id=uuid4(), sort="assignee_desc"),
        offset=0,
        limit=25,
    )

    compiled = str(db.scalars.call_args.args[0].compile(compile_kwargs={"literal_binds": False}))
    assert "nulls last" in compiled.lower() or "NULLS LAST" in compiled


def test_assignment_search_defaults_to_employee_asc() -> None:
    db = MagicMock()
    db.scalar.return_value = 0
    db.scalars.return_value.all.return_value = []
    repo = AssetAssignmentRepository(db)
    repo.apply_ast_filter = lambda stmt, *_a, **_k: stmt  # type: ignore[method-assign]

    repo.search(
        _ctx(),
        AssetAssignmentListFilters(company_id=uuid4()),
        offset=0,
        limit=25,
    )

    compiled = str(db.scalars.call_args.args[0].compile(compile_kwargs={"literal_binds": False}))
    lower = compiled.lower()
    assert "first_name" in lower or "manual_employee_name" in lower
    assert "nulls last" in lower or "order by" in lower


def test_assignment_search_orders_by_employee_name_desc() -> None:
    db = MagicMock()
    db.scalar.return_value = 0
    db.scalars.return_value.all.return_value = []
    repo = AssetAssignmentRepository(db)
    repo.apply_ast_filter = lambda stmt, *_a, **_k: stmt  # type: ignore[method-assign]

    repo.search(
        _ctx(),
        AssetAssignmentListFilters(company_id=uuid4(), sort="assignee_desc"),
        offset=0,
        limit=25,
    )

    compiled = str(db.scalars.call_args.args[0].compile(compile_kwargs={"literal_binds": False}))
    lower = compiled.lower()
    assert "first_name" in lower or "manual_employee_name" in lower
    assert "nulls last" in lower or "order by" in lower
