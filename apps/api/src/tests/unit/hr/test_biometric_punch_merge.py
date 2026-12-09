"""Unit tests for biometric span merge + day status."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from modules.hr.service.engines.biometric_punch_merge import (
    apply_biometric_timeline,
    resolve_status_from_span_hours,
)
from modules.hr.service.engines.calendar_rules import resolve_status_from_hours


DAY = date(2026, 12, 3)


def _t(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 3, hour, minute, tzinfo=timezone.utc)


def test_span_status_tiers() -> None:
    assert resolve_status_from_span_hours(0) == "absent"
    assert resolve_status_from_span_hours(0, has_check_in=True) == "checked_in"
    assert resolve_status_from_span_hours(Decimal("4.00")) == "checked_in"
    assert resolve_status_from_span_hours(Decimal("4.25")) == "half_day"
    assert resolve_status_from_span_hours(Decimal("8.49")) == "half_day"
    assert resolve_status_from_span_hours(Decimal("8.50")) == "present"


def test_resolve_status_from_hours_three_tier() -> None:
    assert (
        resolve_status_from_hours(
            total_hours=Decimal("3.00"),
            half_day_hours=Decimal("4.25"),
            full_day_hours=Decimal("8.50"),
            current_status="present",
        )
        == "checked_in"
    )
    assert (
        resolve_status_from_hours(
            total_hours=Decimal("5.00"),
            half_day_hours=Decimal("4.25"),
            full_day_hours=Decimal("8.50"),
            current_status="present",
        )
        == "half_day"
    )
    assert (
        resolve_status_from_hours(
            total_hours=Decimal("8.50"),
            half_day_hours=Decimal("4.25"),
            full_day_hours=Decimal("8.50"),
            current_status="late",
        )
        == "late"
    )


def test_first_biometric_only_sets_check_in_status() -> None:
    first = _t(4, 0)  # 09:30 IST-ish UTC sample
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=None,
        existing_check_out_at=None,
        existing_source=None,
        existing_status="absent",
        existing_event_times=[],
        incoming_times=[first],
    )
    assert result.check_in_at == first.replace(microsecond=0)
    assert result.check_out_at is None
    assert result.attendance_status == "checked_in"
    assert len(result.events_to_create) == 1
    assert result.events_to_create[0].punch_action == "check_in"
    assert not result.biometric_closed


def test_middle_punches_are_events_only() -> None:
    t0 = _t(4, 0)
    t1 = _t(6, 0)
    t2 = _t(7, 0)
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=t0,
        existing_check_out_at=None,
        existing_source="biometric",
        existing_status="absent",
        existing_event_times=[t0],
        incoming_times=[t1, t2],
    )
    assert result.check_in_at == t0
    assert result.check_out_at is None
    assert result.attendance_status == "checked_in"  # 3h span
    assert [e.punch_action for e in result.events_to_create] == ["punch", "punch"]


def test_half_day_at_four_hours_fifteen() -> None:
    t0 = _t(4, 0)
    t1 = t0 + timedelta(hours=4, minutes=15)
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=t0,
        existing_check_out_at=None,
        existing_source="biometric",
        existing_status="absent",
        existing_event_times=[t0],
        incoming_times=[t1],
    )
    assert result.attendance_status == "half_day"
    assert result.check_out_at is None
    assert result.events_to_create[0].punch_action == "punch"


def test_present_and_checkout_at_eight_thirty() -> None:
    t0 = _t(4, 0)
    t1 = t0 + timedelta(hours=8, minutes=30)
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=t0,
        existing_check_out_at=None,
        existing_source="biometric",
        existing_status="half_day",
        existing_event_times=[t0],
        incoming_times=[t1],
    )
    assert result.attendance_status == "present"
    assert result.check_out_at == t1.replace(microsecond=0)
    assert result.biometric_closed
    assert result.events_to_create[0].punch_action == "check_out"


def test_app_owned_checkout_not_cleared_by_mid_biometric() -> None:
    t0 = _t(4, 0)
    app_out = t0 + timedelta(hours=2)
    mid = t0 + timedelta(hours=3)
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=t0,
        existing_check_out_at=app_out,
        existing_source="mobile",
        existing_status="absent",
        existing_event_times=[t0, app_out],
        incoming_times=[mid],
    )
    assert result.check_out_at == app_out.replace(microsecond=0)
    assert result.attendance_status == "checked_in"
    assert result.events_to_create[0].punch_action == "punch"


def test_dedupe_incoming_times() -> None:
    t0 = _t(4, 0)
    result = apply_biometric_timeline(
        attendance_date=DAY,
        existing_check_in_at=t0,
        existing_check_out_at=None,
        existing_source="biometric",
        existing_status="absent",
        existing_event_times=[t0],
        incoming_times=[t0, t0],
    )
    assert result.events_to_create == ()


def test_midnight_boundary_is_caller_filtered() -> None:
    """Punches after midnight belong to next day — caller filters by attendance_date."""
    next_day = datetime(2026, 12, 4, 0, 30, tzinfo=timezone.utc)
    result = apply_biometric_timeline(
        attendance_date=date(2026, 12, 4),
        existing_check_in_at=None,
        existing_check_out_at=None,
        existing_source=None,
        existing_status=None,
        existing_event_times=[],
        incoming_times=[next_day],
    )
    assert result.check_in_at == next_day.replace(microsecond=0)
    assert result.attendance_status == "checked_in"
