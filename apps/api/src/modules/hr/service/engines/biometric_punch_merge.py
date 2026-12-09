"""Biometric / HRMS punch merge: events + span-based day status.

Rules (same calendar day):
- Capture every biometric time as a punch event (deduped).
- First punch of the day sets check_in_at when empty (or earlier than current).
- Intermediate punches are action=punch and do not set check_out_at.
- Span = last − first. Status:
  - no check-in → absent
  - check-in but <4h15m → checked_in
  - ≥4h15m and <8h30m → half_day
  - ≥8h30m → present
- When span ≥ full day, last punch may set check_out_at (biometric close).
- App-owned checkout (source mobile/web) is not cleared by mid-day biometrics.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from typing import Any, Sequence

HALF_DAY_HOURS_DEFAULT = Decimal("4.25")
FULL_DAY_HOURS_DEFAULT = Decimal("8.50")

_APP_SOURCES = frozenset({"mobile", "web"})


def _as_aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _stamp_key(value: datetime) -> str:
    aware = _as_aware(value)
    assert aware is not None
    return aware.replace(microsecond=0).isoformat()


def normalize_punch_times(
    values: Sequence[datetime | str | None] | None,
) -> list[datetime]:
    out: list[datetime] = []
    seen: set[str] = set()
    for raw in values or []:
        if raw is None or raw == "":
            continue
        if isinstance(raw, datetime):
            dt = _as_aware(raw)
        else:
            try:
                dt = _as_aware(
                    datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
                )
            except ValueError:
                continue
        if dt is None:
            continue
        key = _stamp_key(dt)
        if key in seen:
            continue
        seen.add(key)
        out.append(dt.replace(microsecond=0))
    out.sort()
    return out


def span_total_hours(first: datetime | None, last: datetime | None) -> Decimal | None:
    a = _as_aware(first)
    b = _as_aware(last)
    if a is None or b is None:
        return None
    if b <= a:
        return Decimal("0.00")
    hours = Decimal(str((b - a).total_seconds())) / Decimal("3600")
    return hours.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def resolve_status_from_span_hours(
    total_hours: Decimal | float | None,
    *,
    half_day_hours: Decimal | float | None = None,
    full_day_hours: Decimal | float | None = None,
    preserve_status: str | None = None,
    has_check_in: bool = False,
) -> str:
    """Span status: absent (no show) / checked_in / half_day / present."""
    preserved = (preserve_status or "").strip().lower()
    if preserved in {"holiday", "week_off", "on_duty", "work_from_home"}:
        return preserved

    half = float(
        half_day_hours if half_day_hours is not None else HALF_DAY_HOURS_DEFAULT
    )
    full = float(
        full_day_hours if full_day_hours is not None else FULL_DAY_HOURS_DEFAULT
    )
    if half > full:
        half, full = full, half

    hours = float(total_hours or 0)
    showed_up = has_check_in or hours > 0
    if hours < half:
        # Arrived but has not yet earned a half day — never mark absent.
        return "checked_in" if showed_up else "absent"
    if hours < full:
        return "half_day"
    return "present"


@dataclass(frozen=True)
class BiometricEventSpec:
    punched_at: datetime
    punch_action: str  # check_in | punch | check_out


@dataclass(frozen=True)
class BiometricTimelineResult:
    check_in_at: datetime | None
    check_out_at: datetime | None
    total_hours: Decimal | None
    attendance_status: str
    events_to_create: tuple[BiometricEventSpec, ...]
    biometric_closed: bool

    def as_fields(self) -> dict[str, Any]:
        return {
            "check_in_at": self.check_in_at,
            "check_out_at": self.check_out_at,
            "total_hours": self.total_hours,
            "attendance_status": self.attendance_status,
        }


def apply_biometric_timeline(
    *,
    attendance_date: date,
    existing_check_in_at: datetime | None,
    existing_check_out_at: datetime | None,
    existing_source: str | None,
    existing_status: str | None,
    existing_event_times: Sequence[datetime | str | None] | None,
    incoming_times: Sequence[datetime | str | None] | None,
    half_day_hours: Decimal | float | None = None,
    full_day_hours: Decimal | float | None = None,
) -> BiometricTimelineResult:
    """Merge biometric timestamps into day fields + new punch-event specs."""
    _ = attendance_date  # day boundary is enforced by callers filtering times
    half = half_day_hours if half_day_hours is not None else HALF_DAY_HOURS_DEFAULT
    full = full_day_hours if full_day_hours is not None else FULL_DAY_HOURS_DEFAULT

    existing = normalize_punch_times(existing_event_times)
    incoming = normalize_punch_times(incoming_times)
    existing_keys = {_stamp_key(t) for t in existing}

    # Include official day bounds so span reflects app punches too.
    seed = list(existing)
    for extra in (existing_check_in_at, existing_check_out_at):
        aware = _as_aware(extra)
        if aware is None:
            continue
        key = _stamp_key(aware)
        if key not in {_stamp_key(t) for t in seed}:
            seed.append(aware.replace(microsecond=0))
    for t in incoming:
        key = _stamp_key(t)
        if key not in {_stamp_key(s) for s in seed}:
            seed.append(t)
    all_times = sorted(seed)

    if not all_times:
        had_in = _as_aware(existing_check_in_at) is not None
        return BiometricTimelineResult(
            check_in_at=_as_aware(existing_check_in_at),
            check_out_at=_as_aware(existing_check_out_at),
            total_hours=None,
            attendance_status=resolve_status_from_span_hours(
                0,
                half_day_hours=half,
                full_day_hours=full,
                preserve_status=existing_status,
                has_check_in=had_in,
            ),
            events_to_create=(),
            biometric_closed=False,
        )

    first = all_times[0]
    last = all_times[-1]
    hours = span_total_hours(first, last) if len(all_times) > 1 else Decimal("0.00")
    status = resolve_status_from_span_hours(
        hours,
        half_day_hours=half,
        full_day_hours=full,
        preserve_status=existing_status,
        has_check_in=True,
    )

    check_in = _as_aware(existing_check_in_at)
    if check_in is None or first < check_in:
        check_in = first

    source = (existing_source or "").strip().lower()
    app_owned_out = source in _APP_SOURCES and existing_check_out_at is not None
    full_f = float(full)
    hours_f = float(hours or 0)
    biometric_closed = hours_f >= full_f and len(all_times) > 1

    if biometric_closed:
        check_out = last
    elif app_owned_out:
        check_out = _as_aware(existing_check_out_at)
    else:
        # Mid-day biometric must not invent checkout (keeps ESS punch-out free).
        check_out = None

    new_events: list[BiometricEventSpec] = []
    for t in incoming:
        if _stamp_key(t) in existing_keys:
            continue
        if t == first:
            action = "check_in"
        elif biometric_closed and t == last:
            action = "check_out"
        else:
            action = "punch"
        new_events.append(BiometricEventSpec(punched_at=t, punch_action=action))

    return BiometricTimelineResult(
        check_in_at=check_in,
        check_out_at=check_out,
        total_hours=hours if hours is not None else Decimal("0.00"),
        attendance_status=status,
        events_to_create=tuple(new_events),
        biometric_closed=biometric_closed,
    )
