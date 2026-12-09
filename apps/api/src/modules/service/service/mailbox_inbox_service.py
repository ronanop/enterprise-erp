"""Read support mailbox messages for NOC TL / Engineer inbox UI."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import settings
from modules.foundation.adapters.graph_email_adapter import GraphEmailAdapter
from modules.foundation.adapters.mailapi_adapter import MailApiAdapter
from modules.service.email_inbound_schemas import (
    InboundEmailPayload,
    MailboxMessageDetail,
    MailboxMessageItem,
    MailboxMessagesResult,
)
from modules.service.models import SvcEmailIngestLog
from modules.service.models.service_request import SvcServiceRequest
from modules.service.service.email_to_ticket_service import EmailToTicketService
from modules.service.service.mailbox_ticket_classifier import (
    classify_mailbox_message,
    resolved_subject_patterns,
    should_auto_create_ticket,
)
from shared.email_utils import parse_email_address, strip_html

# Cap per inbox list so Mailbox stays responsive while still creating tickets on sight.
_MAX_AUTO_CREATE_PER_LIST = 15


def _message_id_keys(*values: str | None) -> list[str]:
    keys: list[str] = []
    for raw in values:
        if not raw:
            continue
        for candidate in (raw.strip(),):
            if not candidate:
                continue
            if candidate not in keys:
                keys.append(candidate)
            if candidate.startswith("<") and candidate.endswith(">"):
                inner = candidate[1:-1].strip()
                if inner and inner not in keys:
                    keys.append(inner)
            else:
                wrapped = f"<{candidate}>"
                if wrapped not in keys:
                    keys.append(wrapped)
    return keys


def _ticket_fields(ticket: SvcServiceRequest | None) -> dict:
    if ticket is None:
        return {
            "ticket_id": None,
            "document_number": None,
            "ticket_status": None,
            "opened_at": None,
            "resolved_at": None,
            "closed_at": None,
        }
    return {
        "ticket_id": ticket.id,
        "document_number": ticket.document_number,
        "ticket_status": ticket.status,
        "opened_at": ticket.opened_at,
        "resolved_at": ticket.resolved_at,
        "closed_at": ticket.closed_at,
    }


def _find_ingest_log(
    ingest_by_message: dict[str, SvcEmailIngestLog],
    *,
    message_id: str,
    internet_message_id: str | None,
) -> SvcEmailIngestLog | None:
    for key in _message_id_keys(message_id, internet_message_id):
        log = ingest_by_message.get(key)
        if log is not None:
            return log
    return None


def _parse_received_at(raw: object) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None


def _parse_graph_message(msg: dict) -> dict:
    from_obj = (msg.get("from") or {}).get("emailAddress") or {}
    from_addr = (from_obj.get("address") or "").strip()
    from_name = (from_obj.get("name") or "").strip() or None
    body = msg.get("body") or {}
    content = body.get("content") or msg.get("bodyPreview") or ""
    content_type = (body.get("contentType") or "text").lower()
    body_text = content if content_type != "html" else strip_html(content)
    body_html = content if content_type == "html" else None
    received_raw = msg.get("receivedDateTime")
    received_at = _parse_received_at(received_raw)
    subject = (msg.get("subject") or "(No subject)").strip()
    internet_id = msg.get("internetMessageId")
    message_id = EmailToTicketService.message_id_from_headers(
        internet_id, from_addr, subject, str(received_raw or "")
    )
    return {
        "graph_id": str(msg.get("id") or ""),
        "message_id": message_id,
        "internet_message_id": internet_id,
        "from_address": from_addr,
        "from_name": from_name,
        "subject": subject[:500],
        "body_preview": (msg.get("bodyPreview") or body_text or "")[:2000],
        "body_text": body_text[:50000] if body_text else None,
        "body_html": body_html[:50000] if body_html else None,
        "received_at": received_at,
        "is_read": bool(msg.get("isRead")),
    }


def _extract_mailapi_bodies(msg: dict) -> tuple[str | None, str | None, str]:
    """Return (body_text, body_html, preview) from MailAPI list or detail payloads."""
    preview = str(msg.get("preview") or msg.get("bodyPreview") or "")[:2000]
    body_html = msg.get("bodyHtml") or msg.get("body_html")
    body_text = msg.get("bodyText") or msg.get("body_text") or msg.get("text")
    nested = msg.get("body")
    if isinstance(nested, dict) and nested.get("content"):
        ctype = str(nested.get("contentType") or "text").lower()
        content = str(nested.get("content") or "")
        if ctype == "html":
            body_html = body_html or content
        else:
            body_text = body_text or content
    elif isinstance(nested, str) and nested.strip():
        if "<" in nested and ">" in nested:
            body_html = body_html or nested
        else:
            body_text = body_text or nested
    if body_html and not body_text:
        body_text = strip_html(str(body_html))
    if not body_text:
        body_text = preview or None
    return (
        (str(body_text)[:50000] if body_text else None),
        (str(body_html)[:50000] if body_html else None),
        preview,
    )


def _parse_mailapi_list_item(msg: dict) -> dict:
    from_name, from_addr = parse_email_address(msg.get("from") or "")
    from_addr = (from_addr or "").strip()
    subject = (msg.get("subject") or "(No subject)").strip()
    received_raw = msg.get("receivedDateTime")
    received_at = _parse_received_at(received_raw)
    external_id = str(msg.get("id") or "").strip()
    message_id = EmailToTicketService.message_id_from_headers(
        external_id, from_addr, subject, str(received_raw or "")
    )
    body_text, body_html, preview = _extract_mailapi_bodies(msg)
    return {
        "graph_id": external_id,
        "message_id": message_id,
        "internet_message_id": external_id or None,
        "from_address": from_addr,
        "from_name": from_name or None,
        "subject": subject[:500],
        "body_preview": preview or (body_text or "")[:2000],
        "body_text": body_text,
        "body_html": body_html,
        "received_at": received_at,
        "is_read": bool(msg.get("isRead")),
    }


def _parse_mailapi_detail(msg: dict) -> dict:
    row = _parse_mailapi_list_item(msg)
    body_text, body_html, preview = _extract_mailapi_bodies(msg)
    row["body_text"] = body_text or row["body_text"]
    row["body_html"] = body_html or row["body_html"]
    if preview:
        row["body_preview"] = preview
    elif row["body_text"]:
        row["body_preview"] = row["body_text"][:2000]
    return row


class MailboxInboxService:
    def __init__(self, db: Session) -> None:
        self._db = db

    def _mailbox_source_ready(self) -> None:
        if settings.mailapi_configured or settings.graph_mail_configured:
            return
        raise RuntimeError(
            "Mailbox not configured. Set MAILAPI_ENABLED/BASE_URL/API_KEY (preferred) "
            "or MICROSOFT_* / AZURE_* + GRAPH_MAILBOX_EMAIL."
        )

    def _list_via_graph(self, *, top: int) -> MailboxMessagesResult:
        graph = GraphEmailAdapter()
        raw_messages = graph.list_inbox_messages(top=top, unread_only=False, order="desc")
        parsed = [_parse_graph_message(msg) for msg in raw_messages if msg.get("id")]
        return self._enrich(mailbox=settings.resolved_graph_mailbox(), parsed=parsed)

    def _offline_result(self, warning: str) -> MailboxMessagesResult:
        """Return HTTP-friendly empty inbox when live mailbox cannot be reached."""
        mailbox = (
            settings.resolved_graph_mailbox()
            or settings.resolved_support_mailbox()
            or settings.mailapi_mailbox
            or "support-mailbox"
        )
        return MailboxMessagesResult(
            mailbox=mailbox,
            total=0,
            subject_patterns=resolved_subject_patterns(),
            messages=[],
            offline_warning=warning,
        )

    def list_messages(self, *, top: int = 50) -> MailboxMessagesResult:
        """List inbox — prefer Microsoft Graph (techbank) when configured."""
        self._mailbox_source_ready()

        if settings.graph_mail_configured:
            try:
                return self._list_via_graph(top=top)
            except Exception as graph_exc:
                if not settings.mailapi_configured:
                    return self._offline_result(f"Graph mailbox read failed: {graph_exc}")
                # Fall through to MailAPI only when Graph fails and MailAPI is set.

        if settings.mailapi_configured:
            adapter = MailApiAdapter()
            if not adapter.ping():
                return self._offline_result(
                    f"MailAPI is offline ({settings.mailapi_base_url}). "
                    f"Start MailAPI for {settings.mailapi_mailbox or 'the support mailbox'}, "
                    "then click Refresh."
                )
            try:
                mailbox, raw_messages = adapter.list_messages(top=top, unread_only=False)
            except Exception as exc:
                return self._offline_result(
                    f"MailAPI read failed: {exc}. "
                    f"Check that {settings.mailapi_base_url} is reachable, then Refresh."
                )
            parsed = [_parse_mailapi_list_item(msg) for msg in raw_messages if msg.get("id")]
            return self._enrich(mailbox=mailbox, parsed=parsed)

        return self._offline_result(
            "Mailbox not configured. Set AZURE_* / MICROSOFT_* + GRAPH_MAILBOX_EMAIL."
        )

    def get_message(self, graph_id: str) -> MailboxMessageDetail:
        self._mailbox_source_ready()
        row: dict | None = None

        if settings.graph_mail_configured:
            try:
                msg = GraphEmailAdapter().get_message(graph_id)
                row = _parse_graph_message(msg)
            except Exception:
                if not settings.mailapi_configured:
                    raise

        if row is None and settings.mailapi_configured:
            adapter = MailApiAdapter()
            if not adapter.ping():
                raise RuntimeError(
                    f"MailAPI is down ({settings.mailapi_base_url}). "
                    "Cannot load full message until MailAPI is online."
                )
            try:
                _, msg = adapter.get_message(graph_id)
                row = _parse_mailapi_detail(msg)
            except Exception:
                # Detail often times out — fall back to list payload (preview/body).
                _, messages = adapter.list_messages(top=50, unread_only=False)
                msg = next((m for m in messages if str(m.get("id") or "") == graph_id), None)
                if msg is None:
                    raise RuntimeError("Message not found in mailbox list.")
                row = _parse_mailapi_list_item(msg)

        if row is None:
            raise RuntimeError("Message not found (Graph / MailAPI unavailable).")

        logs = self._db.scalars(
            select(SvcEmailIngestLog).where(
                SvcEmailIngestLog.message_id.in_(
                    _message_id_keys(row["message_id"], row.get("internet_message_id"))
                )
            )
        ).all()
        ingest_by_message: dict[str, SvcEmailIngestLog] = {}
        for log in logs:
            for key in _message_id_keys(log.message_id):
                ingest_by_message.setdefault(key, log)
        log = _find_ingest_log(
            ingest_by_message,
            message_id=row["message_id"],
            internet_message_id=row.get("internet_message_id"),
        )
        ticket = None
        if log and log.request_id:
            ticket = self._db.scalar(
                select(SvcServiceRequest).where(SvcServiceRequest.id == log.request_id)
            )
        ticket_data = _ticket_fields(ticket)
        classification = classify_mailbox_message(
            subject=row["subject"],
            from_address=row["from_address"],
        )
        return MailboxMessageDetail(
            graph_id=row["graph_id"],
            message_id=row["message_id"],
            internet_message_id=row["internet_message_id"],
            from_address=row["from_address"],
            from_name=row["from_name"],
            subject=row["subject"],
            body_preview=row["body_preview"],
            body_text=row["body_text"],
            body_html=row["body_html"],
            received_at=row["received_at"],
            is_read=row["is_read"],
            classification=classification,
            ingest_status=log.status if log else None,
            **ticket_data,
        )

    def _load_ingest_map(self, parsed: list[dict]) -> dict[str, SvcEmailIngestLog]:
        lookup_keys: set[str] = set()
        for row in parsed:
            lookup_keys.update(_message_id_keys(row["message_id"], row.get("internet_message_id")))
        ingest_by_message: dict[str, SvcEmailIngestLog] = {}
        if not lookup_keys:
            return ingest_by_message
        logs = self._db.scalars(
            select(SvcEmailIngestLog).where(SvcEmailIngestLog.message_id.in_(lookup_keys))
        ).all()
        for log in logs:
            for key in _message_id_keys(log.message_id):
                ingest_by_message.setdefault(key, log)
        return ingest_by_message

    def _auto_create_tickets_for_listed(self, parsed: list[dict]) -> int:
        """When Mailbox shows a mail with 'ticket' in subject, create Request Ticket immediately."""
        if not settings.email_ticket_enabled:
            return 0

        ingest_by_message = self._load_ingest_map(parsed)
        service = EmailToTicketService(self._db)
        created = 0
        source = "graph" if settings.graph_mail_configured else "mailapi"

        for row in parsed:
            if created >= _MAX_AUTO_CREATE_PER_LIST:
                break
            subject = row.get("subject") or ""
            from_addr = (row.get("from_address") or "").strip()
            if not from_addr:
                continue
            if not should_auto_create_ticket(subject=subject, from_address=from_addr):
                continue
            log = _find_ingest_log(
                ingest_by_message,
                message_id=row["message_id"],
                internet_message_id=row.get("internet_message_id"),
            )
            if log and log.request_id:
                continue

            body_text = row.get("body_text") or row.get("body_preview") or subject
            body_html = row.get("body_html")
            payload = InboundEmailPayload(
                message_id=row["message_id"],
                from_address=from_addr,
                from_name=row.get("from_name"),
                to_address=settings.resolved_support_mailbox()
                or settings.resolved_graph_mailbox()
                or None,
                subject=subject,
                body_text=body_text if isinstance(body_text, str) else None,
                body_html=body_html if isinstance(body_html, str) else None,
                received_at=row.get("received_at"),
            )
            try:
                with self._db.begin_nested():
                    result = service.process(payload, source=f"{source}-mailbox-list")
                    if result.status in ("processed", "duplicate") and result.ticket_id:
                        created += 1
                        self._db.flush()
                # Refresh map so duplicates in same batch see the new log.
                ingest_by_message = self._load_ingest_map(parsed)
            except Exception:
                # Nested rollback isolates failure; continue remaining messages.
                ingest_by_message = self._load_ingest_map(parsed)
        return created

    def _enrich(self, *, mailbox: str, parsed: list[dict]) -> MailboxMessagesResult:
        # Create tickets as soon as eligible mails appear in the Mailbox list.
        self._auto_create_tickets_for_listed(parsed)

        ingest_by_message = self._load_ingest_map(parsed)

        ticket_ids = [log.request_id for log in ingest_by_message.values() if log.request_id]
        tickets_by_id: dict[UUID, SvcServiceRequest] = {}
        if ticket_ids:
            tickets = self._db.scalars(
                select(SvcServiceRequest).where(SvcServiceRequest.id.in_(ticket_ids))
            ).all()
            tickets_by_id = {ticket.id: ticket for ticket in tickets}

        items: list[MailboxMessageItem] = []
        for row in parsed:
            log = _find_ingest_log(
                ingest_by_message,
                message_id=row["message_id"],
                internet_message_id=row.get("internet_message_id"),
            )
            ticket = tickets_by_id.get(log.request_id) if log and log.request_id else None
            ticket_data = _ticket_fields(ticket)
            classification = classify_mailbox_message(
                subject=row["subject"],
                from_address=row["from_address"],
            )
            items.append(
                MailboxMessageItem(
                    graph_id=row["graph_id"],
                    message_id=row["message_id"],
                    internet_message_id=row["internet_message_id"],
                    from_address=row["from_address"],
                    from_name=row["from_name"],
                    subject=row["subject"],
                    body_preview=row["body_preview"],
                    received_at=row["received_at"],
                    is_read=row["is_read"],
                    classification=classification,
                    ingest_status=log.status if log else None,
                    **ticket_data,
                )
            )

        return MailboxMessagesResult(
            mailbox=mailbox
            or settings.resolved_support_mailbox()
            or settings.resolved_graph_mailbox(),
            total=len(items),
            subject_patterns=resolved_subject_patterns(),
            messages=items,
            offline_warning=None,
        )
