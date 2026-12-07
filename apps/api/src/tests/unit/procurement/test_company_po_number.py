"""Unit tests for entity-based company PO numbering (pure helpers, no DB)."""

from datetime import date

import pytest

from modules.procurement.service.company_po_number_service import (
    counter_from_company_po_number,
    financial_year_label,
    format_company_po_number,
)


@pytest.mark.parametrize(
    ("on", "expected"),
    [
        (date(2026, 12, 4), "26-27"),
        (date(2026, 4, 1), "26-27"),
        (date(2026, 3, 31), "25-26"),
        (date(2027, 1, 15), "26-27"),
    ],
)
def test_financial_year_runs_april_to_march(on: date, expected: str) -> None:
    assert financial_year_label(on) == expected


def test_format_cdt_and_ct_have_no_suffix() -> None:
    assert format_company_po_number("CDT", "26-27", 1) == "CDT PO/26-27/001"
    assert format_company_po_number("CT", "26-27", 2) == "CT PO/26-27/002"


def test_format_mumbai_uses_cdt_prefix_and_m_suffix() -> None:
    assert format_company_po_number("CMT", "26-27", 1) == "CDT PO/26-27/001M"


def test_counter_parsed_per_series() -> None:
    assert counter_from_company_po_number("CDT PO/26-27/007", "CDT", "26-27") == 7
    # Mumbai numbers are not part of the CDT series, and vice versa.
    assert counter_from_company_po_number("CDT PO/26-27/007M", "CDT", "26-27") is None
    assert counter_from_company_po_number("CDT PO/26-27/007", "CMT", "26-27") is None
    assert counter_from_company_po_number("CDT PO/26-27/003M", "CMT", "26-27") == 3


def test_counter_ignores_other_financial_years_and_legacy_numbers() -> None:
    assert counter_from_company_po_number("CDT PO/25-26/009", "CDT", "26-27") is None
    assert counter_from_company_po_number("PO/CDT/012", "CDT", "26-27") is None
    assert counter_from_company_po_number("PO/CMT/004", "CMT", "26-27") is None


def test_ct_series_is_separate_from_cdt() -> None:
    assert counter_from_company_po_number("CT PO/26-27/005", "CT", "26-27") == 5
    assert counter_from_company_po_number("CT PO/26-27/005", "CDT", "26-27") is None
