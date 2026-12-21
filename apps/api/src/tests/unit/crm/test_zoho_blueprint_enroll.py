"""Null-blueprint Zoho enrollment → operable sales states."""

from types import SimpleNamespace

from modules.crm.domain.zoho_blueprint_enroll import infer_null_blueprint_enrollment


def test_already_enrolled_noop():
    opp = SimpleNamespace(blueprint_state="open", custom_fields={})
    assert infer_null_blueprint_enrollment(opp) == {}


def test_qualification_with_oem_quote_goes_quote_ready():
    opp = SimpleNamespace(
        blueprint_state=None,
        status="open",
        current_stage="qualification",
        locked=False,
        product_type=None,
        boq_attached=False,
        sow_attached=False,
        oem_quote_attached=False,
        oem_quotation_received=False,
        customer_po_attached=False,
        custom_fields={
            "import_source": "zoho",
            "Product Type": "Services",
            "BOQ recieved yes": "Yes",
            "OEM Quotation Rec.": "Yes",
        },
    )
    updates = infer_null_blueprint_enrollment(opp)
    assert updates["blueprint_state"] == "quote_ready"
    assert updates["product_type"] == "Services"
    assert updates["has_services"] is True
    assert updates["boq_attached"] is True
    assert updates["oem_quote_attached"] is True


def test_plain_open_when_no_zoho_progress_flags():
    opp = SimpleNamespace(
        blueprint_state=None,
        status="open",
        current_stage="qualification",
        locked=False,
        product_type="Hardware",
        boq_attached=False,
        sow_attached=False,
        oem_quote_attached=False,
        oem_quotation_received=False,
        customer_po_attached=False,
        custom_fields={"import_source": "zoho"},
    )
    updates = infer_null_blueprint_enrollment(opp)
    assert updates["blueprint_state"] == "open"
    assert "product_type" not in updates


def test_won_status_maps_to_won():
    opp = SimpleNamespace(
        blueprint_state=None,
        status="won",
        current_stage="qualification",
        locked=True,
        product_type=None,
        custom_fields={},
    )
    assert infer_null_blueprint_enrollment(opp)["blueprint_state"] == "won"
