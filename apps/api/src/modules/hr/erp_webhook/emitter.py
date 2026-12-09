"""Enqueue signed HRMS → ERP webhook deliveries (never raises into callers)."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

import httpx

from core.config import settings
from modules.hr.erp_webhook.events import MAX_ATTEMPTS, RETRY_DELAYS_SECONDS

logger = logging.getLogger(__name__)

_TIMEOUT = httpx.Timeout(12.0, connect=5.0)


def _webhook_enabled() -> bool:
    return bool(settings.hrms_erp_webhook_enabled) and bool(
        (settings.hrms_erp_webhook_url or "").strip()
    )


def _signing_secret() -> str:
    return (
        (settings.hrms_erp_webhook_secret or "").strip()
        or (settings.integration_webhook_signing_secret or "").strip()
    )


def build_event_body(
    *,
    event_type: str,
    employee_code: str,
    resource: dict[str, Any],
    event_id: str | None = None,
    occurred_at: datetime | None = None,
) -> dict[str, Any]:
    occurred = occurred_at or datetime.now(timezone.utc)
    if occurred.tzinfo is None:
        occurred = occurred.replace(tzinfo=timezone.utc)
    return {
        "event_id": event_id or f"evt_{uuid4().hex}",
        "event_type": event_type,
        "occurred_at": occurred.isoformat(),
        "employee_code": str(employee_code or "").strip().upper(),
        "resource": resource or {},
    }


def sign_body(secret: str, raw: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def deliver_once(body: dict[str, Any]) -> tuple[bool, str | None]:
    """POST once to configured ERP URL. Returns (ok, error_message)."""
    url = (settings.hrms_erp_webhook_url or "").strip()
    if not url:
        return False, "webhook_url_unset"
    raw = json.dumps(body, default=str, separators=(",", ":")).encode("utf-8")
    event_id = str(body.get("event_id") or "")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Idempotency-Key": event_id,
        "X-HRMS-Event-Id": event_id,
        "X-HRMS-Timestamp": str(int(time.time())),
    }
    secret = _signing_secret()
    if secret:
        headers["X-HRMS-Signature"] = sign_body(secret, raw)
    tenant = (settings.hrms_erp_webhook_tenant_id or "").strip()
    if tenant:
        headers["X-Tenant-Id"] = tenant

    verify = bool(settings.hrms_erp_webhook_ssl_verify)
    try:
        with httpx.Client(timeout=_TIMEOUT, follow_redirects=False, verify=verify) as client:
            resp = client.post(url, content=raw, headers=headers)
    except httpx.HTTPError as exc:
        return False, f"{exc.__class__.__name__}: {exc}"

    if 200 <= resp.status_code < 300:
        return True, None
    return False, f"HTTP {resp.status_code}: {(resp.text or '')[:200]}"


def emit_erp_event(
    *,
    event_type: str,
    employee_code: str,
    resource: dict[str, Any],
    event_id: str | None = None,
    occurred_at: datetime | None = None,
) -> str | None:
    """Best-effort enqueue. Never raises. Returns event_id or None if disabled."""
    if not _webhook_enabled():
        return None
    if not (employee_code or "").strip():
        return None
    body = build_event_body(
        event_type=event_type,
        employee_code=employee_code,
        resource=resource,
        event_id=event_id,
        occurred_at=occurred_at,
    )
    try:
        from modules.hr.tasks import erp_webhook_deliver

        erp_webhook_deliver.delay(body, 1)
    except Exception as exc:
        # Celery/broker unavailable — try sync once so staging still works.
        logger.warning("ERP webhook enqueue failed (%s); sync attempt", exc)
        ok, err = deliver_once(body)
        if not ok:
            logger.warning("ERP webhook sync failed event=%s err=%s", body.get("event_id"), err)
    return str(body["event_id"])


def retry_delay_for_attempt(attempt: int) -> int:
    """attempt is 1-based completed try count; delay before next try."""
    idx = max(0, min(attempt - 1, len(RETRY_DELAYS_SECONDS) - 1))
    return int(RETRY_DELAYS_SECONDS[idx])


def should_retry(attempt: int) -> bool:
    return attempt < MAX_ATTEMPTS
