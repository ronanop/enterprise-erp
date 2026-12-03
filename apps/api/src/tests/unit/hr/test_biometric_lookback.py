"""Biometric pull lookback: old device logs must survive a sync outage.

Regression: _LOG_LOOKBACK_DAYS was 0 (today only), so any day the pull
missed (device/API/network down) was discarded by every later pull too.
"""

from datetime import timedelta

from modules.hr.service.compoff_bio_service import (
    _DEVICE_LOCAL_TZ,
    _effective_lookback_days,
    _today_cutoff,
)
from datetime import datetime


def test_default_lookback_covers_missed_days():
    # Settings default (BIO_LOG_LOOKBACK_DAYS) is 30 — not today-only.
    assert _effective_lookback_days() == 30


def test_explicit_request_wins_and_clamps():
    assert _effective_lookback_days(7) == 7
    assert _effective_lookback_days(0) == 0
    assert _effective_lookback_days(999) == 180
    assert _effective_lookback_days(-3) == 0


def test_cutoff_math_for_lookback_window():
    now = datetime(2026, 12, 3, 17, 30, tzinfo=_DEVICE_LOCAL_TZ)
    today = _today_cutoff(now)
    assert today == datetime(2026, 12, 3, 0, 0, tzinfo=_DEVICE_LOCAL_TZ)
    cutoff = min(today, now - timedelta(days=_effective_lookback_days()))
    # A punch from 2 days ago (a missed sync day) is inside the window.
    missed = datetime(2026, 12, 1, 18, 5, tzinfo=_DEVICE_LOCAL_TZ)
    assert missed >= cutoff
    # A punch from 40 days ago is outside the default window.
    ancient = datetime(2026, 10, 24, 9, 0, tzinfo=_DEVICE_LOCAL_TZ)
    assert ancient < cutoff
