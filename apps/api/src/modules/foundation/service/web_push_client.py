"""Web Push (W3C) client for installed PWA subscriptions on desktop browsers."""

from __future__ import annotations

import json
import logging
from typing import Any

from core.config import settings

logger = logging.getLogger(__name__)


def is_web_push_configured() -> bool:
    return bool(
        (settings.vapid_private_key or "").strip() and (settings.vapid_public_key or "").strip()
    )


def is_web_push_subscription(token: str | None) -> bool:
    """True when token is a serialized PushSubscription JSON (Chrome/Edge/Firefox/Safari)."""
    if not token:
        return False
    raw = token.strip()
    if not raw.startswith("{"):
        return False
    try:
        data = json.loads(raw)
    except (TypeError, ValueError, json.JSONDecodeError):
        return False
    if not isinstance(data, dict):
        return False
    keys = data.get("keys")
    return bool(
        data.get("endpoint") and isinstance(keys, dict) and keys.get("p256dh") and keys.get("auth")
    )


def send_web_push(
    *,
    subscription_json: str,
    title: str,
    body: str,
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Encrypt and POST a Web Push message. Raises on transport / provider errors."""
    if not is_web_push_configured():
        raise RuntimeError("VAPID keys are not configured (VAPID_PRIVATE_KEY / VAPID_PUBLIC_KEY)")

    from pywebpush import WebPushException, webpush

    try:
        subscription_info = json.loads(subscription_json)
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid web push subscription JSON") from exc

    payload = json.dumps(
        {
            "title": title,
            "body": body,
            "data": data or {},
        }
    )
    claims = {"sub": (settings.vapid_subject or "mailto:ops@iconnectplus.in").strip()}

    try:
        response = webpush(
            subscription_info=subscription_info,
            data=payload,
            vapid_private_key=settings.vapid_private_key.strip(),
            vapid_claims=claims,
            ttl=int(settings.web_push_ttl_seconds or 86_400),
            timeout=15,
        )
    except WebPushException as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        logger.warning("web_push_failed status=%s err=%s", status, exc)
        raise

    status_code = getattr(response, "status_code", None)
    return {
        "status_code": status_code,
        "ok": status_code in (201, 204) if status_code is not None else True,
    }
