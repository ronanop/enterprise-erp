"""Unit tests for CRM directory list filters."""

import pytest
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from core.exceptions import ValidationException
from modules.crm.models import CrmCompany
from modules.crm.service.list_filters import apply_list_filters, parse_list_filters


def test_parse_empty_filters():
    assert parse_list_filters(None, "company") == []
    assert parse_list_filters("  ", "lead") == []


def test_parse_rejects_bad_json_and_ops():
    with pytest.raises(ValidationException, match="valid JSON"):
        parse_list_filters("{", "company")
    with pytest.raises(ValidationException, match="Unsupported filter operator"):
        parse_list_filters('[{"field":"billing_state","op":"like","value":"HR"}]', "company")
    with pytest.raises(ValidationException, match="Filter value is required"):
        parse_list_filters('[{"field":"billing_state","op":"eq"}]', "company")


def test_parse_allows_native_and_custom_fields():
    rows = parse_list_filters(
        '[{"field":"billing_state","op":"eq","value":"HR"},{"field":"AMC Support","op":"is_not_empty"}]',
        "company",
    )
    assert rows[0]["field"] == "billing_state"
    assert rows[0]["custom"] is False
    assert rows[1]["field"] == "AMC Support"
    assert rows[1]["custom"] is True


def test_apply_billing_state_contains_compiles():
    filters = parse_list_filters(
        '[{"field":"billing_state","op":"contains","value":"Har"}]',
        "company",
    )
    stmt = apply_list_filters(select(CrmCompany), CrmCompany, filters)
    sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "billing_state" in sql.lower()
    assert "har" in sql.lower()


def test_apply_custom_field_eq_compiles():
    filters = parse_list_filters(
        '[{"field":"AMC Support","op":"eq","value":"Yes"}]',
        "company",
    )
    stmt = apply_list_filters(select(CrmCompany), CrmCompany, filters)
    sql = str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "AMC Support" in sql
