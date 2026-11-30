"""Unit tests for attendance status derivation from worked hours."""

from decimal import Decimal

from modules.hr.service.engines.calendar_rules import resolve_status_from_hours


def _status(**kwargs) -> str:
    defaults = {
        "total_hours": Decimal("8"),
        "half_day_hours": Decimal("4.25"),
        "full_day_hours": Decimal("8"),
        "current_status": "present",
        "early_leave_minutes": None,
        "early_leave_half_day_minutes": 120,
    }
    defaults.update(kwargs)
    return resolve_status_from_hours(**defaults)


def test_below_half_day_minimum_is_absent() -> None:
    assert _status(total_hours=Decimal("0.18")) == "absent"  # ~11m
    assert _status(total_hours=Decimal("1.58")) == "absent"  # ~1h 35m
    assert _status(total_hours=Decimal("4.24")) == "absent"


def test_at_half_day_minimum_below_full_is_half_day() -> None:
    assert _status(total_hours=Decimal("4.25")) == "half_day"
    assert _status(total_hours=Decimal("6.00")) == "half_day"
    assert _status(total_hours=Decimal("7.99")) == "half_day"


def test_full_day_keeps_present_or_late() -> None:
    assert _status(total_hours=Decimal("8.00")) == "present"
    assert _status(total_hours=Decimal("9.50"), current_status="late") == "late"


def test_early_leave_forces_half_day_only_when_hours_meet_minimum() -> None:
    assert (
        _status(
            total_hours=Decimal("5.00"),
            early_leave_minutes=180,
            current_status="present",
        )
        == "half_day"
    )
    # Early leave must not upgrade a short day to half day
    assert (
        _status(
            total_hours=Decimal("1.00"),
            early_leave_minutes=300,
            current_status="present",
        )
        == "absent"
    )


def test_preserves_intentional_non_presence_statuses() -> None:
    assert _status(total_hours=Decimal("1.00"), current_status="holiday") == "holiday"
    assert _status(total_hours=Decimal("1.00"), current_status="week_off") == "week_off"
    assert _status(total_hours=Decimal("1.00"), current_status="absent") == "absent"
    assert _status(total_hours=Decimal("1.00"), current_status="miss_punch") == "miss_punch"


def test_default_half_day_threshold_is_four_hours() -> None:
    assert (
        resolve_status_from_hours(
            total_hours=Decimal("3.99"),
            half_day_hours=None,
            full_day_hours=None,
            current_status="present",
        )
        == "absent"
    )
    assert (
        resolve_status_from_hours(
            total_hours=Decimal("4.00"),
            half_day_hours=None,
            full_day_hours=None,
            current_status="present",
        )
        == "half_day"
    )
