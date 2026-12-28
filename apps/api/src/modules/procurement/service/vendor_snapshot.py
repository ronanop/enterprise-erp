"""Vendor name / GST / address for PO print without master-data list APIs."""

from __future__ import annotations

from typing import Any


def _clean(value: object) -> str | None:
    text = str(value or "").strip()
    return text or None


def _gst_from_mapping(data: dict[str, Any] | None) -> str | None:
    if not isinstance(data, dict):
        return None
    for key in ("gst_number", "gstNumber", "tax_number", "taxNumber", "gstin"):
        found = _clean(data.get(key))
        if found:
            return found
    return None


def vendor_gstin_from_entity(vendor: object) -> str | None:
    tax = _clean(getattr(vendor, "tax_number", None))
    if tax:
        return tax
    data = getattr(vendor, "address_json", None)
    if not isinstance(data, dict):
        return None
    found = _gst_from_mapping(data)
    if found:
        return found
    addresses = data.get("addresses")
    if isinstance(addresses, list):
        for entry in addresses:
            if isinstance(entry, dict):
                found = _gst_from_mapping(entry)
                if found:
                    return found
    return None


def vendor_address_from_entity(vendor: object) -> str | None:
    data = getattr(vendor, "address_json", None)
    if not isinstance(data, dict):
        return None
    line1 = _clean(data.get("line1"))
    if line1:
        city = _clean(data.get("city"))
        state = _clean(data.get("state"))
        postal = _clean(data.get("postal_code"))
        parts = [line1]
        locality = ", ".join(p for p in (city, state, postal) if p)
        if locality:
            parts.append(locality)
        return "\n".join(parts)
    addresses = data.get("addresses")
    if isinstance(addresses, list) and addresses:
        first = addresses[0]
        if isinstance(first, str):
            return _clean(first)
        if isinstance(first, dict):
            return _clean(first.get("address"))
    return None


def vendor_print_fields(vendor: object | None) -> dict[str, str | None]:
    if vendor is None:
        return {"vendor_name": None, "vendor_gstin": None, "vendor_address": None}
    return {
        "vendor_name": _clean(getattr(vendor, "vendor_name", None)),
        "vendor_gstin": vendor_gstin_from_entity(vendor),
        "vendor_address": vendor_address_from_entity(vendor),
    }
