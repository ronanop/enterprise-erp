"""Asset → HRMS pull integration — API key with TTL; assigned IT assets."""

from __future__ import annotations

import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import get_settings
from core.exceptions import AppException, UnauthorizedException
from modules.asset.models.asset import AstAsset
from modules.asset.models.asset_assignment import AstAssetAssignment
from modules.foundation.models.config import CfgSetting
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.service.setting_service import SettingService
from modules.master_data.models.employee import MasterEmployee
from modules.platform.encryption import decrypt_field, mask_field

INTEGRATION_KEY_SETTING = "asset.integration.api_key"
INTEGRATION_BASE_PATH = "/api/v1/assets/integration"
ALLOWED_TTL_DAYS = (7, 30, 90, 180, 365)
DEFAULT_TTL_DAYS = 90


def _env_integration_key() -> str:
    return (get_settings().asset_integration_api_key or "").strip()


def _env_integration_tenant_id() -> UUID | None:
    raw = (get_settings().asset_integration_tenant_id or "").strip()
    if not raw:
        return None
    try:
        return UUID(raw)
    except ValueError as exc:
        raise AppException(
            "ASSET_INTEGRATION_TENANT_ID must be a valid UUID"
        ) from exc


def _env_integration_base_path() -> str:
    path = (get_settings().asset_integration_base_path or "").strip()
    return path or INTEGRATION_BASE_PATH


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_expires(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


class AssetIntegrationService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._settings = SettingService(db)

    def resolve_tenant_id(
        self, api_key: str | None, *, tenant_hint: UUID | None = None
    ) -> UUID:
        key = (api_key or "").strip()
        if not key:
            raise UnauthorizedException("Missing X-Asset-Integration-Key")

        # Prefer hardcoded env key (no UI / no TTL) when configured.
        env_key = _env_integration_key()
        if env_key and key == env_key:
            env_tenant = _env_integration_tenant_id()
            if env_tenant is None:
                raise AppException(
                    "ASSET_INTEGRATION_TENANT_ID is required when "
                    "ASSET_INTEGRATION_API_KEY is set"
                )
            if tenant_hint is not None and tenant_hint != env_tenant:
                raise UnauthorizedException("Invalid Asset integration key")
            return env_tenant

        stmt = select(CfgSetting).where(
            CfgSetting.setting_key == INTEGRATION_KEY_SETTING,
            CfgSetting.is_deleted.is_(False),
        )
        if tenant_hint is not None:
            stmt = stmt.where(CfgSetting.tenant_id == tenant_hint)
        rows = list(self._db.scalars(stmt).all())
        now = _utcnow()
        for row in rows:
            payload = self._decode_payload(row.setting_value)
            if not payload:
                continue
            stored = str(payload.get("key") or "").strip()
            if stored != key:
                continue
            expires_at = _parse_expires(payload.get("expires_at"))
            if expires_at is not None and expires_at <= now:
                raise UnauthorizedException("Asset integration key has expired")
            return row.tenant_id
        raise UnauthorizedException("Invalid Asset integration key")

    def get_settings(self, ctx: TenantContext) -> dict[str, Any]:
        env_key = _env_integration_key()
        env_tenant = _env_integration_tenant_id()
        env_active = bool(env_key and env_tenant and env_tenant == ctx.tenant_id)

        payload = self._load_payload(ctx.tenant_id)
        db_has_key = bool(payload and payload.get("key"))
        has_key = env_active or db_has_key
        expires_at = None if env_active else (
            _parse_expires((payload or {}).get("expires_at")) if payload else None
        )
        ttl_days = None if env_active else (
            int((payload or {}).get("ttl_days") or 0) or None
        )
        expired = bool(expires_at and expires_at <= _utcnow())
        masked = ""
        if env_active:
            masked = mask_field(env_key)
        elif db_has_key:
            masked = mask_field(str(payload["key"]))

        notes = [
            "Pull only returns active IT asset assignments.",
        ]
        if env_active:
            notes.insert(
                0,
                "API key is configured via ASSET_INTEGRATION_API_KEY "
                "(env) — no expiry; rotate by changing the env value.",
            )
        else:
            notes[0:0] = [
                "Create or rotate a key on this page; store it in the HRMS vault.",
                "Keys expire after the chosen TTL; rotate before expiry.",
            ]

        return {
            "tenant_id": str(ctx.tenant_id),
            "base_path": _env_integration_base_path(),
            "has_api_key": has_key,
            "api_key_masked": masked,
            "expires_at": expires_at.isoformat() if expires_at else None,
            "ttl_days": ttl_days,
            "expired": expired,
            "key_source": "env" if env_active else ("db" if db_has_key else None),
            "allowed_ttl_days": list(ALLOWED_TTL_DAYS),
            "auth_header": "X-Asset-Integration-Key",
            "tenant_header": "X-Tenant-Id",
            "resources": [
                {
                    "id": "health",
                    "method": "GET",
                    "path": "/health",
                    "description": "Connectivity check.",
                    "filters": [],
                },
                {
                    "id": "assigned-it-assets",
                    "method": "GET",
                    "path": "/assigned-it-assets",
                    "description": "Active IT assignments: asset_name, serial_number, employee_code, configuration.",
                    "filters": ["page", "page_size", "updated_since", "employee_code"],
                },
            ],
            "notes": notes,
        }

    def rotate_key(self, ctx: TenantContext, *, ttl_days: int | None = None) -> dict[str, Any]:
        days = int(ttl_days) if ttl_days is not None else DEFAULT_TTL_DAYS
        if days not in ALLOWED_TTL_DAYS:
            raise AppException(
                f"ttl_days must be one of {', '.join(str(d) for d in ALLOWED_TTL_DAYS)}"
            )
        key = f"ast_{secrets.token_urlsafe(32)}"
        expires_at = _utcnow() + timedelta(days=days)
        blob = json.dumps(
            {
                "key": key,
                "expires_at": expires_at.isoformat(),
                "ttl_days": days,
            }
        )
        self._settings.upsert_setting(
            tenant_id=ctx.tenant_id,
            setting_key=INTEGRATION_KEY_SETTING,
            setting_value=blob,
            value_type="json",
            updated_by=ctx.user_id,
            is_encrypted=True,
        )
        out = self.get_settings(ctx)
        out["api_key"] = key
        out["message"] = "Store this key now — it is shown only once."
        return out

    def test_key(self, ctx: TenantContext) -> dict[str, Any]:
        env_key = _env_integration_key()
        env_tenant = _env_integration_tenant_id()
        if env_key and env_tenant == ctx.tenant_id:
            key = env_key
            expires_at = None
            ttl_days = None
        else:
            payload = self._load_payload(ctx.tenant_id)
            if not payload or not payload.get("key"):
                raise AppException("Create an integration API key before testing")
            key = str(payload["key"])
            expires_at = payload.get("expires_at")
            ttl_days = payload.get("ttl_days")

        resolved = self.resolve_tenant_id(key, tenant_hint=ctx.tenant_id)
        if resolved != ctx.tenant_id:
            raise AppException("Integration key resolved to a different tenant")
        health = self.health(resolved)
        sample = self.list_assigned_it_assets(resolved, page=1, page_size=1)
        return {
            "ok": True,
            "health": health,
            "sample_total": sample["total"],
            "expires_at": expires_at,
            "ttl_days": ttl_days,
        }

    def health(self, tenant_id: UUID) -> dict[str, Any]:
        env_key = _env_integration_key()
        env_tenant = _env_integration_tenant_id()
        if env_key and env_tenant == tenant_id:
            expires_at = None
        else:
            payload = self._load_payload(tenant_id) or {}
            expires_at = _parse_expires(payload.get("expires_at"))
        return {
            "ok": True,
            "tenant_id": str(tenant_id),
            "service": "asset-integration",
            "expires_at": expires_at.isoformat() if expires_at else None,
            "checked_at": _utcnow().isoformat(),
        }

    def list_assigned_it_assets(
        self,
        tenant_id: UUID,
        *,
        page: int = 1,
        page_size: int = 100,
        updated_since: datetime | None = None,
        employee_code: str | None = None,
    ) -> dict[str, Any]:
        page = max(1, page)
        page_size = min(max(1, page_size), 500)
        stmt = (
            select(AstAssetAssignment, AstAsset, MasterEmployee)
            .join(AstAsset, AstAsset.id == AstAssetAssignment.asset_id)
            .join(MasterEmployee, MasterEmployee.id == AstAssetAssignment.employee_id)
            .where(
                AstAssetAssignment.tenant_id == tenant_id,
                AstAssetAssignment.is_deleted.is_(False),
                AstAssetAssignment.status.in_(("active", "approved")),
                AstAsset.tenant_id == tenant_id,
                AstAsset.is_deleted.is_(False),
                AstAsset.asset_domain == "IT",
                MasterEmployee.tenant_id == tenant_id,
                MasterEmployee.is_deleted.is_(False),
            )
        )
        if updated_since is not None:
            stmt = stmt.where(AstAssetAssignment.updated_at >= updated_since)
        code = (employee_code or "").strip()
        if code:
            stmt = stmt.where(MasterEmployee.employee_code.ilike(code))

        rows = list(
            self._db.execute(stmt.order_by(AstAssetAssignment.updated_at.desc())).all()
        )
        total = len(rows)
        start = (page - 1) * page_size
        page_rows = rows[start : start + page_size]
        items = [
            {
                "asset_name": asset.asset_name,
                "serial_number": asset.serial_number,
                "employee_code": emp.employee_code,
                "configuration": asset.configuration,
            }
            for _asn, asset, emp in page_rows
        ]
        return {"items": items, "total": total, "page": page, "page_size": page_size}

    def _load_payload(self, tenant_id: UUID) -> dict[str, Any] | None:
        row = self._db.scalar(
            select(CfgSetting).where(
                CfgSetting.tenant_id == tenant_id,
                CfgSetting.setting_key == INTEGRATION_KEY_SETTING,
                CfgSetting.is_deleted.is_(False),
            )
        )
        if row is None:
            return None
        return self._decode_payload(row.setting_value)

    @staticmethod
    def _decode_payload(raw_value: str | None) -> dict[str, Any] | None:
        raw = (raw_value or "").strip()
        if not raw:
            return None
        plain = (decrypt_field(raw) or raw).strip()
        try:
            data = json.loads(plain)
            if isinstance(data, dict) and data.get("key"):
                return data
        except json.JSONDecodeError:
            # Legacy plain key without TTL metadata
            return {"key": plain, "expires_at": None, "ttl_days": None}
        return None
