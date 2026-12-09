"""Email channel delivery engine - template render + SMTP send (C-05)."""

from __future__ import annotations

import base64
import re
from uuid import UUID

from sqlalchemy.orm import Session

from core.config import get_settings
from modules.foundation.adapters.smtp_email_adapter import EmailAttachment, SmtpEmailAdapter
from modules.foundation.models.notification import NtfDelivery, NtfEvent, NtfTemplate
from modules.foundation.repository.base import utcnow

_VAR_RE = re.compile(r"\{\{\s*([a-zA-Z0-9_]+)\s*\}\}")


def render_template(template: str | None, payload: dict | None) -> str:
    text = template or ""
    data = payload or {}

    def _replace(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in data and data[key] is not None:
            from shared.text_safety import escape_html_text

            return escape_html_text(data[key])
        return match.group(0)

    return _VAR_RE.sub(_replace, text)


class EmailDeliveryEngine:
    """Delivers a queued email notification via SMTP."""

    def __init__(self, db: Session, adapter: SmtpEmailAdapter | None = None) -> None:
        self._db = db
        self._adapter = adapter or SmtpEmailAdapter()

    def _persist(self) -> None:
        """Persist delivery status without poisoning outer savepoints.

        Project (and other) callers wrap alerts in ``begin_nested()``. A full
        ``commit()`` inside that savepoint aborts the alert block and silently
        drops later emails (e.g. stage-assigned). Flush while nested; commit
        only for standalone sessions (Celery worker tasks).
        """
        if self._db.in_nested_transaction():
            self._db.flush()
            return
        self._db.commit()

    def deliver(self, event_id: UUID, delivery_id: UUID) -> dict:
        event = self._db.get(NtfEvent, event_id)
        delivery = self._db.get(NtfDelivery, delivery_id)
        if event is None or delivery is None:
            return {"status": "not_found"}

        if delivery.status == "delivered":
            return {"status": "already_delivered", "event_id": str(event_id)}

        if delivery.channel != "email":
            delivery.status = "delivered"
            delivery.delivered_at = utcnow()
            delivery.provider_response = "non_email_channel_stub"
            event.status = "sent"
            self._persist()
            return {"status": "delivered", "channel": delivery.channel}

        if not self._adapter.configured:
            delivery.status = "failed"
            delivery.provider_response = "smtp_not_configured"
            event.status = "failed"
            self._persist()
            return {"status": "failed", "message": "SMTP email not configured"}

        template = self._db.get(NtfTemplate, event.template_id)
        payload = dict(event.payload_json or {})

        # Direct compose overrides (pre-rendered by NotificationService)
        subject = str(payload.get("_subject") or "")
        body = str(payload.get("_body") or "")
        if not subject and template is not None:
            subject = render_template(template.subject_template, payload)
        if not body and template is not None:
            body = render_template(template.body_template, payload)

        to_address = (event.recipient_address or "").strip()
        if not to_address:
            delivery.status = "failed"
            delivery.provider_response = "missing_recipient_address"
            event.status = "failed"
            self._persist()
            return {"status": "failed", "message": "missing recipient"}

        mail_attachments: list[EmailAttachment] = []
        raw_attachments = payload.get("_attachments")
        if isinstance(raw_attachments, list):
            for item in raw_attachments:
                if not isinstance(item, dict):
                    continue
                filename = str(item.get("filename") or "attachment.bin").strip() or "attachment.bin"
                content_b64 = str(item.get("content_base64") or "").strip()
                content_type = str(item.get("content_type") or "application/octet-stream").strip()
                if not content_b64:
                    continue
                try:
                    content = base64.b64decode(content_b64, validate=False)
                except Exception:  # noqa: BLE001
                    continue
                if not content:
                    continue
                mail_attachments.append(
                    EmailAttachment(
                        filename=filename,
                        content=content,
                        content_type=content_type or "application/octet-stream",
                    )
                )

        cfg = get_settings()
        from_address = cfg.resolve_smtp_from_address(
            event_type=event.event_type,
            payload=payload,
        )
        from_name = cfg.resolve_smtp_from_display_name(
            event_type=event.event_type,
            payload=payload,
        )
        result = self._adapter.send_mail(
            to_address=to_address,
            subject=subject or "(no subject)",
            body_html=body or "",
            attachments=mail_attachments or None,
            from_address=from_address or None,
            from_name=from_name or None,
        )
        delivery.provider_response = result.provider_response
        if result.ok:
            delivery.status = "delivered"
            delivery.delivered_at = utcnow()
            event.status = "sent"
            self._persist()
            return {
                "status": "delivered",
                "event_id": str(event_id),
                "to": to_address,
                "from": from_address or self._adapter.from_email,
                "from_name": from_name,
            }

        delivery.status = "failed"
        delivery.delivered_at = utcnow()  # attempt timestamp for failed-row sorting / Time column
        delivery.attempt_no = (delivery.attempt_no or 1) + 0
        event.status = "failed"
        self._persist()
        return {
            "status": "failed",
            "event_id": str(event_id),
            "message": result.message,
            "provider_status": result.status_code,
        }
