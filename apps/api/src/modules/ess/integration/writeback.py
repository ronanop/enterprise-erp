"""Best-effort status writeback to remote ESS Integration API after local approve/reject."""

from __future__ import annotations

import logging
from typing import Any

import httpx

from core.config import settings
from modules.ess.integration.employee_resolve import extract_remote_id

logger = logging.getLogger(__name__)

_TIMEOUT = httpx.Timeout(12.0, connect=5.0)

# Local resource → remote path segment
_RESOURCE_PATH = {
    "on_duty": "on-duty-requests",
    "on-duty-requests": "on-duty-requests",
    "wfh": "wfh-requests",
    "wfh-requests": "wfh-requests",
    "leave": "leave-requests",
    "leave-requests": "leave-requests",
    "attendance_correction": "attendance-corrections",
    "attendance-corrections": "attendance-corrections",
    "compoff": "compoff-requests",
    "compoff-requests": "compoff-requests",
}


def push_decision(
    *,
    resource: str,
    remote_id: str | None,
    status: str,
    reason: str | None = None,
) -> dict[str, Any]:
    """Push local decision to remote ESS host. Returns result dict (never raises)."""
    if not settings.ess_integration_enabled:
        return {"ok": False, "skipped": "disabled"}
    rid = (remote_id or extract_remote_id(reason) or "").strip()
    if not rid:
        return {"ok": False, "skipped": "no_remote_id"}
    path = _RESOURCE_PATH.get(resource)
    if not path:
        return {"ok": False, "skipped": f"unknown_resource:{resource}"}

    base = (settings.ess_integration_base_url or "").rstrip("/")
    key = (settings.ess_integration_api_key or "").strip()
    tenant = (settings.ess_integration_tenant_id or "").strip()
    if not base or not key or not tenant:
        return {"ok": False, "skipped": "incomplete_config"}

    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "X-ESS-Integration-Key": key,
        "X-Tenant-Id": tenant,
    }
    body = {"status": status}
    candidates = [
        ("PATCH", f"{base}/{path}/{rid}", body),
        ("PUT", f"{base}/{path}/{rid}", body),
        ("POST", f"{base}/{path}/{rid}/status", body),
        ("PATCH", f"{base}/{path}/{rid}/status", body),
        ("POST", f"{base}/{path}/{rid}/decision", {"status": status, "action": status}),
    ]
    verify = bool(settings.ess_integration_ssl_verify)
    last_err = None
    try:
        with httpx.Client(timeout=_TIMEOUT, follow_redirects=True, verify=verify) as client:
            for method, url, payload in candidates:
                try:
                    resp = client.request(method, url, headers=headers, json=payload)
                except httpx.HTTPError as exc:
                    last_err = str(exc)
                    continue
                if resp.status_code in {200, 201, 202, 204}:
                    logger.info(
                        "ESS writeback ok resource=%s id=%s status=%s via %s %s",
                        path,
                        rid,
                        status,
                        method,
                        resp.status_code,
                    )
                    return {"ok": True, "method": method, "http_status": resp.status_code}
                if resp.status_code in {404, 405, 501}:
                    last_err = f"{method} {resp.status_code}"
                    continue
                last_err = f"{method} {resp.status_code}: {resp.text[:160]}"
                # Auth / validation errors — stop trying further.
                if resp.status_code in {401, 403, 422}:
                    break
    except Exception as exc:
        last_err = str(exc)
        logger.warning("ESS writeback failed resource=%s id=%s: %s", path, rid, exc)

    logger.info(
        "ESS writeback unavailable resource=%s id=%s last=%s (remote may be GET-only)",
        path,
        rid,
        last_err,
    )
    return {"ok": False, "error": last_err}


def push_decision_for_row(*, resource: str, row, status: str) -> dict[str, Any]:
    reason = getattr(row, "reason", None)
    remote_id = extract_remote_id(reason)
    if not remote_id:
        # Prefer local id when we preserved remote UUID as PK.
        remote_id = str(getattr(row, "id", "") or "") or None
    return push_decision(resource=resource, remote_id=remote_id, status=status, reason=reason)
