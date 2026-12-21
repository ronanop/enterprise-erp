"""Enroll Zoho-imported (or other null-blueprint) opportunities onto the sales flow.

Migrated rows often have ``blueprint_state IS NULL``. The UI still shows
"Opportunity Open" via a display fallback, but ``allowed_actions`` stays empty
because only non-null blueprint rows are treated as sales-blueprint deals.

This module derives a usable ``blueprint_state`` (+ document flags / product
type) from Zoho custom_fields and classic ``current_stage`` so Sales can operate
the same Transitions as net-new CRM deals.
"""

from __future__ import annotations

from typing import Any


def _truthy_zoho(value: Any) -> bool:
    return str(value or "").strip().casefold() in {"yes", "y", "true", "1"}


def _cf_get(cf: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in cf and cf[key] is not None and str(cf[key]).strip() != "":
            return cf[key]
    # Case-insensitive fallback for Zoho CSV header drift.
    lowered = {str(k).casefold(): v for k, v in cf.items()}
    for key in keys:
        hit = lowered.get(key.casefold())
        if hit is not None and str(hit).strip() != "":
            return hit
    return None


def _product_flags(product_type: str | None) -> tuple[bool, bool, bool]:
    parts = {
        p.strip().lower()
        for p in (product_type or "").replace("&", ",").split(",")
        if p.strip()
    }
    return ("hardware" in parts, "software" in parts, "services" in parts)


def infer_null_blueprint_enrollment(record: Any) -> dict[str, Any]:
    """Return column updates to enroll a null-``blueprint_state`` opportunity.

    Empty dict means no change (already enrolled, or terminal without mapping).
    """
    if getattr(record, "blueprint_state", None):
        return {}

    cf = getattr(record, "custom_fields", None) or {}
    if not isinstance(cf, dict):
        cf = {}

    status = str(getattr(record, "status", None) or "").strip().lower()
    updates: dict[str, Any] = {}

    product_type = getattr(record, "product_type", None) or None
    if not product_type:
        raw_pt = _cf_get(cf, "Product Type", "product_type")
        if raw_pt:
            product_type = str(raw_pt).strip()[:500] or None
            if product_type:
                updates["product_type"] = product_type
                hw, sw, svc = _product_flags(product_type)
                updates["has_hardware"] = hw
                updates["has_software"] = sw
                updates["has_services"] = svc

    boq_yes = _truthy_zoho(_cf_get(cf, "BOQ recieved yes", "BOQ received yes", "boq_received"))
    sow_yes = _truthy_zoho(_cf_get(cf, "Sow recieved yes", "SOW received yes", "sow_received"))
    oem_yes = _truthy_zoho(
        _cf_get(cf, "OEM Quotation Rec.", "OEM Quotation Rec", "OEM Quotation Received")
    )
    po_yes = _truthy_zoho(_cf_get(cf, "PO Received", "Customer PO Received", "po_received"))

    if boq_yes and not getattr(record, "boq_attached", False):
        updates["boq_attached"] = True
    if sow_yes and not getattr(record, "sow_attached", False):
        updates["sow_attached"] = True
    if oem_yes:
        if not getattr(record, "oem_quotation_received", False):
            updates["oem_quotation_received"] = True
        if not getattr(record, "oem_quote_attached", False):
            updates["oem_quote_attached"] = True
    if po_yes and not getattr(record, "customer_po_attached", False):
        updates["customer_po_attached"] = True

    if status == "won":
        updates["blueprint_state"] = "won"
        return updates
    if status == "lost":
        updates["blueprint_state"] = "lost"
        return updates

    # Prefer explicit Zoho Deal Process stage when present; else classic stage.
    zoho_stage = str(
        _cf_get(cf, "zoho_stage", "Stage", "Stages")
        or getattr(record, "current_stage", None)
        or ""
    ).strip()
    stage_key = zoho_stage.casefold().replace("recieved", "received")

    # Coarse progression from Zoho stage text / attachment flags.
    if status == "won" or "deal won" in stage_key or "closed won" in stage_key:
        state = "won"
    elif "deal lost" in stage_key or "lost deal" in stage_key or "closed lost" in stage_key:
        state = "lost"
    elif po_yes or "po approved" in stage_key:
        state = "ovf_ready" if "po approved" in stage_key else "po_pending"
    elif "quote accepted" in stage_key:
        state = "po_pending"
    elif any(
        needle in stage_key
        for needle in (
            "customer quote",
            "quote sent",
            "quotation sent",
            "negotiation",
            "waiting for approval",
            "quote approved",
        )
    ):
        state = "quote_in_progress"
    elif oem_yes or "oem quotation received" in stage_key:
        state = "quote_ready"
    elif "oem quotation" in stage_key:
        state = "oem_pending"
    elif any(
        needle in stage_key
        for needle in ("boq studied", "sow studied", "deal registration")
    ):
        state = "deal_reg"
    elif boq_yes or sow_yes or "boq received" in stage_key or "sow received" in stage_key:
        state = "boq_pending"
    else:
        # Qualification / Start / unknown → Opportunity Open (operable).
        state = "open"

    updates["blueprint_state"] = state
    # Unstuck imported rows so Transitions are usable (won/lost stay locked).
    if state not in {"won", "lost"} and getattr(record, "locked", False):
        updates["locked"] = False
    return updates
