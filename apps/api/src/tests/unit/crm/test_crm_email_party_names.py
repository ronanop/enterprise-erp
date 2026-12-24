"""Customer + company names on CRM sales notification emails."""

from types import SimpleNamespace
from uuid import uuid4

from modules.crm.service.crm_email_notification_service import (
    CRM_EMAIL_TEMPLATES,
    _party_from_lead_and_account,
    resolve_sales_party_names,
)
from modules.foundation.service.engines.email_delivery_engine import render_template


def test_sell_through_uses_end_customer_and_account_company():
    lead = SimpleNamespace(
        first_name="Anita",
        last_name="Shah",
        company_name="Partner Co",
        end_customer_name="Metro Hospitals",
    )
    account = SimpleNamespace(customer_name="Partner Co", first_name="Anita", last_name="Shah")
    party = _party_from_lead_and_account(lead=lead, account=account)
    assert party == {"customer_name": "Metro Hospitals", "company_name": "Partner Co"}


def test_sell_to_uses_contact_as_customer_and_account_as_company():
    lead = SimpleNamespace(
        first_name="Ravi",
        last_name="Mehta",
        company_name="Acme Ltd",
        end_customer_name="Acme Ltd",
    )
    account = SimpleNamespace(customer_name="Acme Ltd", first_name=None, last_name=None)
    party = _party_from_lead_and_account(lead=lead, account=account)
    assert party == {"customer_name": "Ravi Mehta", "company_name": "Acme Ltd"}


def test_missing_lead_falls_back_to_account_contact():
    account = SimpleNamespace(customer_name="Nova Systems", first_name="Priya", last_name="Nair")
    party = _party_from_lead_and_account(lead=None, account=account)
    assert party == {"customer_name": "Priya Nair", "company_name": "Nova Systems"}


def test_resolve_lead_party_from_session():
    lead_id = uuid4()
    account_id = uuid4()
    lead = SimpleNamespace(
        id=lead_id,
        is_deleted=False,
        first_name="Kiran",
        last_name="Das",
        company_name="Old Name",
        end_customer_name=None,
        company_account_id=account_id,
    )
    account = SimpleNamespace(
        id=account_id,
        is_deleted=False,
        customer_name="Cache Customer Pvt Ltd",
        first_name=None,
        last_name=None,
    )

    class _Db:
        def get(self, model, row_id):
            name = getattr(model, "__name__", "")
            if name == "CrmLead" and row_id == lead_id:
                return lead
            if name == "CrmCompany" and row_id == account_id:
                return account
            return None

    party = resolve_sales_party_names(_Db(), "lead", lead_id)
    assert party == {"customer_name": "Kiran Das", "company_name": "Cache Customer Pvt Ltd"}


def test_sales_email_templates_include_customer_and_company():
    sales_codes = [
        "crm.email.admin.lead_created",
        "crm.email.admin.deal_won",
        "crm.email.admin.deal_lost",
        "crm.email.owner.approval_result",
        "crm.email.owner.document_submitted",
        "crm.email.owner.deal_won",
        "crm.email.owner.deal_lost",
        "crm.email.assignee.task_assigned",
        "crm.email.assignee.submission_result",
        "crm.email.assignee.followup",
        "crm.email.approver.action_required",
        "crm.email.approver.sla_breach",
    ]
    payload = {
        "customer_name": "Metro Hospitals",
        "company_name": "Partner Co",
        "lead_code": "LD-1",
        "lead_name": "Hospital WiFi",
        "created_by_name": "Admin",
        "owner_name": "Sales",
        "expected_value": "—",
        "lead_source": "Referral",
        "record_url": "https://example.test/lead",
        "opportunity_name": "Hospital WiFi",
        "salesperson_name": "Sales",
        "final_value": "—",
        "loss_reason": "Budget",
        "entity_label": "Opportunity",
        "record_title": "Approve BOQ",
        "approval_status": "approved",
        "approver_name": "Pre-Sales",
        "comments": "OK",
        "actor_name": "Pre-Sales",
        "document_type": "BOQ",
        "assignee_name": "Pre-Sales",
        "task_title": "Attach BOQ",
        "entity_label": "Lead",
        "assigner_name": "Sales",
        "priority": "normal",
        "time_allowed": "You have 6 hours to submit",
        "due_at_label": "Today",
        "stage": "open",
        "days_idle": "7",
        "approval_type": "BOQ approval",
        "requested_by_name": "Sales",
        "remarks": "Please review",
        "recipient_name": "Manager",
    }
    for code in sales_codes:
        _name, _subject, body = CRM_EMAIL_TEMPLATES[code]
        assert "{{customer_name}}" in body, code
        assert "{{company_name}}" in body, code
        rendered = render_template(body, payload)
        assert "Metro Hospitals" in rendered, code
        assert "Partner Co" in rendered, code
        assert "{{customer_name}}" not in rendered, code
        assert "{{company_name}}" not in rendered, code
