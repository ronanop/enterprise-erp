"""Unit tests - AssetExcelImportEngine (CR-004 Phase 8B)."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from modules.asset.domain.enums import AssetAssignmentStatus, AssetOperationalStatus
from modules.asset.domain.excel_import import (
    ExcelImportDefaults,
    ExcelImportRowInput,
    ExcelImportRowOutcome,
    ExcelImportSkipReason,
)
from modules.asset.domain.exceptions import DuplicateAssetRegistrationError
from modules.asset.service.excel_import_engine import AssetExcelImportEngine
from modules.foundation.domain.value_objects import TenantContext

Ready = AssetOperationalStatus.READY_TO_MOVE.value
Assigned = AssetOperationalStatus.ASSIGNED.value
InMaintenance = AssetOperationalStatus.IN_MAINTENANCE.value
Disposed = AssetOperationalStatus.DISPOSED.value
Retired = AssetOperationalStatus.RETIRED.value
Pending = AssetOperationalStatus.PENDING_DISPOSAL.value


def _ctx() -> TenantContext:
    return TenantContext(
        tenant_id=uuid4(),
        user_id=uuid4(),
        user_type="employee",
        company_id=uuid4(),
        branch_id=uuid4(),
    )


def _defaults() -> ExcelImportDefaults:
    return ExcelImportDefaults(
        asset_category_id=uuid4(),
        asset_type="fixed",
        purchase_cost=Decimal("0"),
        currency_code="USD",
    )


def _row(**overrides) -> ExcelImportRowInput:
    base = dict(
        row_number=2,
        preview_status="valid",
        asset_tag="AST-100",
        asset_name="Dell Laptop",
        branch_id=uuid4(),
        operational_status=Ready,
        employee_id=None,
        department_id=None,
        asset_category_id=None,
        asset_type_id=uuid4(),
        serial_number=None,
    )
    base.update(overrides)
    return ExcelImportRowInput(**base)


def _engine():
    assets = MagicMock()
    assignments = MagicMock()
    operational = MagicMock()
    components = MagicMock()
    maintenances = MagicMock()
    engine = AssetExcelImportEngine(
        MagicMock(),
        assets=assets,
        assignments=assignments,
        operational=operational,
        components=components,
        maintenances=maintenances,
    )
    return engine, assets, assignments, operational


def test_skips_invalid_preview_rows() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(preview_status="invalid"),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.SKIPPED.value
    assert result.reason == ExcelImportSkipReason.INVALID_PREVIEW.value
    assets.create_for_import.assert_not_called()


def test_skips_error_preview_alias() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(), _row(preview_status="error"), defaults=_defaults(), confirm_warnings=True
    )
    assert result.outcome == ExcelImportRowOutcome.SKIPPED.value
    assets.create_for_import.assert_not_called()


def test_skips_warning_without_confirmation() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(preview_status="warning"),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.SKIPPED.value
    assert result.reason == ExcelImportSkipReason.WARNING_NOT_CONFIRMED.value
    assert result.warning is True
    assets.create_for_import.assert_not_called()


def test_imports_warning_when_confirmed() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    result = engine.import_row(
        _ctx(),
        _row(preview_status="warning", operational_status=Ready),
        defaults=_defaults(),
        confirm_warnings=True,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.warning is True
    assert result.operational_status == Ready


def test_existing_asset_tag_reuses_and_imports() -> None:
    engine, assets, _, _ = _engine()
    existing_id = uuid4()
    assets.find_by_asset_code.return_value = SimpleNamespace(
        id=existing_id, operational_status=Ready
    )
    result = engine.import_row(_ctx(), _row(), defaults=_defaults(), confirm_warnings=False)
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.asset_id == existing_id
    assert result.reason == "existing_asset"
    assets.create_for_import.assert_not_called()


def test_existing_serial_assigns_when_requested() -> None:
    engine, assets, assignments, _ = _engine()
    existing_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = SimpleNamespace(
        id=existing_id, operational_status=Ready
    )
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(
        id=assignment_id, status=AssetAssignmentStatus.ACTIVE.value
    )
    result = engine.import_row(
        _ctx(),
        _row(
            serial_number="SN-9",
            operational_status=Assigned,
            employee_id=employee_id,
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.asset_id == existing_id
    assert result.assignment_id == assignment_id
    assert result.operational_status == Assigned
    assets.create_for_import.assert_not_called()
    assignments.create.assert_called_once()


def test_assigned_applies_excel_issue_date_to_allocated_at() -> None:
    from datetime import date

    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(
        id=assignment_id, status=AssetAssignmentStatus.ACTIVE.value
    )
    result = engine.import_row(
        _ctx(),
        _row(
            operational_status=Assigned,
            employee_id=employee_id,
            issue_date=date(2025, 1, 15),
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assignments.apply_allocated_at_from_issue_date.assert_called_once()
    call_args = assignments.apply_allocated_at_from_issue_date.call_args
    assert call_args.args[1] == assignment_id
    assert call_args.args[2] == date(2025, 1, 15)


def test_empty_asset_tag_imports_with_auto_code() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=2)
    result = engine.import_row(
        _ctx(), _row(asset_tag="  "), defaults=_defaults(), confirm_warnings=False
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assets.create_for_import.assert_called_once()
    assert assets.create_for_import.call_args.kwargs["asset_code"] is None


def test_invalid_operational_status_fails() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(operational_status="UNKNOWN"),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "invalid_operational_status" in (result.reason or "")
    assets.create_for_import.assert_not_called()


def test_ready_to_move_create_submit_approve() -> None:
    engine, assets, assignments, operational = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=2)
    result = engine.import_row(_ctx(), _row(), defaults=_defaults(), confirm_warnings=False)
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.asset_id == asset_id
    assert result.operational_status == Ready
    assets.create_for_import.assert_called_once()
    assets.submit.assert_called_once()
    assets.approve.assert_called_once()
    assignments.create.assert_not_called()
    operational.apply_action.assert_not_called()


def test_assigned_creates_employee_assignment_workflow() -> None:
    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(
        id=assignment_id, status=AssetAssignmentStatus.SUBMITTED.value
    )
    assignments.approve.return_value = SimpleNamespace(id=assignment_id)
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Assigned, employee_id=employee_id),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.assignment_id == assignment_id
    assert result.operational_status == Assigned
    assignments.create.assert_called_once()
    assert assignments.create.call_args.kwargs["allocation_type"] == "employee"
    assert assignments.create.call_args.kwargs["employee_id"] == employee_id
    assignments.submit.assert_called_once()
    assignments.approve.assert_called_once()


def test_assigned_skips_approve_when_submit_already_activated() -> None:
    """Local/dev: submit() activates immediately when workflow governance is off."""
    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(
        id=assignment_id, status=AssetAssignmentStatus.ACTIVE.value
    )
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Assigned, employee_id=employee_id),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.assignment_id == assignment_id
    assignments.submit.assert_called_once()
    assignments.approve.assert_not_called()


def test_assigned_without_employee_fails() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Assigned, employee_id=None),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "employee_id" in (result.reason or "")


def test_legacy_retired_status_rejected() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Retired),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "invalid_operational_status" in (result.reason or "")
    assets.create_for_import.assert_not_called()


def test_legacy_pending_disposal_status_rejected() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Pending),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "invalid_operational_status" in (result.reason or "")
    assets.create_for_import.assert_not_called()


def test_in_maintenance_starts_via_maintenance_service() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine._maintenances.start_from_asset.return_value = (
        SimpleNamespace(id=uuid4()),
        "started",
        None,
    )
    result = engine.import_row(
        _ctx(),
        _row(
            operational_status=InMaintenance,
            maintenance_reason="Screen flicker",
            expected_duration_days=7,
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.operational_status == InMaintenance
    engine._maintenances.start_from_asset.assert_called_once()
    kwargs = engine._maintenances.start_from_asset.call_args.kwargs
    assert kwargs["asset_id"] == asset_id
    assert kwargs["reason"] == "Screen flicker"
    assert kwargs["expected_duration_days"] == 7


def test_in_maintenance_defaults_reason_when_missing() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine._maintenances.start_from_asset.return_value = (
        SimpleNamespace(id=uuid4()),
        "started",
        None,
    )
    result = engine.import_row(
        _ctx(),
        _row(operational_status=InMaintenance, maintenance_reason=None),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome != ExcelImportRowOutcome.FAILED.value
    engine._maintenances.start_from_asset.assert_called_once()
    assert engine._maintenances.start_from_asset.call_args.kwargs["reason"] == "excel_import"


def test_disposed_rejected_without_complete_disposal() -> None:
    engine, assets, assignments, operational = _engine()
    result = engine.import_row(
        _ctx(),
        _row(operational_status=Disposed),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "DISPOSED cannot be assigned directly" in (result.reason or "")
    assets.create_for_import.assert_not_called()
    operational.apply_action.assert_not_called()
    assignments.return_assignment.assert_not_called()


def test_duplicate_registration_error_maps_to_duplicate() -> None:
    engine, assets, _, _ = _engine()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.side_effect = DuplicateAssetRegistrationError("dup")
    result = engine.import_row(_ctx(), _row(), defaults=_defaults(), confirm_warnings=False)
    assert result.outcome == ExcelImportRowOutcome.DUPLICATE.value


def test_unexpected_exception_maps_to_failed() -> None:
    engine, assets, _, _ = _engine()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.side_effect = RuntimeError("boom")
    result = engine.import_row(_ctx(), _row(), defaults=_defaults(), confirm_warnings=False)
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "boom" in (result.reason or "")


def test_uses_row_category_over_defaults() -> None:
    engine, assets, _, _ = _engine()
    cat = uuid4()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine.import_row(
        _ctx(),
        _row(asset_category_id=cat),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert assets.create_for_import.call_args.kwargs["asset_category_id"] == cat


def test_passes_serial_and_department() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    dept = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine.import_row(
        _ctx(),
        _row(serial_number=" SN-1 ", department_id=dept),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    kwargs = assets.create_for_import.call_args.kwargs
    assert kwargs["serial_number"] == "SN-1"
    assert kwargs["department_id"] == dept


def test_delivery_fields_on_assignment() -> None:
    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(id=assignment_id)
    assignments.approve.return_value = SimpleNamespace(id=assignment_id)
    engine.import_row(
        _ctx(),
        _row(
            operational_status=Assigned,
            employee_id=employee_id,
            delivery_reference_number="DC-1",
            delivery_reference_status="issued",
            assignment_remarks="note",
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    kwargs = assignments.create.call_args.kwargs
    assert kwargs["delivery_reference_number"] == "DC-1"
    assert kwargs["delivery_reference_status"] == "issued"
    assert kwargs["assignment_remarks"] == "note"


def test_assigned_defaults_delivery_status_to_pending_when_blank() -> None:
    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(id=assignment_id)
    assignments.approve.return_value = SimpleNamespace(id=assignment_id)
    result = engine.import_row(
        _ctx(),
        _row(
            operational_status=Assigned,
            employee_id=employee_id,
            delivery_reference_status=None,
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    kwargs = assignments.create.call_args.kwargs
    assert kwargs["delivery_reference_status"] == "pending"


def test_assigned_defaults_not_applicable_delivery_status_to_pending() -> None:
    engine, assets, assignments, _ = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    employee_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(id=assignment_id)
    assignments.approve.return_value = SimpleNamespace(id=assignment_id)
    engine.import_row(
        _ctx(),
        _row(
            operational_status=Assigned,
            employee_id=employee_id,
            delivery_reference_status="not_applicable",
        ),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert assignments.create.call_args.kwargs["delivery_reference_status"] == "pending"


@pytest.mark.parametrize(
    "status",
    [Ready, Assigned, InMaintenance],
)
def test_all_ops_statuses_accepted_as_targets(status: str) -> None:
    engine, assets, assignments, operational = _engine()
    asset_id = uuid4()
    assignment_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    assets.get.return_value = SimpleNamespace(id=asset_id, version=2)
    assignments.create.return_value = SimpleNamespace(id=assignment_id)
    assignments.submit.return_value = SimpleNamespace(id=assignment_id)
    assignments.approve.return_value = SimpleNamespace(id=assignment_id)
    engine._maintenances.start_from_asset.return_value = (
        SimpleNamespace(id=uuid4()),
        "started",
        None,
    )
    row = _row(
        operational_status=status,
        employee_id=uuid4() if status == Assigned else None,
        maintenance_reason="Import maintenance" if status == InMaintenance else None,
    )
    result = engine.import_row(_ctx(), row, defaults=_defaults(), confirm_warnings=False)
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    assert result.operational_status == status
    operational.apply_action.assert_not_called()


def test_never_calls_repo_directly() -> None:
    """Engine only talks to injected services (architecture guard)."""
    engine, assets, assignments, operational = _engine()
    assert not hasattr(engine, "_repo")
    assert engine._assets is assets
    assert engine._assignments is assignments
    assert engine._operational is operational


def test_create_for_import_receives_external_asset_code() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine.import_row(
        _ctx(),
        _row(asset_tag=" TAG-9 "),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert assets.create_for_import.call_args.kwargs["asset_code"] == "TAG-9"


def test_location_label_resolves_using_session_company_id() -> None:
    """No body company_id: session ctx.company_id must resolve Asset Locations by name."""
    from unittest.mock import patch

    engine, assets, _, _ = _engine()
    ctx = _ctx()
    loc_id = uuid4()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)

    with patch("modules.asset.service.excel_import_engine.SiteLocationRepository") as repo_cls:
        repo_cls.return_value.get_by_name.return_value = SimpleNamespace(id=loc_id, name="Mumbai")
        result = engine.import_row(
            ctx,
            _row(location_label="Mumbai", company_id=None),
            defaults=_defaults(),
            confirm_warnings=False,
            company_id=None,
        )

    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    repo_cls.return_value.get_by_name.assert_called_once()
    call_args = repo_cls.return_value.get_by_name.call_args
    assert call_args.args[1] == ctx.company_id
    assert call_args.args[2] == "Mumbai"
    assert assets.create_for_import.call_args.kwargs["location_id"] == loc_id
    assert assets.create_for_import.call_args.kwargs["company_id"] == ctx.company_id


def test_location_label_unknown_fails_clearly() -> None:
    from unittest.mock import patch

    engine, assets, _, _ = _engine()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None

    with patch("modules.asset.service.excel_import_engine.SiteLocationRepository") as repo_cls:
        repo_cls.return_value.get_by_name.return_value = None
        result = engine.import_row(
            _ctx(),
            _row(location_label="Atlantis"),
            defaults=_defaults(),
            confirm_warnings=False,
        )

    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "Atlantis" in (result.reason or "")
    assert "not found" in (result.reason or "").lower()
    assert "Assets → Locations" in (result.reason or "")
    assets.create_for_import.assert_not_called()


def test_case_insensitive_preview_status() -> None:
    engine, assets, _, _ = _engine()
    result = engine.import_row(
        _ctx(),
        _row(preview_status="INVALID"),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.SKIPPED.value
    assets.create_for_import.assert_not_called()


def test_passes_configuration_to_create_for_import() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine.import_row(
        _ctx(),
        _row(configuration="  Intel Core i5 / Gen 11 / 512 GB  "),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert (
        assets.create_for_import.call_args.kwargs["configuration"]
        == "Intel Core i5 / Gen 11 / 512 GB"
    )
    engine._components.install.assert_not_called()


def test_installs_charger_component_when_serial_present() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    branch_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    result = engine.import_row(
        _ctx(),
        _row(branch_id=branch_id, charger_serial="  CHG-1001  "),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    engine._components.install.assert_called_once()
    kwargs = engine._components.install.call_args.kwargs
    assert kwargs["asset_id"] == asset_id
    assert kwargs["branch_id"] == branch_id
    assert kwargs["component_type"] == "CHARGER"
    assert kwargs["component_code"] == "CHG-1001"
    assert kwargs["serial_number"] == "CHG-1001"
    assert kwargs["component_name"] == "Charger"


def test_skips_charger_install_when_serial_blank() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    result = engine.import_row(
        _ctx(),
        _row(charger_serial="   "),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.IMPORTED.value
    engine._components.install.assert_not_called()


def test_charger_install_failure_fails_row() -> None:
    engine, assets, _, _ = _engine()
    asset_id = uuid4()
    assets.find_by_asset_code.return_value = None
    assets.find_by_serial_number.return_value = None
    assets.create_for_import.return_value = SimpleNamespace(id=asset_id)
    assets.submit.return_value = SimpleNamespace(id=asset_id)
    assets.approve.return_value = SimpleNamespace(id=asset_id, version=1)
    engine._components.install.side_effect = ValueError("charger serial required")
    result = engine.import_row(
        _ctx(),
        _row(charger_serial="CHG-X"),
        defaults=_defaults(),
        confirm_warnings=False,
    )
    assert result.outcome == ExcelImportRowOutcome.FAILED.value
    assert "charger serial required" in (result.reason or "")
