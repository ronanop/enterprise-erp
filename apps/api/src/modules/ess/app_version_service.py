"""ESS mobile/PWA version policy — env-driven, no DB."""

from __future__ import annotations

from core.config import get_settings
from modules.ess.schemas import EssAppVersionPolicy


def parse_semver(value: str | None) -> tuple[int, int, int] | None:
    """Parse a loose semver / dotted version. Returns None when empty or invalid."""
    raw = (value or "").strip()
    if not raw:
        return None
    # Drop pre-release / build metadata: 1.2.3-beta+meta → 1.2.3
    core = raw.split("+", 1)[0].split("-", 1)[0]
    parts = core.split(".")
    nums: list[int] = []
    for part in parts[:3]:
        if not part.isdigit():
            return None
        nums.append(int(part))
    while len(nums) < 3:
        nums.append(0)
    return nums[0], nums[1], nums[2]


def version_less_than(current: str | None, minimum: str | None) -> bool:
    """True when current is strictly below minimum (both must parse)."""
    cur = parse_semver(current)
    min_v = parse_semver(minimum)
    if cur is None or min_v is None:
        return False
    return cur < min_v


def build_less_than(current: str | None, minimum: str | None) -> bool:
    """Compare integer-like build / versionCode strings. Empty minimum → False."""
    min_raw = (minimum or "").strip()
    cur_raw = (current or "").strip()
    if not min_raw or not cur_raw:
        return False
    if min_raw.isdigit() and cur_raw.isdigit():
        return int(cur_raw) < int(min_raw)
    # Fallback: lexicographic for non-numeric build stamps (e.g. web build ids).
    return cur_raw < min_raw


class EssAppVersionService:
    """Router → Service policy for force-update (settings only)."""

    def get_policy(self) -> EssAppVersionPolicy:
        settings = get_settings()
        min_version = (settings.ess_min_app_version or "").strip()
        latest = (settings.ess_latest_app_version or "").strip() or min_version
        return EssAppVersionPolicy(
            min_version=min_version,
            latest_version=latest,
            min_ios_build=(settings.ess_min_ios_build or "").strip(),
            min_android_version_code=(settings.ess_min_android_version_code or "").strip(),
            min_web_build=(settings.ess_min_web_build or "").strip(),
            force_web_update=bool(settings.ess_force_web_update),
            ios_store_url=(settings.ess_ios_store_url or "").strip(),
            android_store_url=(settings.ess_android_store_url or "").strip(),
            message=(
                (settings.ess_update_message or "").strip() or "Please update the app to continue."
            ),
            package_ios="com.iconnectplusin.employeeportal",
            package_android="com.iconnectplusin.employeeportal",
        )
