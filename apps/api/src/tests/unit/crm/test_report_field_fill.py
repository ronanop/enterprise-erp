"""Unit tests for CRM report field fill helpers."""

from decimal import Decimal
from types import SimpleNamespace

from modules.crm.service.report_field_fill import (
    REPORT_EMPTY,
    custom_overlay_namespace,
    display_report_value,
    first_amount,
    lookup_name,
    parse_money,
    zoho_tail,
)


def test_parse_money_scientific_and_inr():
    assert parse_money("2.1722085E7") == Decimal("2.1722085E7")
    assert parse_money("₹12,50,000.00") == Decimal("1250000.00")
    assert parse_money("") is None


def test_first_amount_skips_zero_until_real_value():
    assert first_amount(0, "0.0", "21722085") == Decimal("21722085")
    assert first_amount(None, 0) == Decimal("0")


def test_opportunity_custom_overlay_maps_zoho_labels():
    row = SimpleNamespace(
        custom_fields={
            "Email": "sumit.sharma@beetel.in",
            "Mobile": "9876543210",
            "Expected Business Amount": "2.1722085E7",
            "Expected Revenue": "0.0",
            "Deal Won Amount": "2.1722085E7",
            "Purchase Model": "CAPEX",
            "Product Type": "Hardware & Services",
            "End Customer": "BEETEL TELETECH LIMITED",
            "Contact Name": "Sumit Sharma",
            "OEM Name ..id": "zcrm_840394000001321037",
            "Account Name": "BEETEL TELETECH LIMITED",
        }
    )
    overlay = custom_overlay_namespace(row, "opportunities")
    assert overlay.email == "sumit.sharma@beetel.in"
    assert overlay.mobile == "9876543210"
    assert overlay.expected_amount == Decimal("2.1722085E7")
    assert overlay.deal_won_amount == Decimal("2.1722085E7")
    assert overlay.purchase_model == "CAPEX"
    assert overlay.product_type == "Hardware & Services"
    assert overlay.end_customer_name == "BEETEL TELETECH LIMITED"
    assert overlay.first_name == "Sumit"
    assert overlay.last_name == "Sharma"
    assert overlay.company_name == "BEETEL TELETECH LIMITED"
    assert overlay._oem_zoho_id == "zcrm_840394000001321037"


def test_display_report_value_never_blank_or_zero_amount():
    assert display_report_value("email", None) == REPORT_EMPTY
    assert display_report_value("email", "  ") == REPORT_EMPTY
    assert display_report_value("expected_revenue", 0) == REPORT_EMPTY
    assert display_report_value("expected_revenue", 1250) == 1250
    assert display_report_value("locked", False) is False


def test_oem_lookup_by_zoho_tail():
    assert zoho_tail("zcrm_840394000001321037") == "000001321037"
    name = lookup_name(
        "zcrm_840394000001321037",
        {"000001321037": "Fortinet"},
    )
    assert name == "Fortinet"
