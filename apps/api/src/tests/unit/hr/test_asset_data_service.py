"""External Asset API payload parsing/normalization (pure helpers)."""

import pytest

from modules.hr.service.asset_data_service import (
    AssetApiError,
    normalize_asset_row,
    parse_asset_page,
)

SAMPLE = {
    "success": True,
    "message": "OK",
    "data": {
        "items": [
            {
                "asset_name": "Laptop",
                "serial_number": "SN-101111",
                "employee_code": "CDPL2014",
                "configuration": "i5 10th gen / 16 GB / 512 GB",
            },
            {
                "asset_name": "Dell MS116",
                "serial_number": "DEL-G3GN-3SKPQ",
                "employee_code": "CDPL2014",
                "configuration": "USB optical mouse",
            },
        ],
        "total": 6,
        "page": 1,
        "page_size": 100,
    },
}


def test_parse_sample_envelope():
    items, total = parse_asset_page(SAMPLE)
    assert total == 6
    assert len(items) == 2
    assert items[0]["employee_code"] == "CDPL2014"


def test_parse_bare_list_and_data_list():
    items, total = parse_asset_page([{"a": 1}])
    assert items == [{"a": 1}] and total is None
    items, _ = parse_asset_page({"data": [{"b": 2}]})
    assert items == [{"b": 2}]


def test_parse_success_false_raises():
    with pytest.raises(AssetApiError):
        parse_asset_page({"success": False, "message": "bad key"})


def test_normalize_prefers_serial_as_key():
    row = normalize_asset_row(SAMPLE["data"]["items"][0])
    assert row == {
        "external_key": "SN-101111",
        "employee_code": "CDPL2014",
        "asset_name": "Laptop",
        "serial_number": "SN-101111",
        "configuration": "i5 10th gen / 16 GB / 512 GB",
    }


def test_normalize_without_serial_uses_composite_key():
    row = normalize_asset_row({"employee_code": "CT1", "asset_name": "Mouse"})
    assert row is not None
    assert row["external_key"] == "CT1|Mouse|"
    assert row["serial_number"] is None


def test_normalize_skips_rows_without_code_or_name():
    assert normalize_asset_row({"asset_name": "Laptop"}) is None
    assert normalize_asset_row({"employee_code": "CDPL1"}) is None
