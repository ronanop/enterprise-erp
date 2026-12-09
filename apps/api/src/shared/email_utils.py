"""SMTP send and email parsing helpers."""

from __future__ import annotations

import re
import smtplib
import threading
import time
from email.message import EmailMessage
from email.utils import formataddr, parseaddr

from core.config import settings

_ADDR_RE = re.compile(r"<?([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})>?")

# Shared with SmtpEmailAdapter pacing so Hostinger rate limits stay consistent.
_SEND_LOCK = threading.Lock()
_LAST_SEND_AT = 0.0

ICONNECT_PLUS_FROM_BRAND = "iConnect Plus"
DEFAULT_SMTP_FROM_MODULE_LABEL = "ERP"


def email_app_url(path: str = "") -> str:
    """Build an absolute URL for outbound email links (EMAIL_FRONTEND_URL).

    Does not change stack CORS / cookies / FRONTEND_URL — email deep links only.
    """
    from core.config import get_settings

    base = get_settings().resolved_email_frontend_url()
    raw = (path or "").strip()
    if not raw:
        return base
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    if not raw.startswith("/"):
        raw = f"/{raw}"
    return f"{base}{raw}"


# Vendor / customer correspondence only — uses SMTP_PROCUREMENT_FROM_ADDRESS.
# Approvals and other internal procurement alerts stay on SMTP_FROM_ADDRESS
# (connectplus@) with display name "iConnect Plus Procurement".
PROCUREMENT_EXTERNAL_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "procurement.order_acknowledged",
        "procurement.etd_reminder",
        "procurement.delivery_date_shared",
        "procurement.po_sent_to_vendor",
        "procurement.order_processed",
        "procurement.customer_dispatch_shared",
        "procurement.vendor_po_issued",
        "proc.email.vendor.po_issued",
    }
)
PROCUREMENT_EXTERNAL_AUDIENCES: frozenset[str] = frozenset({"vendor", "customer"})


def uses_procurement_mailbox(
    *,
    event_type: str | None = None,
    payload: dict | None = None,
) -> bool:
    """True for vendor/customer outbound mail (not approver / internal notify)."""
    data = payload or {}
    mailbox = str(data.get("_from_mailbox") or "").strip().lower()
    if mailbox in {"procurement", "scm"}:
        return True
    if mailbox in {"connectplus", "default", "erp"}:
        return False
    audience = str(data.get("_mail_audience") or data.get("audience") or "").strip().lower()
    if audience in PROCUREMENT_EXTERNAL_AUDIENCES:
        return True
    et = (event_type or "").strip().lower()
    return et in PROCUREMENT_EXTERNAL_EVENT_TYPES


# Longest prefixes first. Maps notification event_type → display module label.
# Final From display: "iConnect Plus {label}" (e.g. "iConnect Plus CRM").
_EVENT_PREFIX_MODULE_LABELS: tuple[tuple[str, str], ...] = (
    ("domain.finance.", "Finance"),
    ("domain.inventory.", "Inventory"),
    ("procurement.", "Procurement"),
    ("recruitment.", "Recruitment"),
    ("manufacturing.", "Manufacturing"),
    ("master_data.", "Master Data"),
    ("organization.", "Organization"),
    ("integration.", "Integration"),
    ("ecommerce.", "Ecommerce"),
    ("documents.", "Documents"),
    ("document.", "Documents"),
    ("analytics.", "Analytics"),
    ("marketing.", "Marketing"),
    ("inventory.", "Inventory"),
    ("helpdesk.", "Helpdesk"),
    ("projects.", "Projects"),
    ("project.", "Projects"),
    ("payroll.", "HRMS"),
    ("finance.", "Finance"),
    ("quality.", "Quality"),
    ("service.", "Service"),
    ("portal.", "Portal"),
    ("assets.", "Assets"),
    ("asset.", "Assets"),
    ("sales.", "Sales"),
    ("master.", "Master Data"),
    ("hrms.", "HRMS"),
    ("proc.", "Procurement"),
    ("rec.", "Recruitment"),
    ("crm.", "CRM"),
    ("ess.", "ESS"),
    ("hr.", "HRMS"),
    # Platform / security / org access → generic ERP sender
    ("auth.", "ERP"),
    ("org.", "ERP"),
    ("audit.", "ERP"),
    ("notify.", "ERP"),
    ("foundation.", "ERP"),
    ("email.compose", "ERP"),
)


def resolve_smtp_from_display_name(
    *,
    event_type: str | None = None,
    payload: dict | None = None,
) -> str:
    """Outlook-facing From display name: ``iConnect Plus {Module}``."""
    data = payload or {}
    override = str(data.get("_from_name") or "").strip()
    if override:
        return override
    et = (event_type or "").strip().lower()
    label = DEFAULT_SMTP_FROM_MODULE_LABEL
    for prefix, module_label in _EVENT_PREFIX_MODULE_LABELS:
        if et.startswith(prefix):
            label = module_label
            break
    return f"{ICONNECT_PLUS_FROM_BRAND} {label}"


def format_smtp_from_header(*, display_name: str | None, address: str) -> str:
    """RFC 5322 From value with optional display name."""
    addr = (address or "").strip()
    name = (display_name or "").strip()
    if not addr:
        return name
    if not name:
        return addr
    return formataddr((name, addr))


def parse_email_address(raw: str | None) -> tuple[str, str]:
    """Return (display_name, email_address) from a From header or bare address."""
    if not raw or not raw.strip():
        return "", ""
    name, addr = parseaddr(raw.strip())
    if addr:
        return name.strip(), addr.strip().lower()
    match = _ADDR_RE.search(raw)
    if match:
        return name.strip() or match.group(1).split("@")[0], match.group(1).lower()
    return raw.strip(), ""


def strip_html(html: str) -> str:
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", html, flags=re.I | re.S)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</p>", "\n\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _pace_smtp_sends() -> None:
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


def _smtp_connect() -> smtplib.SMTP:
    """Hostinger (and similar) use implicit SSL on 465; 587 uses STARTTLS."""
    host = settings.smtp_host.strip()
    port = int(settings.smtp_port)
    if port == 465:
        client: smtplib.SMTP = smtplib.SMTP_SSL(host, port, timeout=30)
    else:
        client = smtplib.SMTP(host, port, timeout=30)
        if settings.smtp_use_tls:
            client.starttls()
    if settings.smtp_user:
        client.login(settings.smtp_user, settings.smtp_password)
    return client


def send_smtp_email(
    *,
    to_address: str,
    subject: str,
    body_text: str,
    reply_to: str | None = None,
) -> None:
    """Send plain-text mail. Supports SMTP_PORT 465 (SSL) and 587 (STARTTLS)."""
    if not settings.smtp_configured:
        return
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = format_smtp_from_header(
        display_name=resolve_smtp_from_display_name(event_type="email.compose"),
        address=settings.smtp_from_address,
    )
    msg["To"] = to_address
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.set_content(body_text or " ")
    _pace_smtp_sends()
    with _smtp_connect() as smtp:
        smtp.send_message(msg)
