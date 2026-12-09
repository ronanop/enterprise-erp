"""Shift window helpers used by Service roster visibility."""

from __future__ import annotations

from datetime import time


def shift_covers_local_time(
    start: time,
    end: time,
    *,
    is_overnight: bool,
    local_time: time,
) -> bool:
    """Return True when ``local_time`` falls inside the shift window.

    Day shifts use an inclusive start / exclusive-or-equal end range
    ``[start, end]``. Overnight shifts (flag or start > end) cover
    ``local_time >= start or local_time <= end``.
    """
    overnight = is_overnight or start > end
    if overnight:
        return local_time >= start or local_time <= end
    return start <= local_time <= end
