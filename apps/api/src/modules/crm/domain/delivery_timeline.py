"""Committed delivery lead time, e.g. '16-18 weeks' from the customer PO date."""

from __future__ import annotations

import re
from datetime import date, timedelta

# Require weeks/wks/wk — bare "w" matches power ratings like "350W" / "3200W".
_WEEKS_RE = re.compile(
    r"(\d{1,3})\s*(?:(?:-|–|to)\s*(\d{1,3}))?\s*(?:weeks?|wks?|wk)\b",
    re.IGNORECASE,
)
_MAX_DELIVERY_WEEKS = 260


def parse_delivery_weeks(text: str | None) -> tuple[int, int] | None:
    """'16-18 weeks' → (16, 18); '6 weeks' → (6, 6); anything else → None."""
    if not text:
        return None
    for match in _WEEKS_RE.finditer(text):
        low = int(match.group(1))
        high = int(match.group(2) or low)
        if low > high:
            low, high = high, low
        if 1 <= low <= _MAX_DELIVERY_WEEKS and 1 <= high <= _MAX_DELIVERY_WEEKS:
            return low, high
    return None


def expected_delivery_date(start: date, weeks_max: int) -> date:
    """Last day of the final committed week counted from ``start``."""
    return start + timedelta(weeks=int(weeks_max))
