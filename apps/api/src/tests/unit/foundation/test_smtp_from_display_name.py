"""From display names: iConnect Plus {Module}."""

from shared.email_utils import (
    format_smtp_from_header,
    resolve_smtp_from_display_name,
    uses_procurement_mailbox,
)


def test_module_display_names() -> None:
    assert resolve_smtp_from_display_name(event_type="crm.email.admin.lead_created") == (
        "iConnect Plus CRM"
    )
    assert resolve_smtp_from_display_name(event_type="hr.leave_submitted") == "iConnect Plus HRMS"
    assert resolve_smtp_from_display_name(event_type="project.site_stage_assigned") == (
        "iConnect Plus Projects"
    )
    assert resolve_smtp_from_display_name(event_type="procurement.po_sent_to_vendor") == (
        "iConnect Plus Procurement"
    )
    assert resolve_smtp_from_display_name(event_type="auth.password_reset") == "iConnect Plus ERP"
    assert resolve_smtp_from_display_name(event_type="org.email.module_assigned") == (
        "iConnect Plus ERP"
    )
    assert resolve_smtp_from_display_name(event_type="marketing.campaign") == (
        "iConnect Plus Marketing"
    )
    assert resolve_smtp_from_display_name(event_type="finance.invoice") == "iConnect Plus Finance"
    assert resolve_smtp_from_display_name(event_type=None) == "iConnect Plus ERP"


def test_payload_override() -> None:
    assert (
        resolve_smtp_from_display_name(
            event_type="crm.lead",
            payload={"_from_name": "Custom Sender"},
        )
        == "Custom Sender"
    )


def test_format_from_header() -> None:
    assert (
        format_smtp_from_header(
            display_name="iConnect Plus CRM",
            address="connectplus@cachedigitech.com",
        )
        == "iConnect Plus CRM <connectplus@cachedigitech.com>"
    )


def test_procurement_mailbox_only_for_vendor_customer() -> None:
    assert uses_procurement_mailbox(event_type="procurement.po_sent_to_vendor") is True
    assert uses_procurement_mailbox(event_type="procurement.vendor_po_issued") is True
    assert uses_procurement_mailbox(event_type="procurement.order_acknowledged") is True
    assert uses_procurement_mailbox(event_type="proc.email.approver.action_required") is False
    assert (
        uses_procurement_mailbox(
            event_type="proc.email.approver.action_required",
            payload={"_from_mailbox": "connectplus"},
        )
        is False
    )
    assert (
        uses_procurement_mailbox(
            event_type="something.else",
            payload={"_mail_audience": "vendor"},
        )
        is True
    )
