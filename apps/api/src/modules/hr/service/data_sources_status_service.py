"""Aggregate connectivity status for Superadmin Data Sources panel."""

from __future__ import annotations

from datetime import datetime, timezone
from urllib.parse import urlparse

from core.config import settings
from core.infra_health import probe_infrastructure
from core.infra_resolve import ACTIVE_INFRA_SOURCE


def _host_only(url: str) -> str:
    text = (url or "").strip()
    if not text:
        return ""
    try:
        parsed = urlparse(text if "://" in text else f"https://{text}")
        return parsed.netloc or parsed.path or text
    except Exception:
        return text


def _ess_status() -> dict:
    enabled = bool(settings.ess_integration_enabled)
    base = (settings.ess_integration_base_url or "").strip()
    host = _host_only(base)
    resources_raw = settings.ess_integration_resources or ""
    resources = [p.strip() for p in resources_raw.split(",") if p.strip()]
    remote_tenant = (settings.ess_integration_tenant_id or "").strip()
    local_tenant = (settings.ess_integration_local_tenant_id or "").strip() or remote_tenant
    cursors: dict[str, str | None] = {}
    if local_tenant:
        from modules.ess.integration import cursors as ess_cursors

        for resource in ("attendance", "leave-requests"):
            cursors[resource] = ess_cursors.get_cursor(local_tenant, resource)

    if not enabled:
        return {
            "id": "ess",
            "label": "ESS",
            "ok": True,
            "status": "disabled",
            "detail": "ESS_INTEGRATION_ENABLED is false",
            "target": host or "(not configured)",
            "enabled": False,
            "host": host,
            "resources": resources,
            "interval_seconds": float(settings.ess_integration_interval_seconds or 0),
            "cursors": cursors,
            "error": None,
        }

    if not base or not (settings.ess_integration_api_key or "").strip() or not remote_tenant:
        return {
            "id": "ess",
            "label": "ESS",
            "ok": False,
            "status": "down",
            "detail": "Base URL, API key, or tenant id missing",
            "target": host or "(incomplete config)",
            "enabled": True,
            "host": host,
            "resources": resources,
            "interval_seconds": float(settings.ess_integration_interval_seconds or 0),
            "cursors": cursors,
            "error": "Incomplete ESS integration configuration",
        }

    try:
        from modules.ess.integration.client import EssIntegrationClient

        health = EssIntegrationClient().health()
        ok = bool(health.get("ok", True)) if isinstance(health, dict) else True
        detail = "remote health ok"
        if isinstance(health, dict):
            checked = health.get("checked_at") or health.get("service")
            if checked:
                detail = f"remote health ok · {checked}"
        return {
            "id": "ess",
            "label": "ESS",
            "ok": ok,
            "status": "ok" if ok else "down",
            "detail": detail,
            "target": host,
            "enabled": True,
            "host": host,
            "resources": resources,
            "interval_seconds": float(settings.ess_integration_interval_seconds or 0),
            "cursors": cursors,
            "error": None if ok else detail,
        }
    except Exception as exc:
        err = str(exc)[:240]
        return {
            "id": "ess",
            "label": "ESS",
            "ok": False,
            "status": "down",
            "detail": err,
            "target": host,
            "enabled": True,
            "host": host,
            "resources": resources,
            "interval_seconds": float(settings.ess_integration_interval_seconds or 0),
            "cursors": cursors,
            "error": err,
        }


def build_data_sources_status() -> dict:
    checked_at = datetime.now(timezone.utc).isoformat()
    api_card = {
        "id": "api",
        "label": "API",
        "ok": True,
        "status": "ok",
        "detail": f"{settings.app_name} v{settings.app_version} · {settings.environment}",
        "target": f"env={settings.environment}",
    }
    id_map = {
        "postgres": ("database", "Database"),
        "redis": ("redis", "Redis"),
        "minio": ("storage", "Storage"),
        "rabbitmq": ("queue", "Queue"),
    }
    by_id: dict[str, dict] = {}
    for row in probe_infrastructure():
        raw_id = str(row.get("id"))
        if raw_id not in id_map:
            continue
        new_id, label = id_map[raw_id]
        item = dict(row)
        item["id"] = new_id
        item["label"] = label
        by_id[new_id] = item

    ess = _ess_status()
    sources: list[dict] = [api_card]
    for key in ("database", "redis", "storage", "queue"):
        if key in by_id:
            sources.append(by_id[key])
    sources.append(ess)

    overall_ok = all(bool(s.get("ok")) for s in sources if s.get("status") != "disabled")
    return {
        "checked_at": checked_at,
        "infra_source": ACTIVE_INFRA_SOURCE,
        "overall_ok": overall_ok,
        "sources": sources,
        "ess": {
            "enabled": ess.get("enabled"),
            "host": ess.get("host"),
            "resources": ess.get("resources") or [],
            "interval_seconds": ess.get("interval_seconds"),
            "cursors": ess.get("cursors") or {},
            "error": ess.get("error"),
            "status": ess.get("status"),
            "can_pull": bool(ess.get("enabled")) and ess.get("status") != "disabled",
        },
    }
