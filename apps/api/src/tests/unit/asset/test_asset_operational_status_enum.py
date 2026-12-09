"""Unit tests for AssetOperationalStatus enum (CR-004 Phase 2A)."""

from modules.asset.domain.enums import (
    ASSET_OPERATIONAL_STATUS_VALUES,
    AssetOperationalStatus,
)


def test_operational_status_values_locked() -> None:
    assert AssetOperationalStatus.READY_TO_MOVE.value == "READY_TO_MOVE"
    assert AssetOperationalStatus.ASSIGNED.value == "ASSIGNED"
    assert AssetOperationalStatus.RETIRED.value == "RETIRED"
    assert AssetOperationalStatus.PENDING_DISPOSAL.value == "PENDING_DISPOSAL"
    assert AssetOperationalStatus.DISPOSED.value == "DISPOSED"
    assert AssetOperationalStatus.IN_USE_AS_COMPONENT.value == "IN_USE_AS_COMPONENT"
    assert AssetOperationalStatus.IN_MAINTENANCE.value == "IN_MAINTENANCE"
    assert len(AssetOperationalStatus) == 7


def test_operational_status_values_frozenset() -> None:
    assert (
        frozenset(
            {
                "READY_TO_MOVE",
                "ASSIGNED",
                "RETIRED",
                "PENDING_DISPOSAL",
                "DISPOSED",
                "IN_USE_AS_COMPONENT",
                "IN_MAINTENANCE",
            }
        )
        == ASSET_OPERATIONAL_STATUS_VALUES
    )
