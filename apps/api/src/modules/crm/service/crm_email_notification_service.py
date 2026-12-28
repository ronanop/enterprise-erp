"""CRM SMTP email notifications (Zoho-style templates via Notification Engine).

Audience:
  - CRM admins: lead created, deal won, deal lost
  - Lead / deal owners: approval results, document submissions, won/lost
  - Assignees: task assigned, submission results, follow-ups
  - Approvers: action required (My Jobs)
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.crm.adapters.user_lookup_adapter import CrmUserLookupAdapter
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.foundation.models.security import SecUser
from modules.foundation.service.engines.email_delivery_engine import render_template
from modules.foundation.service.notification_service import NotificationService

logger = logging.getLogger(__name__)

_SIGNATURE_HTML = (
    "<p>Thanks And Regards,</p>"
    "<p><strong>Cache Technologies / Cache Digitech Pvt. Ltd.</strong><br/>"
    "CRC2 Building, 337, Ground Floor, Sultanpur, New Delhi - 110030<br/>"
    '<a href="https://www.cachedigitech.com">www.cachedigitech.com</a></p>'
)

_SHELL_OPEN = (
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;'
    'line-height:1.5;color:#1a1a1a;max-width:640px;">'
)
_SHELL_CLOSE = "</div>"

# Shown on every lead / deal / BOQ mail so recipients can identify the account.
_PARTY_ITEMS = (
    "<li><strong>Customer Name:</strong> {{customer_name}}</li>"
    "<li><strong>Company Name:</strong> {{company_name}}</li>"
)
_PARTY_BLOCK = "<ul>" + _PARTY_ITEMS + "</ul>"

# template_code -> (name, subject_template, body_template)
CRM_EMAIL_TEMPLATES: dict[str, tuple[str, str, str]] = {
    "crm.email.admin.lead_created": (
        "CRM admin — lead created",
        "New lead created – {{lead_code}}",
        _SHELL_OPEN
        + "<p>Dear Admin,</p>"
        + "<p><strong>{{created_by_name}}</strong> created lead "
        + "<strong>{{lead_name}}</strong> ({{lead_code}}) for "
        + "<strong>{{company_name}}</strong>.</p>"
        + "<ul>"
        + _PARTY_ITEMS
        + "<li><strong>Owner:</strong> {{owner_name}}</li>"
        + "<li><strong>Expected value:</strong> {{expected_value}}</li>"
        + "<li><strong>Source:</strong> {{lead_source}}</li>"
        + "</ul>"
        + '<p><a href="{{record_url}}">Open lead</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.admin.company_access_requested": (
        "CRM admin — company access requested",
        "Company access requested – {{company_name}}",
        _SHELL_OPEN
        + "<p>Dear Admin,</p>"
        + "<p><strong>{{requester_name}}</strong> requested access to company account "
        + "<strong>{{company_name}}</strong>.</p>"
        + "<p><strong>Note:</strong> {{note}}</p>"
        + '<p><a href="{{record_url}}">Open My Jobs</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.assignee.company_access_granted": (
        "CRM — company access granted",
        "You now have access to {{company_name}}",
        _SHELL_OPEN
        + "<p>Hello {{recipient_name}},</p>"
        + "<p>You have been granted <strong>{{member_role}}</strong> access to company account "
        + "<strong>{{company_name}}</strong>.</p>"
        + '<p><a href="{{record_url}}">Open company</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.admin.deal_won": (
        "CRM admin — deal won",
        "Deal Won Notification – {{customer_name}}",
        _SHELL_OPEN
        + "<p>Dear Team,</p>"
        + "<p>I am pleased to inform you that the following opportunity has been "
        + "successfully <strong>Won</strong>:</p>"
        + "<ul>"
        + "<li><strong>Opportunity Name:</strong> {{opportunity_name}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Salesperson:</strong> {{salesperson_name}}</li>"
        + "<li><strong>Final Value:</strong> {{final_value}}</li>"
        + "</ul>"
        + "<p>Congratulations to the team for this successful deal!</p>"
        + '<p><a href="{{record_url}}">Review opportunity</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.admin.deal_lost": (
        "CRM admin — deal lost",
        "Deal Lost Notification – {{customer_name}}",
        _SHELL_OPEN
        + "<p>Dear Team,</p>"
        + "<p>The following opportunity has been marked as <strong>Lost</strong>:</p>"
        + "<ul>"
        + "<li><strong>Project Name:</strong> {{opportunity_name}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Salesperson:</strong> {{salesperson_name}}</li>"
        + "<li><strong>Reason for Loss:</strong> {{loss_reason}}</li>"
        + "</ul>"
        + '<p><a href="{{record_url}}">Open opportunity</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.owner.approval_result": (
        "CRM owner — approval result",
        "Your request has been {{approval_status}} – {{record_title}}",
        _SHELL_OPEN
        + "<p>Hello {{owner_name}},</p>"
        + "<p><strong>{{entity_label}}</strong> <em>{{record_title}}</em> has been "
        + "<strong>{{approval_status}}</strong> by {{approver_name}}.</p>"
        + _PARTY_BLOCK
        + "<p><strong>Comments:</strong> {{comments}}</p>"
        + '<p><a href="{{record_url}}">Open record</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.owner.document_submitted": (
        "CRM owner — document submitted",
        "New submission on {{record_title}} – {{document_type}}",
        _SHELL_OPEN
        + "<p>Hello {{owner_name}},</p>"
        + "<p><strong>{{actor_name}}</strong> submitted "
        + "<strong>{{document_type}}</strong> on {{record_title}}.</p>"
        + _PARTY_BLOCK
        + '<p><a href="{{record_url}}">Review submission</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.owner.deal_won": (
        "CRM owner — deal won",
        "Deal Won – {{opportunity_name}}",
        _SHELL_OPEN
        + "<p>Dear {{owner_name}},</p>"
        + "<p>Your opportunity has been successfully <strong>Won</strong>:</p>"
        + "<ul>"
        + "<li><strong>Opportunity Name:</strong> {{opportunity_name}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Final Value:</strong> {{final_value}}</li>"
        + "</ul>"
        + '<p><a href="{{record_url}}">Open opportunity</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.owner.deal_lost": (
        "CRM owner — deal lost",
        "Deal Lost – {{opportunity_name}}",
        _SHELL_OPEN
        + "<p>Dear {{owner_name}},</p>"
        + "<p>Your opportunity has been marked as <strong>Lost</strong>:</p>"
        + "<ul>"
        + "<li><strong>Project Name:</strong> {{opportunity_name}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Reason for Loss:</strong> {{loss_reason}}</li>"
        + "</ul>"
        + '<p><a href="{{record_url}}">Open opportunity</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.assignee.task_assigned": (
        "CRM assignee — task assigned",
        "This is your task: {{task_title}}",
        _SHELL_OPEN
        + "<p>Dear {{assignee_name}},</p>"
        + "<p><strong>This is your task.</strong> You need to submit / complete "
        + "<strong>{{task_title}}</strong> on {{entity_label}} "
        + "<em>{{record_title}}</em>.</p>"
        + "<ul>"
        + _PARTY_ITEMS
        + "<li><strong>Assigned by:</strong> {{assigner_name}}</li>"
        + "<li><strong>Priority:</strong> {{priority}}</li>"
        + "<li><strong>Time to submit:</strong> {{time_allowed}}</li>"
        + "<li><strong>Due by:</strong> {{due_at_label}}</li>"
        + "</ul>"
        + "<p>Please complete this within the time window above to avoid a time breach.</p>"
        + '<p><a href="{{record_url}}">Open My Jobs</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.assignee.submission_result": (
        "CRM assignee — submission result",
        "Your {{document_type}} was {{approval_status}}",
        _SHELL_OPEN
        + "<p>Dear {{assignee_name}},</p>"
        + "<p>Your <strong>{{document_type}}</strong> for "
        + "<em>{{record_title}}</em> was <strong>{{approval_status}}</strong>.</p>"
        + _PARTY_BLOCK
        + "<p><strong>Remarks:</strong> {{comments}}</p>"
        + '<p><a href="{{record_url}}">Open record</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.assignee.followup": (
        "CRM assignee — follow-up reminder",
        "Reminder: Follow-up – {{record_title}}",
        _SHELL_OPEN
        + "<p>Dear {{assignee_name}},</p>"
        + "<p>This is a reminder to follow up on:</p>"
        + "<ul>"
        + "<li><strong>Project / Lead:</strong> {{record_title}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Stage:</strong> {{stage}}</li>"
        + "<li><strong>Idle days:</strong> {{days_idle}}</li>"
        + "</ul>"
        + "<p>Please ensure timely follow-ups to maintain engagement.</p>"
        + '<p><a href="{{record_url}}">Open record</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.approver.action_required": (
        "CRM approver — action required",
        "This is your task: {{approval_type}}",
        _SHELL_OPEN
        + "<p>Dear Approver,</p>"
        + "<p><strong>This is your task.</strong> You need to review and submit your "
        + "decision on the request below.</p>"
        + "<ul>"
        + "<li><strong>Type:</strong> {{approval_type}}</li>"
        + "<li><strong>Record:</strong> {{record_title}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Requested by:</strong> {{requested_by_name}}</li>"
        + "<li><strong>Remarks:</strong> {{remarks}}</li>"
        + "<li><strong>Time to submit:</strong> {{time_allowed}}</li>"
        + "<li><strong>Due by:</strong> {{due_at_label}}</li>"
        + "</ul>"
        + "<p>Please approve or reject within the time window above to avoid a time breach.</p>"
        + '<p><a href="{{record_url}}">Open My Jobs</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
    "crm.email.approver.sla_breach": (
        "CRM approver — SLA time breach",
        "Time breach – {{approval_type}} was not completed on time",
        _SHELL_OPEN
        + "<p>Dear {{recipient_name}},</p>"
        + "<p>An approval was not completed within the configured SLA window.</p>"
        + "<ul>"
        + "<li><strong>Type:</strong> {{approval_type}}</li>"
        + "<li><strong>Record:</strong> {{record_title}}</li>"
        + _PARTY_ITEMS
        + "<li><strong>Due by:</strong> {{due_at_label}}</li>"
        + "<li><strong>Details:</strong> {{remarks}}</li>"
        + "</ul>"
        + "<p>Please action this immediately to clear the time breach.</p>"
        + '<p><a href="{{record_url}}">Open My Jobs</a></p>'
        + _SIGNATURE_HTML
        + _SHELL_CLOSE,
    ),
}


def _frontend_url(path: str) -> str:
    from shared.email_utils import email_app_url

    return email_app_url(path)


def _fmt_money(value: object | None) -> str:
    if value is None or value == "":
        return "—"
    try:
        amount = Decimal(str(value))
        return f"₹{amount:,.2f}"
    except Exception:  # noqa: BLE001
        return str(value)


def _user_label(user: SecUser | None) -> str:
    if user is None:
        return "—"
    return (user.display_name or user.email or "—").strip() or "—"


def _clean_label(value: object | None) -> str:
    return str(value or "").strip()


def _person_name(first: object | None, last: object | None) -> str:
    return " ".join(part for part in (_clean_label(first), _clean_label(last)) if part)


def _row_alive(row: object | None) -> bool:
    return row is not None and not bool(getattr(row, "is_deleted", False))


def _party_from_lead_and_account(*, lead: object | None, account: object | None) -> dict[str, str]:
    """Customer = end customer (sell-through) or lead contact; Company = sales account."""
    company = ""
    if account is not None:
        company = _clean_label(getattr(account, "customer_name", None))
    if not company and lead is not None:
        company = _clean_label(getattr(lead, "company_name", None))

    customer = ""
    if lead is not None:
        end_customer = _clean_label(getattr(lead, "end_customer_name", None))
        contact = _person_name(
            getattr(lead, "first_name", None),
            getattr(lead, "last_name", None),
        )
        if end_customer and end_customer.lower() != company.lower():
            customer = end_customer
        else:
            customer = contact or end_customer
    if not customer and account is not None:
        customer = _person_name(
            getattr(account, "first_name", None),
            getattr(account, "last_name", None),
        ) or _clean_label(getattr(account, "customer_name", None))

    return {
        "customer_name": customer or "—",
        "company_name": company or "—",
    }


def resolve_sales_party_names(
    db: Session,
    entity_type: str | None,
    entity_id: UUID | None,
) -> dict[str, str]:
    """Look up customer + company names for a CRM lead/deal email."""
    empty = {"customer_name": "—", "company_name": "—"}
    kind = (entity_type or "").strip().lower()
    if entity_id is None or not kind:
        return empty

    from modules.crm.models.company import CrmCompany
    from modules.crm.models.lead import CrmLead
    from modules.crm.models.opportunity import CrmOpportunity
    from modules.crm.models.ovf import CrmOvf
    from modules.crm.models.quote import CrmQuote

    lead = None
    opportunity = None
    account = None
    fallback_customer = ""
    fallback_company = ""

    if kind == "lead":
        lead = db.get(CrmLead, entity_id)
        if not _row_alive(lead):
            return empty
    elif kind == "opportunity":
        opportunity = db.get(CrmOpportunity, entity_id)
        if not _row_alive(opportunity):
            return empty
    elif kind == "quote":
        quote = db.get(CrmQuote, entity_id)
        if not _row_alive(quote):
            return empty
        opportunity = db.get(CrmOpportunity, quote.opportunity_id)
        if quote.company_account_id is not None:
            account = db.get(CrmCompany, quote.company_account_id)
        fallback_customer = _clean_label(quote.account_name)
        fallback_company = fallback_customer
    elif kind == "ovf":
        ovf = db.get(CrmOvf, entity_id)
        if not _row_alive(ovf):
            return empty
        opportunity = db.get(CrmOpportunity, ovf.opportunity_id)
        if ovf.company_account_id is not None:
            account = db.get(CrmCompany, ovf.company_account_id)
        fallback_customer = _clean_label(ovf.customer_name)
        fallback_company = _clean_label(ovf.account_name) or fallback_customer
    else:
        return empty

    if opportunity is not None and not _row_alive(opportunity):
        opportunity = None
    if opportunity is not None:
        if opportunity.lead_id is not None:
            lead = db.get(CrmLead, opportunity.lead_id)
            if not _row_alive(lead):
                lead = None
        if account is None and opportunity.company_account_id is not None:
            account = db.get(CrmCompany, opportunity.company_account_id)
    if lead is not None and account is None and getattr(lead, "company_account_id", None) is not None:
        account = db.get(CrmCompany, lead.company_account_id)
    if not _row_alive(account):
        account = None

    party = _party_from_lead_and_account(lead=lead, account=account)
    if party["customer_name"] == "—" and fallback_customer:
        party["customer_name"] = fallback_customer
    if party["company_name"] == "—" and fallback_company:
        party["company_name"] = fallback_company
    return party


def _format_due_at_label(due_at: datetime | None) -> str:
    if due_at is None:
        return "As soon as possible"
    when = due_at
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    local = when.astimezone(ZoneInfo("Asia/Kolkata"))
    return local.strftime("%d %b %Y, %I:%M %p IST")


def _format_time_allowed(
    *,
    due_at: datetime | None,
    created_at: datetime | None = None,
) -> str:
    if due_at is None:
        return "Please complete as soon as possible"
    start = created_at or datetime.now(timezone.utc)
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    end = due_at if due_at.tzinfo else due_at.replace(tzinfo=timezone.utc)
    seconds = max(0, int((end - start).total_seconds()))
    days, rem = divmod(seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes = rem // 60
    parts: list[str] = []
    if days:
        parts.append(f"{days} day{'s' if days != 1 else ''}")
    if hours:
        parts.append(f"{hours} hour{'s' if hours != 1 else ''}")
    if minutes and not days:
        parts.append(f"{minutes} minute{'s' if minutes != 1 else ''}")
    if not parts:
        parts.append("less than 1 minute")
    return f"You have {' '.join(parts)} to submit"


class CrmEmailNotificationService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._notif = NotificationService(db)
        self._users = CrmUserLookupAdapter(db)

    def _ensure_template(self, tenant_id: UUID, template_code: str, created_by: UUID | None):
        from modules.foundation.models.notification import NtfTemplate

        name, subject, body = CRM_EMAIL_TEMPLATES[template_code]
        tpl = self._notif.get_or_create_template(
            tenant_id=tenant_id,
            template_code=template_code,
            template_name=name,
            channel="email",
            subject_template=subject,
            body_template=body,
            created_by=created_by,
        )
        # Keep stock CRM templates in sync so new placeholders (e.g. SLA due) ship.
        row = self._db.scalar(
            select(NtfTemplate).where(
                NtfTemplate.id == tpl.id,
                NtfTemplate.tenant_id == tenant_id,
                NtfTemplate.is_deleted.is_(False),
            )
        )
        if row is not None and (
            row.subject_template != subject
            or row.body_template != body
            or row.template_name != name
        ):
            row.subject_template = subject
            row.body_template = body
            row.template_name = name
            self._db.flush()
            tpl.subject_template = subject
            tpl.body_template = body
            tpl.template_name = name
        return tpl

    def _get_user(self, tenant_id: UUID, user_id: UUID | None) -> SecUser | None:
        if user_id is None:
            return None
        return self._db.scalar(
            select(SecUser).where(
                SecUser.id == user_id,
                SecUser.tenant_id == tenant_id,
                SecUser.is_deleted.is_(False),
            )
        )

    def _send(
        self,
        *,
        tenant_id: UUID,
        template_code: str,
        event_type: str,
        recipient_user_id: UUID | None,
        payload: dict,
        created_by: UUID | None = None,
        exclude_user_ids: set[UUID] | None = None,
        attachments: list[dict] | None = None,
    ) -> bool:
        if recipient_user_id is None:
            return False
        if exclude_user_ids and recipient_user_id in exclude_user_ids:
            return False
        user = self._get_user(tenant_id, recipient_user_id)
        email = (user.email or "").strip() if user else ""
        if not email:
            logger.info("CRM email skip %s: no email for user %s", template_code, recipient_user_id)
            return False
        try:
            tpl = self._ensure_template(tenant_id, template_code, created_by)
            enriched = dict(payload)
            if not _clean_label(enriched.get("customer_name")):
                enriched["customer_name"] = "—"
            if not _clean_label(enriched.get("company_name")):
                enriched["company_name"] = "—"
            # Stamp rendered subject so Deliveries UI can show it without re-render.
            if not enriched.get("_subject"):
                enriched["_subject"] = render_template(tpl.subject_template, enriched) or template_code
            if not enriched.get("_body"):
                enriched["_body"] = render_template(tpl.body_template, enriched)
            if attachments:
                enriched["_attachments"] = attachments
            self._notif.send(
                tenant_id=tenant_id,
                template_id=tpl.id,
                event_type=event_type,
                recipient_user_id=recipient_user_id,
                recipient_address=email,
                payload_json=enriched,
                created_by=created_by,
                channel_override="email",
            )
            return True
        except Exception:  # noqa: BLE001 - never break CRM flows on mail failure
            logger.exception("CRM email send failed template=%s to=%s", template_code, email)
            return False

    def _admin_ids(self, tenant_id: UUID) -> list[UUID]:
        return CrmModuleAdminService(self._db).list_admin_user_ids(tenant_id)

    def _owner_user_id(self, tenant_id: UUID, owner_employee_id: UUID | None) -> UUID | None:
        return self._users.resolve_employee_user_id(tenant_id, owner_employee_id)

    def _company_name(self, company_account_id: UUID | None, fallback: str | None = None) -> str:
        if company_account_id is None:
            return (fallback or "").strip() or "—"
        from modules.crm.models.company import CrmCompany

        row = self._db.get(CrmCompany, company_account_id)
        if row is None:
            return (fallback or "").strip() or "—"
        return (row.customer_name or fallback or "—").strip() or "—"

    def _party_names(
        self,
        entity_type: str | None,
        entity_id: UUID | None,
        *,
        customer_name: str | None = None,
        company_name: str | None = None,
    ) -> dict[str, str]:
        party = resolve_sales_party_names(self._db, entity_type, entity_id)
        if party["customer_name"] == "—" and _clean_label(customer_name):
            party["customer_name"] = _clean_label(customer_name)
        if party["company_name"] == "—" and _clean_label(company_name):
            party["company_name"] = _clean_label(company_name)
        return party

    # ── Admin: lead created ─────────────────────────────────────────────

    def notify_admins_lead_created(
        self,
        *,
        tenant_id: UUID,
        lead_id: UUID,
        lead_code: str,
        lead_name: str,
        company_name: str,
        owner_name: str,
        expected_value: object | None,
        lead_source: str,
        created_by: UUID | None,
    ) -> int:
        actor = self._get_user(tenant_id, created_by)
        party = self._party_names("lead", lead_id, company_name=company_name)
        payload = {
            "lead_code": lead_code,
            "lead_name": lead_name or lead_code,
            "customer_name": party["customer_name"],
            "company_name": party["company_name"] if party["company_name"] != "—" else (company_name or "—"),
            "owner_name": owner_name or "—",
            "expected_value": _fmt_money(expected_value),
            "lead_source": lead_source or "—",
            "created_by_name": _user_label(actor),
            "record_url": _frontend_url(f"/crm/leads/{lead_id}"),
        }
        sent = 0
        for uid in self._admin_ids(tenant_id):
            if self._send(
                tenant_id=tenant_id,
                template_code="crm.email.admin.lead_created",
                event_type="crm.email.admin.lead_created",
                recipient_user_id=uid,
                payload=payload,
                created_by=created_by,
            ):
                sent += 1
        return sent

    # ── Admin + owner: deal won / lost ──────────────────────────────────

    def notify_deal_won(
        self,
        *,
        tenant_id: UUID,
        opportunity_id: UUID,
        opportunity_name: str,
        customer_name: str,
        salesperson_name: str,
        final_value: object | None,
        owner_employee_id: UUID | None,
        created_by: UUID | None,
    ) -> int:
        party = self._party_names(
            "opportunity",
            opportunity_id,
            customer_name=customer_name,
            company_name=customer_name,
        )
        payload = {
            "opportunity_name": opportunity_name or "Opportunity",
            "customer_name": party["customer_name"],
            "company_name": party["company_name"],
            "salesperson_name": salesperson_name or "—",
            "final_value": _fmt_money(final_value),
            "record_url": _frontend_url(f"/crm/opportunities/{opportunity_id}"),
        }
        sent = 0
        for uid in self._admin_ids(tenant_id):
            if self._send(
                tenant_id=tenant_id,
                template_code="crm.email.admin.deal_won",
                event_type="crm.email.admin.deal_won",
                recipient_user_id=uid,
                payload=payload,
                created_by=created_by,
            ):
                sent += 1

        owner_uid = self._owner_user_id(tenant_id, owner_employee_id)
        owner = self._get_user(tenant_id, owner_uid)
        owner_payload = {
            **payload,
            "owner_name": _user_label(owner),
        }
        if self._send(
            tenant_id=tenant_id,
            template_code="crm.email.owner.deal_won",
            event_type="crm.email.owner.deal_won",
            recipient_user_id=owner_uid,
            payload=owner_payload,
            created_by=created_by,
        ):
            sent += 1
        return sent

    def notify_deal_lost(
        self,
        *,
        tenant_id: UUID,
        opportunity_id: UUID,
        opportunity_name: str,
        customer_name: str,
        salesperson_name: str,
        loss_reason: str | None,
        owner_employee_id: UUID | None,
        created_by: UUID | None,
    ) -> int:
        party = self._party_names(
            "opportunity",
            opportunity_id,
            customer_name=customer_name,
            company_name=customer_name,
        )
        payload = {
            "opportunity_name": opportunity_name or "Opportunity",
            "customer_name": party["customer_name"],
            "company_name": party["company_name"],
            "salesperson_name": salesperson_name or "—",
            "loss_reason": (loss_reason or "").strip() or "—",
            "record_url": _frontend_url(f"/crm/opportunities/{opportunity_id}"),
        }
        sent = 0
        for uid in self._admin_ids(tenant_id):
            if self._send(
                tenant_id=tenant_id,
                template_code="crm.email.admin.deal_lost",
                event_type="crm.email.admin.deal_lost",
                recipient_user_id=uid,
                payload=payload,
                created_by=created_by,
            ):
                sent += 1

        owner_uid = self._owner_user_id(tenant_id, owner_employee_id)
        owner = self._get_user(tenant_id, owner_uid)
        owner_payload = {**payload, "owner_name": _user_label(owner)}
        if self._send(
            tenant_id=tenant_id,
            template_code="crm.email.owner.deal_lost",
            event_type="crm.email.owner.deal_lost",
            recipient_user_id=owner_uid,
            payload=owner_payload,
            created_by=created_by,
        ):
            sent += 1
        return sent

    # ── Owner: approval result ──────────────────────────────────────────

    def notify_owner_approval_result(
        self,
        *,
        tenant_id: UUID,
        recipient_user_id: UUID | None,
        owner_name: str | None,
        entity_label: str,
        record_title: str,
        approval_status: str,
        approver_name: str,
        comments: str | None,
        record_url: str,
        created_by: UUID | None,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
    ) -> bool:
        party = self._party_names(entity_type, entity_id)
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.owner.approval_result",
            event_type="crm.email.owner.approval_result",
            recipient_user_id=recipient_user_id,
            payload={
                "owner_name": owner_name or "—",
                "entity_label": entity_label,
                "record_title": record_title,
                "approval_status": approval_status,
                "approver_name": approver_name or "—",
                "comments": (comments or "").strip() or "—",
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "record_url": record_url,
            },
            created_by=created_by,
        )

    # ── Owner: document submitted ───────────────────────────────────────

    def notify_owner_document_submitted(
        self,
        *,
        tenant_id: UUID,
        owner_employee_id: UUID | None,
        actor_user_id: UUID | None,
        document_type: str,
        record_title: str,
        record_url: str,
        created_by: UUID | None,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
    ) -> bool:
        owner_uid = self._owner_user_id(tenant_id, owner_employee_id)
        if owner_uid is None:
            return False
        owner = self._get_user(tenant_id, owner_uid)
        actor = self._get_user(tenant_id, actor_user_id)
        party = self._party_names(entity_type, entity_id)
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.owner.document_submitted",
            event_type="crm.email.owner.document_submitted",
            recipient_user_id=owner_uid,
            payload={
                "owner_name": _user_label(owner),
                "actor_name": _user_label(actor),
                "document_type": document_type,
                "record_title": record_title,
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "record_url": record_url,
            },
            created_by=created_by,
        )

    # ── Assignee: task assigned + approver action required ──────────────

    def notify_task_assigned_and_approver(
        self,
        *,
        tenant_id: UUID,
        assignee_user_id: UUID | None,
        task_title: str,
        entity_type: str,
        entity_id: UUID,
        action: str | None,
        assigner_user_id: UUID | None,
        priority: str,
        remarks: str | None,
        is_admin_copy: bool,
        attachments: list[dict] | None = None,
        due_at: datetime | None = None,
        created_at: datetime | None = None,
    ) -> int:
        if assignee_user_id is None or is_admin_copy:
            return 0
        assignee = self._get_user(tenant_id, assignee_user_id)
        assigner = self._get_user(tenant_id, assigner_user_id)
        entity_label = entity_type.replace("_", " ").title()
        action_key = (action or "").strip().lower()
        # SCM freight is completed from Procurement My Jobs (assignees often have no CRM module).
        if action_key == "provide_freight":
            jobs_url = _frontend_url("/procurement/my-jobs")
        else:
            jobs_url = _frontend_url("/crm/my-jobs")
        # approve_* / approve → action-required; provide_* / other work → assignment.
        use_approver = action_key.startswith("approve") or action_key in {"approve", "approve_internally"}
        # Quote/OVF approval mails should include the print PDF for primary approvers.
        mail_attachments = attachments if use_approver else None
        due_at_label = _format_due_at_label(due_at)
        time_allowed = _format_time_allowed(due_at=due_at, created_at=created_at)
        party = self._party_names(entity_type, entity_id)

        sent = 0
        if use_approver:
            if self._send(
                tenant_id=tenant_id,
                template_code="crm.email.approver.action_required",
                event_type="crm.email.approver.action_required",
                recipient_user_id=assignee_user_id,
                payload={
                    "approval_type": task_title,
                    "record_title": task_title,
                    "customer_name": party["customer_name"],
                    "company_name": party["company_name"],
                    "requested_by_name": _user_label(assigner),
                    "remarks": (remarks or "").strip() or "—",
                    "due_at_label": due_at_label,
                    "time_allowed": time_allowed,
                    "record_url": jobs_url,
                },
                created_by=assigner_user_id,
                attachments=mail_attachments,
            ):
                sent += 1
            return sent

        if self._send(
            tenant_id=tenant_id,
            template_code="crm.email.assignee.task_assigned",
            event_type="crm.email.assignee.task_assigned",
            recipient_user_id=assignee_user_id,
            payload={
                "assignee_name": _user_label(assignee),
                "task_title": task_title,
                "entity_label": entity_label,
                "record_title": task_title,
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "assigner_name": _user_label(assigner),
                "priority": priority or "normal",
                "due_at_label": due_at_label,
                "time_allowed": time_allowed,
                "record_url": jobs_url,
            },
            created_by=assigner_user_id,
        ):
            sent += 1
        return sent

    def notify_assignee_submission_result(
        self,
        *,
        tenant_id: UUID,
        recipient_user_id: UUID | None,
        document_type: str,
        record_title: str,
        approval_status: str,
        comments: str | None,
        record_url: str,
        created_by: UUID | None,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
    ) -> bool:
        user = self._get_user(tenant_id, recipient_user_id)
        party = self._party_names(entity_type, entity_id)
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.assignee.submission_result",
            event_type="crm.email.assignee.submission_result",
            recipient_user_id=recipient_user_id,
            payload={
                "assignee_name": _user_label(user),
                "document_type": document_type,
                "record_title": record_title,
                "approval_status": approval_status,
                "comments": (comments or "").strip() or "—",
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "record_url": record_url,
            },
            created_by=created_by,
        )

    def notify_sla_breach(
        self,
        *,
        tenant_id: UUID,
        recipient_user_id: UUID | None,
        approval_type: str,
        record_title: str,
        due_at_label: str,
        remarks: str,
        record_url: str,
        created_by: UUID | None = None,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
    ) -> bool:
        user = self._get_user(tenant_id, recipient_user_id)
        party = self._party_names(entity_type, entity_id)
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.approver.sla_breach",
            event_type="crm.email.approver.sla_breach",
            recipient_user_id=recipient_user_id,
            payload={
                "recipient_name": _user_label(user),
                "approval_type": approval_type,
                "record_title": record_title,
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "due_at_label": due_at_label or "—",
                "remarks": (remarks or "").strip() or "—",
                "record_url": record_url,
            },
            created_by=created_by,
        )

    def notify_followup(
        self,
        *,
        tenant_id: UUID,
        recipient_user_id: UUID | None,
        record_title: str,
        customer_name: str,
        stage: str,
        days_idle: int,
        record_url: str,
        created_by: UUID | None = None,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
        company_name: str | None = None,
    ) -> bool:
        user = self._get_user(tenant_id, recipient_user_id)
        party = self._party_names(
            entity_type,
            entity_id,
            customer_name=customer_name,
            company_name=company_name or customer_name,
        )
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.assignee.followup",
            event_type="crm.email.assignee.followup",
            recipient_user_id=recipient_user_id,
            payload={
                "assignee_name": _user_label(user),
                "record_title": record_title,
                "customer_name": party["customer_name"],
                "company_name": party["company_name"],
                "stage": stage or "—",
                "days_idle": str(days_idle),
                "record_url": record_url,
            },
            created_by=created_by,
        )

    def notify_company_access_granted(
        self,
        *,
        tenant_id: UUID,
        recipient_user_id: UUID | None,
        company_account_id: UUID,
        company_name: str,
        member_role: str,
        granted_by: UUID | None,
    ) -> bool:
        user = self._get_user(tenant_id, recipient_user_id)
        role_label = (member_role or "sales").replace("_", " ").title()
        return self._send(
            tenant_id=tenant_id,
            template_code="crm.email.assignee.company_access_granted",
            event_type="crm.email.assignee.company_access_granted",
            recipient_user_id=recipient_user_id,
            payload={
                "recipient_name": _user_label(user),
                "company_name": company_name or "—",
                "member_role": role_label,
                "record_url": _frontend_url(f"/crm/companies/{company_account_id}"),
            },
            created_by=granted_by,
        )

    def notify_admins_company_access_requested(
        self,
        *,
        tenant_id: UUID,
        company_account_id: UUID,
        company_name: str,
        requester_name: str,
        note: str | None,
        created_by: UUID | None,
    ) -> int:
        del company_account_id  # reserved for deep-link to company when permitted
        payload = {
            "company_name": company_name or "—",
            "requester_name": requester_name or "—",
            "note": (note or "").strip() or "—",
            "record_url": _frontend_url("/crm/my-jobs"),
        }
        sent = 0
        for admin_id in self._admin_ids(tenant_id):
            if self._send(
                tenant_id=tenant_id,
                template_code="crm.email.admin.company_access_requested",
                event_type="crm.email.admin.company_access_requested",
                recipient_user_id=admin_id,
                payload=payload,
                created_by=created_by,
                exclude_user_ids={created_by} if created_by else None,
            ):
                sent += 1
        return sent


def entity_record_url(entity_type: str, entity_id: UUID) -> str:
    return {
        "opportunity": _frontend_url(f"/crm/opportunities/{entity_id}"),
        "lead": _frontend_url(f"/crm/leads/{entity_id}"),
        "quote": _frontend_url(f"/crm/quotes/{entity_id}"),
        "ovf": _frontend_url(f"/crm/ovf/{entity_id}"),
        "company_access_request": _frontend_url("/crm/my-jobs"),
    }.get(entity_type, _frontend_url("/crm/my-jobs"))
