"""Server-side CRM list filters (company / lead / opportunity directories)."""

from __future__ import annotations

import json
import re
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from sqlalchemy import Boolean, Integer, Numeric, SmallInteger, String, and_, cast, func, not_, or_
from sqlalchemy.sql.elements import ColumnElement

from core.exceptions import ValidationException

ListEntity = Literal["company", "lead", "opportunity"]

FILTER_OPS = frozenset(
    {
        "eq",
        "neq",
        "contains",
        "not_contains",
        "starts_with",
        "ends_with",
        "is_empty",
        "is_not_empty",
    }
)
VALUELESS_OPS = frozenset({"is_empty", "is_not_empty"})
MAX_FILTERS = 20
MAX_VALUE_LEN = 200

_SAFE_CUSTOM_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_ .\-/'()]{0,119}$")
_NUMERIC_RE = re.compile(r"^-?\d+(?:\.\d+)?$")

COMPANY_NATIVE_FIELDS = frozenset(
    {
        "account_number",
        "customer_name",
        "account_type",
        "industry",
        "other_industries",
        "portal_id",
        "source",
        "partner_names",
        "rating",
        "first_name",
        "last_name",
        "customer_email",
        "phone",
        "website",
        "customer_id_ext",
        "role",
        "billing_street",
        "billing_city",
        "billing_state",
        "billing_code",
        "billing_country",
        "shipping_street",
        "shipping_city",
        "shipping_state",
        "shipping_code",
        "shipping_country",
        "description",
        "status",
        "locked",
        "created_at",
        "updated_at",
    }
)

LEAD_NATIVE_FIELDS = frozenset(
    {
        "lead_code",
        "document_date",
        "salutation",
        "first_name",
        "last_name",
        "designation",
        "company_name",
        "email",
        "mobile",
        "partner_names",
        "status",
        "workflow_status",
        "lost_reason",
        "notes",
        "assigned_date",
        "expected_amount",
        "committed_amount",
        "expected_closure_date",
        "product_type",
        "sub_product_category",
        "sub_product",
        "sub_product_other",
        "engagement_score",
        "portal_link",
        "project_title",
        "requirement_type",
        "purchase_model",
        "dr_number",
        "new_dr_number",
        "deal_type",
        "street",
        "city",
        "state",
        "zip",
        "country",
        "oem_name",
        "oem_contact_person",
        "oem_contact_number",
        "oem_contact_email",
        "distributor_name",
        "distributor_contact",
        "distributor_contact_person",
        "distributor_contact_email",
        "distributor_department",
        "end_customer_name",
        "end_customer_location",
        "sale_type",
        "lead_type",
        "bid_type",
        "tender_id",
        "submission_due_date",
        "emd_amount",
        "entity_name",
        "entity_email",
        "entity_address",
        "entity_gst",
        "entity_contact",
        "territory",
        "industry",
        "region",
        "budget_amount",
        "has_authority",
        "need_text",
        "timeline_text",
        "qualification_score",
        "requires_boq",
        "requires_sow",
        "boq_attached",
        "sow_attached",
        "presales_call_aligned",
        "presales_call_contact_name",
        "blueprint_state",
        "locked",
        "convert_remark",
        "created_at",
        "updated_at",
    }
)

OPPORTUNITY_NATIVE_FIELDS = frozenset(
    {
        "opportunity_code",
        "opportunity_name",
        "document_date",
        "current_stage",
        "expected_revenue",
        "probability_percent",
        "expected_close_date",
        "forecast_amount",
        "status",
        "workflow_status",
        "lost_reason",
        "notes",
        "blueprint_state",
        "locked",
        "deal_reg_number",
        "deal_won_amount",
        "project_title",
        "product_type",
        "cloud_sub_product",
        "customer_mrr",
        "customer_arr",
        "customer_discount_percent",
        "distributor_discount_percent",
        "profitability_percent",
        "assessment_type",
        "migration_credit_phase1",
        "migration_credit_phase2",
        "migration_credit_phase3",
        "onboarding_date",
        "purchase_model",
        "lease_type",
        "lease_partner",
        "lease_interest_rate_pct",
        "lease_tenure_months",
        "lease_monthly_rental",
        "service_sourcing_channel",
        "cloud_blueprint_variant",
        "po_finance_status",
        "po_terms_status",
        "boq_attached",
        "boq_approved",
        "sow_attached",
        "sow_approved",
        "sow_skipped",
        "oem_quotation_received",
        "oem_quote_attached",
        "customer_po_attached",
        "customer_po_approved",
        "has_hardware",
        "has_software",
        "has_services",
        "contract_attached",
        "onboarding_done",
        "won_at",
        "lost_at",
        "created_at",
        "updated_at",
    }
)

NATIVE_FIELDS: dict[ListEntity, frozenset[str]] = {
    "company": COMPANY_NATIVE_FIELDS,
    "lead": LEAD_NATIVE_FIELDS,
    "opportunity": OPPORTUNITY_NATIVE_FIELDS,
}


def parse_list_filters(raw: str | None, entity: ListEntity) -> list[dict[str, Any]]:
    text = (raw or "").strip()
    if not text:
        return []
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValidationException("filters must be valid JSON") from exc
    if not isinstance(payload, list):
        raise ValidationException("filters must be a JSON array")
    if len(payload) > MAX_FILTERS:
        raise ValidationException(f"At most {MAX_FILTERS} filters are allowed")

    native = NATIVE_FIELDS[entity]
    parsed: list[dict[str, Any]] = []
    for item in payload:
        if not isinstance(item, dict):
            raise ValidationException("Each filter must be an object")
        field = str(item.get("field") or "").strip()
        op = str(item.get("op") or "").strip()
        if not field:
            raise ValidationException("Each filter needs a field")
        if op not in FILTER_OPS:
            raise ValidationException(f"Unsupported filter operator: {op}")
        if field not in native and not _SAFE_CUSTOM_KEY.match(field):
            raise ValidationException(f"Unsupported filter field: {field}")
        value = item.get("value")
        if op in VALUELESS_OPS:
            parsed.append({"field": field, "op": op, "value": None, "custom": field not in native})
            continue
        if value is None:
            raise ValidationException(f"Filter value is required for '{op}'")
        value_text = str(value).strip()
        if not value_text:
            raise ValidationException(f"Filter value is required for '{op}'")
        if len(value_text) > MAX_VALUE_LEN:
            raise ValidationException("Filter value is too long")
        parsed.append({"field": field, "op": op, "value": value_text, "custom": field not in native})
    return parsed


def _escape_like(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _column_expr(model: Any, spec: dict[str, Any]) -> ColumnElement[Any]:
    field = spec["field"]
    if spec.get("custom"):
        return model.custom_fields.op("->>")(field)
    return getattr(model, field)


def _as_text(expr: ColumnElement[Any]) -> ColumnElement[Any]:
    return func.lower(func.trim(cast(expr, String)))


def _empty_clause(expr: ColumnElement[Any], *, boolean: bool) -> ColumnElement[Any]:
    if boolean:
        return expr.is_(None)
    text = func.trim(cast(expr, String))
    return or_(expr.is_(None), text == "", text.is_(None))


def _bool_value(raw: str) -> bool | None:
    text = raw.strip().lower()
    if text in {"1", "true", "yes", "y"}:
        return True
    if text in {"0", "false", "no", "n"}:
        return False
    return None


def _is_boolean_column(model: Any, spec: dict[str, Any]) -> bool:
    if spec.get("custom"):
        return False
    column = model.__table__.columns.get(spec["field"])
    return column is not None and isinstance(column.type, Boolean)


def _is_numeric_column(model: Any, spec: dict[str, Any]) -> bool:
    if spec.get("custom"):
        return False
    column = model.__table__.columns.get(spec["field"])
    return column is not None and isinstance(column.type, (Numeric, Integer, SmallInteger))


def _clause_for(model: Any, spec: dict[str, Any]) -> ColumnElement[Any]:
    expr = _column_expr(model, spec)
    op = spec["op"]
    boolean = _is_boolean_column(model, spec)
    empty = _empty_clause(expr, boolean=boolean)

    if op == "is_empty":
        return empty
    if op == "is_not_empty":
        return not_(empty)

    value = str(spec["value"])
    text_expr = _as_text(expr)
    needle = value.lower()

    if boolean:
        flag = _bool_value(value)
        if flag is None:
            return text_expr == needle if op == "eq" else text_expr != needle
        if op == "eq":
            return expr.is_(flag)
        if op == "neq":
            return or_(expr.is_(None), expr.is_(not flag))

    if _is_numeric_column(model, spec) and _NUMERIC_RE.match(value) and op in {"eq", "neq"}:
        try:
            number = Decimal(value)
        except InvalidOperation:
            number = None
        if number is not None:
            return expr == number if op == "eq" else or_(expr.is_(None), expr != number)

    if op == "eq":
        return text_expr == needle
    if op == "neq":
        return or_(empty, text_expr != needle)
    if op == "contains":
        return cast(expr, String).ilike(f"%{_escape_like(value)}%", escape="\\")
    if op == "not_contains":
        return or_(empty, ~cast(expr, String).ilike(f"%{_escape_like(value)}%", escape="\\"))
    if op == "starts_with":
        return cast(expr, String).ilike(f"{_escape_like(value)}%", escape="\\")
    if op == "ends_with":
        return cast(expr, String).ilike(f"%{_escape_like(value)}", escape="\\")
    raise ValidationException(f"Unsupported filter operator: {op}")


def apply_list_filters(stmt, model: Any, filters: list[dict[str, Any]] | None):
    if not filters:
        return stmt
    clauses = [_clause_for(model, spec) for spec in filters]
    return stmt.where(and_(*clauses))
