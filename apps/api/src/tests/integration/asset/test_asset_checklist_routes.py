"""HTTP-level integration tests for checklist routes (FP-ASSET-014)."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from database.session import get_db as session_get_db
from main import create_app
from modules.asset.dependencies import get_db as asset_get_db
from modules.asset.models.asset import AstAsset
from modules.asset.models.asset_category import AstAssetCategory
from modules.asset.models.asset_checklist import AstAssetChecklist
from modules.foundation.dependencies import get_tenant_context
from modules.foundation.domain.value_objects import TenantContext

BASE = "/api/v1/assets/asset-checklists"
ITEMS_READY = {
    "items": [{"label": "Inspect housing", "required": True, "result": "pass"}],
}


@pytest.fixture
def route_ids() -> dict[str, object]:
    return {
        "tenant_id": uuid4(),
        "company_id": uuid4(),
        "other_company_id": uuid4(),
        "other_tenant_id": uuid4(),
        "branch_id": uuid4(),
        "user_id": uuid4(),
        "category_id": uuid4(),
    }


@pytest.fixture
def route_db():
    raw = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(raw, "connect")
    def _fk_off(dbapi_conn, _record) -> None:  # noqa: ANN001
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=OFF")
        cursor.close()

    engine = raw.execution_options(
        schema_translate_map={"asset": None, "foundation": None, "master": None}
    )
    for table in [
        AstAssetCategory.__table__,
        AstAsset.__table__,
        AstAssetChecklist.__table__,
    ]:
        table.create(bind=engine, checkfirst=True)
    session = sessionmaker(bind=engine, autocommit=False, autoflush=False)()
    try:
        yield session
        session.rollback()
    finally:
        session.close()
        raw.dispose()


def _ctx(
    ids: dict[str, object],
    *,
    tenant_id=None,
    company_id=None,
    user_type: str = "employee",
) -> TenantContext:
    return TenantContext(
        tenant_id=tenant_id or ids["tenant_id"],
        user_id=ids["user_id"],
        user_type=user_type,
        company_id=company_id or ids["company_id"],
        branch_id=ids["branch_id"],
    )


def _insert_asset(
    db: Session,
    ids: dict[str, object],
    *,
    company_id=None,
    tenant_id=None,
) -> AstAsset:
    now = datetime.now(timezone.utc)
    category = AstAssetCategory(
        id=ids["category_id"],
        tenant_id=tenant_id or ids["tenant_id"],
        company_id=company_id or ids["company_id"],
        category_code="IT",
        category_name="IT Equipment",
        status="active",
        is_deleted=False,
        version=1,
        created_at=now,
        updated_at=now,
        created_by=ids["user_id"],
        updated_by=ids["user_id"],
    )
    db.merge(category)
    code = f"AST-{uuid4().hex[:8]}"
    asset = AstAsset(
        id=uuid4(),
        tenant_id=tenant_id or ids["tenant_id"],
        company_id=company_id or ids["company_id"],
        branch_id=ids["branch_id"],
        document_number=code,
        asset_code=code,
        asset_name="Route Asset",
        asset_category_id=ids["category_id"],
        asset_type="fixed",
        currency_code="USD",
        purchase_cost=Decimal("10000"),
        salvage_value=Decimal("0"),
        current_book_value=Decimal("10000"),
        useful_life_months=12,
        depreciation_method="straight_line",
        purchase_date=date(2026, 1, 1),
        is_shared=False,
        status="active",
        is_deleted=False,
        version=1,
        created_at=now,
        updated_at=now,
        created_by=ids["user_id"],
        updated_by=ids["user_id"],
    )
    db.add(asset)
    db.flush()
    return asset


@contextmanager
def _authed_client(route_db: Session, ctx: TenantContext):
    app = create_app()

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=True,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            yield client
    finally:
        app.dependency_overrides.clear()


def test_list_requires_authentication() -> None:
    client = TestClient(create_app())
    response = client.get(BASE)
    assert response.status_code == 401


def test_create_requires_authentication() -> None:
    client = TestClient(create_app())
    response = client.post(
        BASE,
        json={
            "asset_id": str(uuid4()),
            "checklist_code": "CHK-HTTP",
            "checklist_name": "HTTP",
        },
    )
    assert response.status_code == 401


def test_list_requires_read_permission(route_db: Session, route_ids: dict[str, object]) -> None:
    app = create_app()
    ctx = _ctx(route_ids)

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=False,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            response = client.get(BASE)
        assert response.status_code == 403
        assert "asset.checklist:read" in response.json()["message"]
    finally:
        app.dependency_overrides.clear()


def test_create_requires_create_permission(route_db: Session, route_ids: dict[str, object]) -> None:
    app = create_app()
    ctx = _ctx(route_ids)

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=False,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            response = client.post(
                BASE,
                json={
                    "asset_id": str(uuid4()),
                    "checklist_code": "CHK-FORBIDDEN",
                    "checklist_name": "Forbidden",
                },
            )
        assert response.status_code == 403
        assert "asset.checklist:create" in response.json()["message"]
    finally:
        app.dependency_overrides.clear()


def test_create_success_and_complete(route_db: Session, route_ids: dict[str, object]) -> None:
    ctx = _ctx(route_ids)
    asset = _insert_asset(route_db, route_ids)
    with (
        _authed_client(route_db, ctx) as client,
        patch(
            "modules.platform.compat.audit_facade.PlatformAuditFacade.log_entity_change",
            return_value=None,
        ),
    ):
        create_resp = client.post(
            BASE,
            json={
                "asset_id": str(asset.id),
                "checklist_code": "CHK-HTTP-001",
                "checklist_name": "HTTP checklist",
                "items_json": ITEMS_READY,
                "status": "completed",
            },
        )
        assert create_resp.status_code == 200
        body = create_resp.json()["data"]
        assert body["status"] == "draft"
        row_id = body["id"]
        complete_resp = client.post(f"{BASE}/{row_id}/complete")
    assert complete_resp.status_code == 200
    assert complete_resp.json()["data"]["status"] == "completed"


def test_create_rejects_invalid_payload(route_db: Session, route_ids: dict[str, object]) -> None:
    ctx = _ctx(route_ids)
    with _authed_client(route_db, ctx) as client:
        response = client.post(
            BASE,
            json={
                "checklist_code": "",
                "checklist_name": "Missing parent",
            },
        )
    assert response.status_code == 422


def test_list_returns_paginated_result(route_db: Session, route_ids: dict[str, object]) -> None:
    ctx = _ctx(route_ids)
    asset = _insert_asset(route_db, route_ids)
    with (
        _authed_client(route_db, ctx) as client,
        patch(
            "modules.platform.compat.audit_facade.PlatformAuditFacade.log_entity_change",
            return_value=None,
        ),
    ):
        client.post(
            BASE,
            json={
                "asset_id": str(asset.id),
                "checklist_code": "CHK-LIST",
                "checklist_name": "List me",
            },
        )
        list_resp = client.get(BASE)
    payload = list_resp.json()["data"]
    assert "items" in payload
    assert payload["total"] >= 1


def test_tenant_isolation(route_db: Session, route_ids: dict[str, object]) -> None:
    asset = _insert_asset(route_db, route_ids)
    owner_ctx = _ctx(route_ids)
    with (
        _authed_client(route_db, owner_ctx) as client,
        patch(
            "modules.platform.compat.audit_facade.PlatformAuditFacade.log_entity_change",
            return_value=None,
        ),
    ):
        create_resp = client.post(
            BASE,
            json={
                "asset_id": str(asset.id),
                "checklist_code": "CHK-TENANT",
                "checklist_name": "Tenant scoped",
            },
        )
        row_id = create_resp.json()["data"]["id"]
    other_ctx = _ctx(route_ids, tenant_id=route_ids["other_tenant_id"])
    with _authed_client(route_db, other_ctx) as client:
        list_resp = client.get(BASE)
        get_resp = client.get(f"{BASE}/{row_id}")
    assert list_resp.json()["data"]["total"] == 0
    assert get_resp.status_code == 404


def test_company_isolation_on_create_employee_returns_not_found(
    route_db: Session, route_ids: dict[str, object]
) -> None:
    asset = _insert_asset(route_db, route_ids, company_id=route_ids["company_id"])
    other_ctx = _ctx(route_ids, company_id=route_ids["other_company_id"])
    with _authed_client(route_db, other_ctx) as client:
        response = client.post(
            BASE,
            json={
                "asset_id": str(asset.id),
                "checklist_code": "CHK-COMPANY",
                "checklist_name": "Wrong company",
            },
        )
    assert response.status_code == 404


@pytest.mark.parametrize("user_type", ["tenant_admin", "super_admin"])
def test_company_mismatch_on_create_returns_422_for_privileged_users(
    route_db: Session, route_ids: dict[str, object], user_type: str
) -> None:
    asset = _insert_asset(route_db, route_ids, company_id=route_ids["company_id"])
    ctx = _ctx(route_ids, company_id=route_ids["other_company_id"], user_type=user_type)
    with _authed_client(route_db, ctx) as client:
        response = client.post(
            BASE,
            json={
                "company_id": str(route_ids["other_company_id"]),
                "asset_id": str(asset.id),
                "checklist_code": "CHK-ADMIN-CO",
                "checklist_name": "Admin mismatch",
            },
        )
    assert response.status_code == 422
    assert response.json()["success"] is False
    assert "does not belong to this company" in response.json()["message"]


def _create_draft_checklist(route_db: Session, route_ids: dict[str, object]) -> str:
    ctx = _ctx(route_ids)
    asset = _insert_asset(route_db, route_ids)
    with (
        _authed_client(route_db, ctx) as client,
        patch(
            "modules.platform.compat.audit_facade.PlatformAuditFacade.log_entity_change",
            return_value=None,
        ),
    ):
        create_resp = client.post(
            BASE,
            json={
                "asset_id": str(asset.id),
                "checklist_code": f"CHK-RBAC-{uuid4().hex[:6]}",
                "checklist_name": "RBAC draft",
                "items_json": ITEMS_READY,
            },
        )
    assert create_resp.status_code == 200
    return create_resp.json()["data"]["id"]


def test_update_requires_update_permission(route_db: Session, route_ids: dict[str, object]) -> None:
    row_id = _create_draft_checklist(route_db, route_ids)
    app = create_app()
    ctx = _ctx(route_ids)

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=False,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            response = client.patch(
                f"{BASE}/{row_id}",
                json={"checklist_name": "Denied", "version": 1},
            )
        assert response.status_code == 403
        assert "asset.checklist:update" in response.json()["message"]
    finally:
        app.dependency_overrides.clear()


def test_complete_requires_update_permission(
    route_db: Session, route_ids: dict[str, object]
) -> None:
    row_id = _create_draft_checklist(route_db, route_ids)
    app = create_app()
    ctx = _ctx(route_ids)

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=False,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            response = client.post(f"{BASE}/{row_id}/complete")
        assert response.status_code == 403
        assert "asset.checklist:update" in response.json()["message"]
    finally:
        app.dependency_overrides.clear()


def test_cancel_requires_update_permission(route_db: Session, route_ids: dict[str, object]) -> None:
    row_id = _create_draft_checklist(route_db, route_ids)
    app = create_app()
    ctx = _ctx(route_ids)

    def override_db():
        try:
            yield route_db
        finally:
            pass

    app.dependency_overrides[session_get_db] = override_db
    app.dependency_overrides[asset_get_db] = override_db
    app.dependency_overrides[get_tenant_context] = lambda: ctx
    client = TestClient(app)
    try:
        with (
            patch(
                "modules.foundation.dependencies.RBACService.has_permission",
                return_value=False,
            ),
            patch(
                "modules.foundation.dependencies._module_assignment_unlocks",
                return_value=False,
            ),
        ):
            response = client.post(f"{BASE}/{row_id}/cancel")
        assert response.status_code == 403
        assert "asset.checklist:update" in response.json()["message"]
    finally:
        app.dependency_overrides.clear()
