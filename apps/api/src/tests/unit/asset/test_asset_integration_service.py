"""Unit tests — Asset → HRMS assigned IT assets integration (API key + TTL)."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from core.exceptions import AppException, UnauthorizedException
from modules.asset.service.integration_service import (
    ALLOWED_TTL_DAYS,
    AssetIntegrationService,
)


def test_rotate_key_rejects_invalid_ttl() -> None:
    svc = AssetIntegrationService(MagicMock())
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())
    with pytest.raises(AppException):
        svc.rotate_key(ctx, ttl_days=12)


def test_rotate_key_stores_encrypted_payload_with_ttl() -> None:
    db = MagicMock()
    svc = AssetIntegrationService(db)
    ctx = SimpleNamespace(tenant_id=uuid4(), user_id=uuid4())

    with patch.object(svc._settings, "upsert_setting") as upsert:
        with patch.object(svc, "get_settings", return_value={"has_api_key": True}):
            out = svc.rotate_key(ctx, ttl_days=30)

    assert "api_key" in out
    assert out["api_key"].startswith("ast_")
    upsert.assert_called_once()
    kwargs = upsert.call_args.kwargs
    assert kwargs["setting_key"] == "asset.integration.api_key"
    assert kwargs["is_encrypted"] is True
    blob = json.loads(kwargs["setting_value"])
    assert blob["ttl_days"] == 30
    assert blob["key"] == out["api_key"]
    expires = datetime.fromisoformat(blob["expires_at"])
    assert expires > datetime.now(timezone.utc)


def test_resolve_tenant_rejects_expired_key() -> None:
    tenant_id = uuid4()
    key = "ast_expired_test_key"
    expires = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    payload = json.dumps({"key": key, "expires_at": expires, "ttl_days": 7})

    row = SimpleNamespace(tenant_id=tenant_id, setting_value=payload)
    db = MagicMock()
    db.scalars.return_value.all.return_value = [row]
    svc = AssetIntegrationService(db)

    with patch(
        "modules.asset.service.integration_service.decrypt_field",
        return_value=payload,
    ):
        with pytest.raises(UnauthorizedException, match="expired"):
            svc.resolve_tenant_id(key, tenant_hint=tenant_id)


def test_list_assigned_it_assets_maps_four_fields() -> None:
    tenant_id = uuid4()
    asn = SimpleNamespace(id=uuid4(), updated_at=datetime.now(timezone.utc))
    asset = SimpleNamespace(
        asset_name="Laptop - DELL",
        serial_number="SN-1",
        configuration="i5 16/512",
    )
    emp = SimpleNamespace(employee_code="CT5249")

    db = MagicMock()
    db.execute.return_value.all.return_value = [(asn, asset, emp)]
    svc = AssetIntegrationService(db)

    data = svc.list_assigned_it_assets(tenant_id, page=1, page_size=10)
    assert data["total"] == 1
    assert data["items"] == [
        {
            "asset_name": "Laptop - DELL",
            "serial_number": "SN-1",
            "employee_code": "CT5249",
            "configuration": "i5 16/512",
        }
    ]


def test_allowed_ttl_days_catalog() -> None:
    assert 90 in ALLOWED_TTL_DAYS
    assert 7 in ALLOWED_TTL_DAYS


def test_resolve_tenant_accepts_env_api_key() -> None:
    tenant_id = uuid4()
    key = "ast_env_hardcoded_key"
    db = MagicMock()
    svc = AssetIntegrationService(db)

    with patch(
        "modules.asset.service.integration_service.get_settings",
        return_value=SimpleNamespace(
            asset_integration_api_key=key,
            asset_integration_tenant_id=str(tenant_id),
            asset_integration_base_path="/api/v1/assets/integration",
        ),
    ):
        assert svc.resolve_tenant_id(key) == tenant_id
        db.scalars.assert_not_called()


def test_resolve_tenant_env_key_rejects_mismatched_tenant_hint() -> None:
    tenant_id = uuid4()
    key = "ast_env_hardcoded_key"
    svc = AssetIntegrationService(MagicMock())

    with patch(
        "modules.asset.service.integration_service.get_settings",
        return_value=SimpleNamespace(
            asset_integration_api_key=key,
            asset_integration_tenant_id=str(tenant_id),
            asset_integration_base_path="/api/v1/assets/integration",
        ),
    ):
        with pytest.raises(UnauthorizedException):
            svc.resolve_tenant_id(key, tenant_hint=uuid4())
