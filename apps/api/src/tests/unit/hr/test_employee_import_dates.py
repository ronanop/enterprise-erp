"""Employee import DOJ/DOB parsing — all sheet formats land as ISO dates."""

from datetime import date

import pytest

from modules.hr.service.employee_import_service import _parse_import_date


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("1998-07-15", date(1998, 7, 15)),
        ("1998/07/15", date(1998, 7, 15)),
        ("15/07/1998", date(1998, 7, 15)),
        ("15-07-1998", date(1998, 7, 15)),
        # Sheet DOJ style: 9-Oct-09
        ("9-Oct-09", date(2009, 10, 9)),
        ("10-Oct-94", date(1994, 10, 10)),
        ("12-May-08", date(2008, 5, 12)),
        ("27-Jan-79", date(1979, 1, 27)),
        ("09-Oct-2009", date(2009, 10, 9)),
        # Sheet DOB style: Thursday, February 22, 1990
        ("Thursday, February 22, 1990", date(1990, 2, 22)),
        ("Wednesday, June 30, 1976", date(1976, 6, 30)),
        ("February 22, 1990", date(1990, 2, 22)),
        ("22 February 1990", date(1990, 2, 22)),
        # Excel serial for 1998-07-15
        ("35991", date(1998, 7, 15)),
        (date(1998, 7, 15), date(1998, 7, 15)),
    ],
)
def test_parse_import_date_formats(raw, expected) -> None:
    parsed = _parse_import_date(raw)
    assert parsed == expected
    # Stored/shown format is ISO YYYY-MM-DD.
    assert parsed.isoformat() == expected.isoformat()


@pytest.mark.parametrize("raw", ["", "NA", "N/A", "-", "not-a-date", None])
def test_parse_import_date_unrecognised_is_none_not_today(raw) -> None:
    assert _parse_import_date(raw) is None
