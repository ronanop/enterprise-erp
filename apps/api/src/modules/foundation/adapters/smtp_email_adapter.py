"""SMTP email delivery adapter (infrastructure)."""

from __future__ import annotations

import smtplib
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from email.message import EmailMessage

from core.config import get_settings, settings
from shared.email_utils import format_smtp_from_header, strip_html

# Process-wide spacing between sends to avoid SMTP provider rate limits
_SEND_LOCK = threading.Lock()
_LAST_SEND_AT = 0.0


@dataclass(frozen=True)
class EmailSendResult:
    ok: bool
    status_code: int
    message: str
    provider_response: str


@dataclass(frozen=True)
class EmailAttachment:
    filename: str
    content: bytes
    content_type: str = "application/pdf"


class SmtpEmailAdapter:
    """Sends HTML mail (with a plain-text alternative) through the configured SMTP relay."""

    def __init__(
        self,
        *,
        host: str | None = None,
        port: int | None = None,
        user: str | None = None,
        password: str | None = None,
        from_email: str | None = None,
        use_tls: bool | None = None,
    ) -> None:
        # Keep optional overrides; otherwise always read live settings so .env
        # changes take effect after API restart without stale module snapshots.
        self._host_override = host
        self._port_override = port
        self._user_override = user
        self._password_override = password
        self._from_email_override = from_email
        self._use_tls_override = use_tls

    def _cfg(self):
        return get_settings()

    @property
    def _host(self) -> str:
        if self._host_override is not None:
            return self._host_override.strip()
        return self._cfg().smtp_host.strip()

    @property
    def _port(self) -> int:
        if self._port_override is not None:
            return int(self._port_override)
        return int(self._cfg().smtp_port)

    @property
    def _user(self) -> str:
        if self._user_override is not None:
            return self._user_override.strip()
        return self._cfg().smtp_user.strip()

    @property
    def _password(self) -> str:
        if self._password_override is not None:
            return self._password_override
        return self._cfg().smtp_password

    @property
    def _from_email(self) -> str:
        if self._from_email_override is not None:
            return self._from_email_override.strip()
        return self._cfg().smtp_from_address.strip()

    @property
    def _use_tls(self) -> bool:
        if self._use_tls_override is not None:
            return self._use_tls_override
        return self._cfg().smtp_use_tls

    @property
    def configured(self) -> bool:
        return bool(self._host and self._from_email)

    @property
    def from_email(self) -> str:
        return self._from_email

    def _connect(self) -> smtplib.SMTP:
        # Hostinger (and many hosts) use implicit SSL on 465; 587 uses STARTTLS.
        if self._port == 465:
            client: smtplib.SMTP = smtplib.SMTP_SSL(self._host, self._port, timeout=30)
        else:
            client = smtplib.SMTP(self._host, self._port, timeout=30)
            if self._use_tls:
                client.starttls()
        if self._user:
            client.login(self._user, self._password)
        return client

    def _pace_sends(self) -> None:
        """Wait between SMTP sends so Hostinger / relay rate limits are less likely."""
        global _LAST_SEND_AT
        delay = float(getattr(settings, "smtp_send_delay_seconds", 0) or 0)
        if delay <= 0:
            return
        with _SEND_LOCK:
            now = time.monotonic()
            wait = delay - (now - _LAST_SEND_AT)
            if wait > 0:
                time.sleep(wait)
            _LAST_SEND_AT = time.monotonic()

    def send_mail(
        self,
        *,
        to_address: str,
        subject: str,
        body_html: str,
        attachments: Sequence[EmailAttachment] | None = None,
        from_address: str | None = None,
        from_name: str | None = None,
    ) -> EmailSendResult:
        recipient = (to_address or "").strip()
        if not recipient:
            return EmailSendResult(False, 400, "Recipient address is required", "missing_recipient")
        if not self.configured:
            return EmailSendResult(False, 503, "SMTP is not configured", "smtp_not_configured")

        sender = (from_address or "").strip() or self._from_email
        msg = EmailMessage()
        msg["Subject"] = subject or "(no subject)"
        msg["From"] = format_smtp_from_header(display_name=from_name, address=sender)
        msg["To"] = recipient
        msg.set_content(strip_html(body_html or "") or " ")
        if body_html:
            msg.add_alternative(body_html, subtype="html")

        for attachment in attachments or []:
            filename = (attachment.filename or "attachment.bin").strip() or "attachment.bin"
            maintype, _, subtype = (
                attachment.content_type or "application/octet-stream"
            ).partition("/")
            if not subtype:
                maintype, subtype = "application", "octet-stream"
            msg.add_attachment(
                attachment.content,
                maintype=maintype,
                subtype=subtype,
                filename=filename,
            )

        self._pace_sends()
        try:
            with self._connect() as client:
                refused = client.send_message(msg)
        except (smtplib.SMTPException, OSError) as exc:
            return EmailSendResult(False, 502, f"SMTP send failed: {exc}", str(exc)[:2000])
        if refused:
            return EmailSendResult(False, 502, "SMTP relay refused recipient", str(refused)[:2000])
        return EmailSendResult(True, 250, "accepted", f"smtp:{self._host}:{self._port}")

    def test_connection(self) -> EmailSendResult:
        if not self.configured:
            diag = settings.smtp_diagnostics()
            missing = ", ".join(diag["missing"]) or "unknown"
            return EmailSendResult(
                False,
                503,
                f"SMTP settings incomplete. Missing: {missing}",
                f"missing={diag['missing']}; hint={diag['hint']}",
            )
        try:
            with self._connect() as client:
                client.noop()
        except (smtplib.SMTPException, OSError) as exc:
            return EmailSendResult(False, 502, f"SMTP connection failed: {exc}", str(exc)[:2000])
        return EmailSendResult(True, 200, "SMTP connection OK", f"from={self._from_email}")
