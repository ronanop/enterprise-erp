"""Zoho Opportunities report stage mapping."""

from types import SimpleNamespace

from modules.crm.service.opportunity_timeline_service import (
    _imported_zoho_report_stage,
    _opportunity_is_lost,
    _report_terminal_stage,
)


def _opp(**kwargs):
    base = {
        "status": "open",
        "blueprint_state": "quote_in_progress",
        "custom_fields": {"zoho_id": "zcrm_1", "zoho_stage": "Quote Sent"},
    }
    base.update(kwargs)
    return SimpleNamespace(**base)


def test_imported_quote_sent_maps_to_quote_sent():
    assert _imported_zoho_report_stage(_opp()) == "Quote Sent"


def test_imported_deal_won_maps_to_ovf_shared():
    opp = _opp(custom_fields={"zoho_id": "zcrm_1", "zoho_stage": "Deal Won"})
    assert _report_terminal_stage(opp, ovfs=[]) == "OVF Shared to SCM"


def test_lost_beats_later_ovf_shared_stage():
    opp = _opp(
        status="lost",
        blueprint_state="lost",
        custom_fields={"zoho_id": "zcrm_1", "zoho_stage": "Lost Deal"},
    )
    ovf = SimpleNamespace(blueprint_state="shared_scm", deal_won=True)
    assert _opportunity_is_lost(opp)
    assert _report_terminal_stage(opp, ovfs=[ovf]) == "Lost Deal"


def test_waiting_for_approval_maps_to_quote_sent_for_approval():
    opp = _opp(custom_fields={"zoho_id": "zcrm_1", "zoho_stage": "Waiting for Approval(Internal Team)"})
    assert _imported_zoho_report_stage(opp) == "Quote Sent for Approval"


def test_imported_open_zoho_stage_beats_stale_lost_status():
    opp = _opp(
        status="lost",
        blueprint_state="lost",
        custom_fields={"zoho_id": "zcrm_1", "zoho_stage": "Waiting for Approval(Internal Team)"},
    )
    assert _report_terminal_stage(opp, ovfs=[]) == "Quote Sent for Approval"


def test_native_open_deal_has_no_zoho_report_stage():
    opp = _opp(custom_fields={})
    assert _imported_zoho_report_stage(opp) is None
