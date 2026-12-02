"""Integration API catalog must expose geofence so geolocation can be
selected for (and delivered through) integration API keys."""

from modules.hr.integration_catalog import (
    FIELD_IDS,
    INTEGRATION_EMPLOYEE_FIELDS,
    normalize_fields,
)


def test_geofence_field_in_catalog():
    assert "geofence" in FIELD_IDS
    row = next(f for f in INTEGRATION_EMPLOYEE_FIELDS if f["id"] == "geofence")
    assert "GPS" in row["label"]


def test_normalize_fields_keeps_geofence():
    assert normalize_fields(["employee_code", "geofence", "bogus"]) == [
        "employee_code",
        "geofence",
    ]


def test_existing_ess_app_field_set_still_valid():
    # The live ess_app key selects branch — geofence rides along with it.
    fields = ["employee_code", "name", "branch", "company", "work_location", "shift"]
    assert normalize_fields(fields) == fields
