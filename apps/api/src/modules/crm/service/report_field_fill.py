"""Fill CRM report cells from Zoho custom_fields and related records.

Zoho import stored many commercial / identity values in JSON ``custom_fields``
while native columns stayed blank or defaulted to 0. Reports must surface the
stored values instead of emitting empty / zero cells.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from types import SimpleNamespace
from typing import Any

from modules.crm.service import report_catalog

REPORT_EMPTY = "—"

_AMOUNT_KEY_RE = re.compile(
    r"(amount|revenue|price|freight|charges|budget|grand_total|mrr|arr|"
    r"unit_cost|sale_value|purchase_value|committed|forecast)",
    re.I,
)
_NON_AMOUNT_KEY_RE = re.compile(
    r"(percent|_pct$|probability|rate|qty|quantity|count|days|revision)",
    re.I,
)
_ZOHO_ID_RE = re.compile(r"^zcrm_", re.I)
_DATE_KEY_RE = re.compile(
    r"(^|_)(date|at|closure|close)(_|$)",
    re.I,
)

# Zoho CSV / custom_fields labels → report catalog keys.
_MODULE_ALIASES: dict[str, dict[str, str]] = {
    "opportunities": {
        "Email": "email",
        "Mobile": "mobile",
        "Phone": "mobile",
        "Account Name": "company_name",
        "Deal Name": "project_title",
        "Client's Project Name": "project_title",
        "Product Type": "product_type",
        "Purchase Model": "purchase_model",
        "Expected Closure Date": "expected_close_date",
        "Closing Date": "expected_close_date",
        "Expected Revenue": "expected_revenue",
        "Expected Business Amount": "expected_amount",
        "Deal Won Amount": "deal_won_amount",
        "Committed Amount": "committed_amount",
        "Requirement Type": "requirement_type",
        "Sub Product Category": "sub_product_category",
        "Sub Product Category..": "sub_product_category",
        "DR Number": "deal_reg_number",
        "New DR Number": "new_dr_number",
        "OEM Name": "oem_name",
        "OEM Contact Person": "oem_contact_person",
        "OEM Contact No.": "oem_contact_number",
        "OEM Contact Email.": "oem_contact_email",
        "Distributor Name": "distributor_name",
        "Distributor Contact Person": "distributor_contact_person",
        "End Customer": "end_customer_name",
        "Entity Email": "entity_email",
        "Entity Address": "entity_address",
        "Entity GST No.": "entity_gst",
        "Entity Contact Number": "entity_contact",
        "Entity Name": "entity_name",
        "Industry": "industry",
        "Street": "street",
        "City": "city",
        "State": "state",
        "Country": "country",
        "Zip Code": "zip",
        "Description": "notes",
        "Reason - Loss": "lost_reason",
        "Contact Name": "contact_name",
        "Pre-Sales Owner Name": "presales_owner_name",
        "Pre-Sales Owner": "presales_owner_name",
        "Lead Source": "lead_source",
    },
    "leads": {
        "Email": "email",
        "Mobile": "mobile",
        "Company": "company_name",
        "Account Name": "company_name",
        "Customer's Project Tittle": "project_title",
        "Product Type": "product_type",
        "Purchase Model": "purchase_model",
        "Expected Business Amount": "expected_amount",
        "Expected Closure Date": "expected_closure_date",
        "Requirement Type": "requirement_type",
        "Sub Product": "sub_product",
        "Sub": "sub_product_category",
        "OEM Name": "oem_name",
        "End Customer": "end_customer_name",
        "Entity Name": "entity_name",
        "Entity Email": "entity_email",
        "Entity Address": "entity_address",
        "Entity GST No.": "entity_gst",
        "Entity Contact Number": "entity_contact",
        "Zip Code": "zip",
        "Description": "notes",
        "Company Email": "email",
    },
    "quotes": {
        "Grand Total.": "grand_total",
        "Grand Total": "grand_total",
        "Sub Total": "sub_total",
        "Service Type.": "service_type",
        "Entity Name": "entity_name",
        "Entity Email": "entity_email",
        "Entity Address": "entity_address",
        "Entity GST No.": "entity_gst",
        "Entity Contact Number": "entity_contact",
        "AMC/ Warranty": "amc_warranty",
        "Total Margin Amount": "total_margin_amount",
        "Margin in Avg (%)": "avg_margin_pct",
    },
    "ovf": {
        "Customer Name": "customer_name",
        "OVF Number": "ovf_no",
        "unit_product_amount_total": "total_sale_value",
        "unit_purchase_total": "total_purchase_value",
        "Total Margin in Amount.": "total_margin_amount",
        "Total Margin In Percentage.": "total_margin_pct",
        "Approval Status": "approval_status",
    },
    "companies": {
        "Customer Email": "customer_email",
        "Account Name": "customer_name",
        "Phone": "phone",
        "Source.": "source",
        "Role": "role",
    },
    "contacts": {
        "Email": "email",
        "Mobile": "mobile",
        "Phone": "phone",
        "First Name": "first_name",
        "Last Name": "last_name",
        "Title": "title",
    },
}


def is_amount_key(key: str) -> bool:
    k = (key or "").strip()
    if not k or _NON_AMOUNT_KEY_RE.search(k):
        return False
    return bool(_AMOUNT_KEY_RE.search(k))


def is_zoho_id(value: Any) -> bool:
    return isinstance(value, str) and bool(_ZOHO_ID_RE.match(value.strip()))


def zoho_tail(value: Any) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    tail = re.sub(r"[^A-Za-z0-9]", "", text)[-12:]
    return tail or None


def is_blank(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip() in {"", "-", "—", "null", "None"}:
        return True
    return False


def parse_money(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return value
    if isinstance(value, (int, float)):
        try:
            return Decimal(str(value))
        except (InvalidOperation, ValueError):
            return None
    text = str(value).strip()
    if not text or text.lower() in {"null", "none", "-", "—"}:
        return None
    cleaned = (
        text.replace(",", "")
        .replace("₹", "")
        .replace("INR", "")
        .replace(" ", "")
    )
    if cleaned.startswith("(") and cleaned.endswith(")"):
        cleaned = f"-{cleaned[1:-1]}"
    try:
        return Decimal(cleaned)
    except (InvalidOperation, ValueError):
        return None


def parse_date_value(value: Any) -> date | datetime | str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, date):
        return value
    text = str(value).strip()
    if not text:
        return None
    try:
        if "T" in text or " " in text:
            return datetime.fromisoformat(text.replace("Z", "+00:00"))
        return date.fromisoformat(text[:10])
    except ValueError:
        return text


def first_text(*values: Any) -> str | None:
    for value in values:
        if is_blank(value) or is_zoho_id(value):
            continue
        if isinstance(value, str):
            text = value.strip()
            if text:
                return text
            continue
        text = str(value).strip()
        if text:
            return text
    return None


def first_amount(*values: Any) -> Decimal | None:
    zero: Decimal | None = None
    for value in values:
        amount = parse_money(value)
        if amount is None:
            continue
        if amount != 0:
            return amount
        if zero is None:
            zero = amount
    return zero


def first_date(*values: Any):
    for value in values:
        if is_blank(value):
            continue
        parsed = parse_date_value(value)
        if parsed is not None:
            return parsed
    return None


def split_person_name(full_name: str | None) -> tuple[str | None, str | None]:
    text = (full_name or "").strip()
    if not text or is_zoho_id(text):
        return None, None
    parts = text.split()
    if len(parts) == 1:
        return parts[0], None
    return parts[0], " ".join(parts[1:])


def custom_fields_of(row: Any) -> dict:
    raw = None
    if isinstance(row, dict):
        raw = row.get("custom_fields")
    else:
        raw = getattr(row, "custom_fields", None)
    return raw if isinstance(raw, dict) else {}


def _coerce_custom_value(key: str, value: Any) -> Any:
    if is_blank(value) or is_zoho_id(value):
        return None
    if is_amount_key(key):
        amount = parse_money(value)
        return amount
    if _DATE_KEY_RE.search(key or ""):
        return parse_date_value(value)
    if isinstance(value, str):
        return value.strip() or None
    return value


def custom_overlay_namespace(row: Any, module_key: str) -> SimpleNamespace:
    """Map Zoho custom_fields onto report column keys."""
    cf = custom_fields_of(row)
    if not cf:
        return SimpleNamespace()
    aliases = dict(_MODULE_ALIASES.get(module_key) or {})
    try:
        for col in report_catalog.list_columns(module_key):
            aliases.setdefault(col["label"], col["key"])
            aliases.setdefault(col["key"], col["key"])
    except Exception:
        pass
    mapped: dict[str, Any] = {}
    for raw_key, raw_val in cf.items():
        key = aliases.get(str(raw_key))
        if not key or key in mapped:
            continue
        coerced = _coerce_custom_value(key, raw_val)
        if coerced is None:
            continue
        mapped[key] = coerced
    # Opportunity catalog uses expected_close_date; keep lead-style alias too.
    if "expected_close_date" in mapped and "expected_closure_date" not in mapped:
        mapped["expected_closure_date"] = mapped["expected_close_date"]
    if module_key == "opportunities":
        contact_name = first_text(cf.get("Contact Name"), mapped.get("contact_name"))
        first, last = split_person_name(contact_name)
        if first and "first_name" not in mapped:
            mapped["first_name"] = first
        if last and "last_name" not in mapped:
            mapped["last_name"] = last
        if mapped.get("presales_owner_name") and "presales_owner_id" not in mapped:
            mapped["presales_owner_id"] = mapped["presales_owner_name"]
        oem_id = cf.get("OEM Name ..id") or cf.get("OEM Name..id")
        dist_id = cf.get("Distributor Name.id")
        entity_id = cf.get("Entity Name..id") or cf.get("Entity Name.id")
        if oem_id:
            mapped["_oem_zoho_id"] = str(oem_id).strip()
        if dist_id:
            mapped["_distributor_zoho_id"] = str(dist_id).strip()
        if entity_id:
            mapped["_entity_zoho_id"] = str(entity_id).strip()
    return SimpleNamespace(**mapped) if mapped else SimpleNamespace()


def lookup_name(zoho_id: str | None, by_tail: dict[str, str], by_id: dict[str, str] | None = None) -> str | None:
    if not zoho_id:
        return None
    if by_id and zoho_id in by_id:
        return by_id[zoho_id]
    tail = zoho_tail(zoho_id)
    if tail and tail in by_tail:
        return by_tail[tail]
    return None


def index_by_zoho_tail(rows: list, *, code_attr: str, name_attr: str, zoho_attr: str | None = None) -> tuple[dict[str, str], dict[str, str]]:
    by_tail: dict[str, str] = {}
    by_id: dict[str, str] = {}
    for row in rows:
        name = first_text(getattr(row, name_attr, None))
        if not name:
            continue
        code = getattr(row, code_attr, None)
        tail = zoho_tail(code)
        if tail:
            by_tail.setdefault(tail, name)
        if zoho_attr:
            zid = None
            cf = custom_fields_of(row)
            zid = first_text(cf.get("zoho_id"), cf.get("Record Id"))
            if zid:
                by_id[zid] = name
                ztail = zoho_tail(zid)
                if ztail:
                    by_tail.setdefault(ztail, name)
        cf = custom_fields_of(row)
        zid = first_text(cf.get("zoho_id"), cf.get("Record Id"))
        if zid:
            by_id.setdefault(zid, name)
            ztail = zoho_tail(zid)
            if ztail:
                by_tail.setdefault(ztail, name)
    return by_tail, by_id


def pick_account_contact(contacts: list) -> Any | None:
    if not contacts:
        return None

    def score(contact) -> tuple[int, int, int]:
        primary = 1 if getattr(contact, "is_primary", False) else 0
        email = 1 if first_text(getattr(contact, "email", None)) else 0
        phone = 1 if first_text(getattr(contact, "mobile", None), getattr(contact, "phone", None)) else 0
        return (primary, email, phone)

    return sorted(contacts, key=score, reverse=True)[0]


def display_report_value(key: str, value: Any) -> Any:
    """Never emit null / blank / zero-amount cells in report payloads."""
    if is_amount_key(key):
        amount = parse_money(value)
        if amount is None or amount == 0:
            return REPORT_EMPTY
        return value
    if value is None:
        return REPORT_EMPTY
    if isinstance(value, str) and value.strip() == "":
        return REPORT_EMPTY
    return value
