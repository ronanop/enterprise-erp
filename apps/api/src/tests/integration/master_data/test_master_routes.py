"""Integration tests for master data routing (standalone HRMS)."""

from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_master_data_routes_registered() -> None:
    paths = app.openapi().get("paths", {})
    assert "/api/v1/employees" in paths


def test_party_registration_routes_registered() -> None:
    """Party registration is ERP-only; not mounted on standalone HRMS."""
    paths = app.openapi().get("paths", {})
    assert "/api/v1/party-registrations" not in paths
