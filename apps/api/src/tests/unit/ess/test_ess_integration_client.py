"""Unit tests for ESS integration client parsing + attendance/leave mappers."""

from datetime import date
from decimal import Decimal
from unittest.mock import patch

import httpx

from modules.ess.integration.client import (
    EssIntegrationClient,
    extract_rows,
    extract_total,
)
from modules.ess.integration.upsert_attendance import (
    is_ess_app_or_wfh_row,
    map_attendance_row,
    pick_canonical_attendance,
)
from types import SimpleNamespace
from uuid import uuid4
from modules.ess.integration.upsert_leave import map_leave_row


def test_extract_rows_from_api_response_list() -> None:
    payload = {
        "success": True,
        "message": "OK",
        "data": [
            {"employee_code": "CT1", "attendance_date": "2026-11-30"},
            {"employee_code": "CT2", "attendance_date": "2026-11-30"},
        ],
    }
    rows = extract_rows(payload)
    assert len(rows) == 2
    assert rows[0]["employee_code"] == "CT1"


def test_extract_rows_from_paginated_rows() -> None:
    payload = {
        "data": {
            "rows": [{"id": "a"}],
            "total": 1,
            "page": 1,
            "page_size": 200,
        }
    }
    assert extract_rows(payload) == [{"id": "a"}]
    assert extract_total(payload, fallback_len=0) == 1


def test_extract_rows_bare_list() -> None:
    assert extract_rows([{"x": 1}]) == [{"x": 1}]


def test_map_attendance_row() -> None:
    mapped = map_attendance_row(
        {
            "id": "11111111-1111-1111-1111-111111111111",
            "employee_code": "VPL5354",
            "attendance_date": "2026-11-30",
            "check_in_at": "2026-11-30T04:30:00+00:00",
            "check_out_at": None,
            "attendance_status": "full_day",
            "source": "mobile",
            "total_hours": "1.5",
            "updated_at": "2026-11-30T10:00:00Z",
        }
    )
    assert mapped is not None
    assert mapped["employee_code"] == "VPL5354"
    assert mapped["attendance_date"] == date(2026, 11, 30)
    assert mapped["attendance_status"] == "present"
    assert mapped["source"] == "mobile"
    assert mapped["total_hours"] == Decimal("1.5")
    assert mapped["check_in_at"] is not None


def test_map_attendance_row_skips_biometric() -> None:
    assert (
        map_attendance_row(
            {
                "employee_code": "VPL5354",
                "attendance_date": "2026-11-30",
                "source": "biometric",
                "attendance_status": "present",
            }
        )
        is None
    )
    assert not is_ess_app_or_wfh_row({"source": "biometric"})
    assert is_ess_app_or_wfh_row({"source": "web"})
    assert is_ess_app_or_wfh_row({"source": "manual"})
    assert is_ess_app_or_wfh_row({"source": "manual", "attendance_status": "work_from_home"})


def test_map_attendance_row_imports_manual() -> None:
    mapped = map_attendance_row(
        {
            "employee_code": "CT2600",
            "attendance_date": "2026-12-04",
            "source": "manual",
            "attendance_status": "absent",
        }
    )
    assert mapped is not None
    assert mapped["source"] == "manual"
    assert mapped["attendance_status"] == "absent"
    assert mapped["employee_code"] == "CT2600"


def test_map_attendance_row_requires_code_and_date() -> None:
    assert map_attendance_row({"employee_code": "X", "source": "mobile"}) is None
    assert map_attendance_row({"attendance_date": "2026-11-30", "source": "mobile"}) is None


def test_pick_canonical_attendance_prefers_biometric_over_ess_absent() -> None:
    emp_co = uuid4()
    other_co = uuid4()
    bio = SimpleNamespace(
        source="biometric",
        attendance_status="present",
        check_in_at="in",
        check_out_at="out",
        company_id=other_co,
        updated_at=None,
    )
    ess = SimpleNamespace(
        source="manual",
        attendance_status="absent",
        check_in_at=None,
        check_out_at=None,
        company_id=emp_co,
        updated_at=None,
    )
    picked = pick_canonical_attendance([ess, bio], preferred_company_id=emp_co)
    assert picked is bio


def test_map_leave_row() -> None:
    mapped = map_leave_row(
        {
            "id": "22222222-2222-2222-2222-222222222222",
            "employee_code": "CT2600",
            "document_number": "LR-001",
            "start_date": "2026-12-01",
            "end_date": "2026-12-02",
            "days_count": "2",
            "status": "pending",
            "reason": "Family",
        }
    )
    assert mapped is not None
    assert mapped["employee_code"] == "CT2600"
    assert mapped["start_date"] == date(2026, 12, 1)
    assert mapped["end_date"] == date(2026, 12, 2)
    assert mapped["days_count"] == Decimal("2")
    assert mapped["status"] == "submitted"
    assert mapped["document_number"] == "LR-001"


def test_client_health_and_fetch_all() -> None:
    health_body = {"success": True, "message": "OK", "data": {"ok": True, "service": "ess"}}
    page1 = {
        "success": True,
        "message": "OK",
        "data": {
            "rows": [{"employee_code": f"E{i}", "attendance_date": "2026-11-30"} for i in range(2)],
            "total": 2,
        },
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).rstrip("/").endswith("/health"):
            return httpx.Response(200, json=health_body)
        return httpx.Response(200, json=page1)

    transport = httpx.MockTransport(handler)
    real = httpx.Client(transport=transport, timeout=httpx.Timeout(5.0))

    class _Ctx:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return real

        def __exit__(self, *args):
            return False

    client = EssIntegrationClient(
        base_url="https://example.test/api/v1/ess/integration",
        api_key="test-key",
        tenant_id="2afc4fac-45db-434f-a49a-2cc9eebd2387",
        page_size=200,
        timeout=httpx.Timeout(5.0),
    )
    with patch("modules.ess.integration.client.httpx.Client", _Ctx):
        h = client.health()
        assert h.get("ok") is True
        rows = client.fetch_all("attendance")
        assert len(rows) == 2
    real.close()
