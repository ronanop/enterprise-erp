"""Tenant Approval SLA settings — due windows + breach alerts for My Jobs."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException, ValidationException
from modules.foundation.domain.approval_sla_catalog import (
    APPROVAL_SLA_BY_CRM_ACTION,
    APPROVAL_SLA_BY_KEY,
    APPROVAL_SLA_CATALOG,
    MODULE_LABELS,
    SETTING_KEY,
    ApprovalSlaType,
)
from modules.foundation.domain.erp_modules import ADMIN_USER_TYPES
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.repository.setting_repository import SettingRepository
from modules.platform.compat.audit_facade import PlatformAuditFacade


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _clamp_int(value: Any, *, lo: int, hi: int, field: str) -> int:
    try:
        n = int(value)
    except (TypeError, ValueError) as exc:
        raise ValidationException(f"{field} must be an integer") from exc
    if n < lo or n > hi:
        raise ValidationException(f"{field} must be between {lo} and {hi}")
    return n


def _duration(days: int, hours: int, minutes: int) -> timedelta:
    total = timedelta(days=days, hours=hours, minutes=minutes)
    if total.total_seconds() <= 0:
        raise ValidationException("SLA duration must be greater than zero")
    return total


class ApprovalSlaService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = SettingRepository(db)
        self._audit = PlatformAuditFacade(db)

    def _require_erp_admin(self, ctx: TenantContext) -> None:
        if ctx.user_type not in ADMIN_USER_TYPES:
            raise ForbiddenException("Only ERP admins can manage Approval Settings")

    def _default_item(self, meta: ApprovalSlaType) -> dict[str, Any]:
        item: dict[str, Any] = {
            "key": meta.key,
            "label": meta.label,
            "module": meta.module,
            "module_label": MODULE_LABELS.get(meta.module, meta.module),
            "description": meta.description,
            "has_response_sla": meta.has_response_sla,
            "crm_action": meta.crm_action,
            "enabled": True,
            "due_days": meta.default_due_days,
            "due_hours": meta.default_due_hours,
            "due_minutes": meta.default_due_minutes,
            "alert_email": True,
            "alert_in_app": True,
            "response_hours": meta.default_response_hours,
            "response_minutes": meta.default_response_minutes,
        }
        return item

    def _overlay_map(self, tenant_id: UUID) -> dict[str, dict[str, Any]]:
        row = self._repo.get_by_key(tenant_id, SETTING_KEY)
        if row is None or not (row.setting_value or "").strip():
            return {}
        try:
            raw = json.loads(row.setting_value)
        except json.JSONDecodeError:
            return {}
        items = raw.get("items") if isinstance(raw, dict) else None
        if not isinstance(items, list):
            return {}
        out: dict[str, dict[str, Any]] = {}
        for entry in items:
            if not isinstance(entry, dict):
                continue
            key = str(entry.get("key") or "").strip()
            if key in APPROVAL_SLA_BY_KEY:
                out[key] = entry
        return out

    def list_effective(self, ctx: TenantContext, *, require_admin: bool = True) -> list[dict[str, Any]]:
        if require_admin:
            self._require_erp_admin(ctx)
        overlay = self._overlay_map(ctx.tenant_id)
        rows: list[dict[str, Any]] = []
        for meta in APPROVAL_SLA_CATALOG:
            base = self._default_item(meta)
            saved = overlay.get(meta.key) or {}
            if "enabled" in saved:
                base["enabled"] = bool(saved["enabled"])
            for field in ("due_days", "due_hours", "due_minutes"):
                if field in saved and saved[field] is not None:
                    base[field] = int(saved[field])
            if meta.has_response_sla:
                if saved.get("response_hours") is not None:
                    base["response_hours"] = int(saved["response_hours"])
                if saved.get("response_minutes") is not None:
                    base["response_minutes"] = int(saved["response_minutes"])
            if "alert_email" in saved:
                base["alert_email"] = bool(saved["alert_email"])
            if "alert_in_app" in saved:
                base["alert_in_app"] = bool(saved["alert_in_app"])
            rows.append(base)
        return rows

    def get_item_for_action(self, tenant_id: UUID, action: str | None) -> dict[str, Any] | None:
        if not action:
            return None
        meta = APPROVAL_SLA_BY_CRM_ACTION.get(action)
        if meta is None:
            return None
        overlay = self._overlay_map(tenant_id).get(meta.key) or {}
        base = self._default_item(meta)
        if "enabled" in overlay:
            base["enabled"] = bool(overlay["enabled"])
        for field in ("due_days", "due_hours", "due_minutes"):
            if field in overlay and overlay[field] is not None:
                base[field] = int(overlay[field])
        if meta.has_response_sla:
            if overlay.get("response_hours") is not None:
                base["response_hours"] = int(overlay["response_hours"])
            if overlay.get("response_minutes") is not None:
                base["response_minutes"] = int(overlay["response_minutes"])
        if "alert_email" in overlay:
            base["alert_email"] = bool(overlay["alert_email"])
        if "alert_in_app" in overlay:
            base["alert_in_app"] = bool(overlay["alert_in_app"])
        return base

    def deadlines_for(
        self,
        tenant_id: UUID,
        action: str | None,
        *,
        created_at: datetime | None = None,
    ) -> dict[str, datetime]:
        """Return due_at / response_due_at for a CRM approval action."""
        item = self.get_item_for_action(tenant_id, action)
        if item is None or not item.get("enabled", True):
            return {}
        start = created_at or _utcnow()
        if start.tzinfo is None:
            start = start.replace(tzinfo=timezone.utc)
        due = _duration(
            int(item.get("due_days") or 0),
            int(item.get("due_hours") or 0),
            int(item.get("due_minutes") or 0),
        )
        out: dict[str, datetime] = {"due_at": start + due}
        meta = APPROVAL_SLA_BY_CRM_ACTION.get(action or "")
        if meta and meta.has_response_sla:
            rh = int(item.get("response_hours") or 0)
            rm = int(item.get("response_minutes") or 0)
            if rh or rm:
                out["response_due_at"] = start + timedelta(hours=rh, minutes=rm)
        return out

    def replace_all(self, ctx: TenantContext, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        self._require_erp_admin(ctx)
        if not isinstance(items, list):
            raise ValidationException("items must be a list")
        cleaned: list[dict[str, Any]] = []
        seen: set[str] = set()
        for raw in items:
            if not isinstance(raw, dict):
                raise ValidationException("Each SLA item must be an object")
            key = str(raw.get("key") or "").strip()
            meta = APPROVAL_SLA_BY_KEY.get(key)
            if meta is None:
                raise ValidationException(f"Unknown approval type '{key}'")
            if key in seen:
                raise ValidationException(f"Duplicate approval type '{key}'")
            seen.add(key)
            due_days = _clamp_int(raw.get("due_days", meta.default_due_days), lo=0, hi=365, field="due_days")
            due_hours = _clamp_int(raw.get("due_hours", meta.default_due_hours), lo=0, hi=168, field="due_hours")
            due_minutes = _clamp_int(
                raw.get("due_minutes", meta.default_due_minutes), lo=0, hi=59, field="due_minutes"
            )
            _duration(due_days, due_hours, due_minutes)
            entry: dict[str, Any] = {
                "key": key,
                "enabled": bool(raw.get("enabled", True)),
                "due_days": due_days,
                "due_hours": due_hours,
                "due_minutes": due_minutes,
                "alert_email": bool(raw.get("alert_email", True)),
                "alert_in_app": bool(raw.get("alert_in_app", True)),
            }
            if meta.has_response_sla:
                rh = _clamp_int(
                    raw.get("response_hours", meta.default_response_hours or 0),
                    lo=0,
                    hi=168,
                    field="response_hours",
                )
                rm = _clamp_int(
                    raw.get("response_minutes", meta.default_response_minutes or 0),
                    lo=0,
                    hi=59,
                    field="response_minutes",
                )
                if rh == 0 and rm == 0:
                    raise ValidationException(f"{meta.label}: response window must be greater than zero")
                entry["response_hours"] = rh
                entry["response_minutes"] = rm
            cleaned.append(entry)

        # Keep unset catalog keys at defaults by only storing overrides that were submitted;
        # if client sends full catalog (UI does), all keys are present.
        payload = json.dumps({"items": cleaned}, separators=(",", ":"))
        row = self._repo.upsert(
            tenant_id=ctx.tenant_id,
            setting_key=SETTING_KEY,
            setting_value=payload,
            value_type="json",
            scope="tenant",
            updated_by=ctx.user_id,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="cfg_setting",
            entity_id=row.id,
            operation="update",
            performed_by=ctx.user_id,
            new_value={"setting_key": SETTING_KEY, "item_count": len(cleaned)},
        )
        return self.list_effective(ctx, require_admin=True)

    def reset_defaults(self, ctx: TenantContext) -> list[dict[str, Any]]:
        self._require_erp_admin(ctx)
        prior = self._repo.get_by_key(ctx.tenant_id, SETTING_KEY)
        self._repo.soft_delete(ctx.tenant_id, SETTING_KEY, deleted_by=ctx.user_id)
        if prior is not None:
            self._audit.log_entity_change(
                tenant_id=ctx.tenant_id,
                entity_name="cfg_setting",
                entity_id=prior.id,
                operation="reset",
                performed_by=ctx.user_id,
                new_value={"setting_key": SETTING_KEY},
            )
        return self.list_effective(ctx, require_admin=True)
