"""Pure geofence math for ESS / mobile attendance punch.

Kept dependency-free (no ORM / FastAPI) so the fence decision is unit
testable and reusable by any punch channel. The server remains the
authority: the employee app may pre-check with the same fences it gets
from ``GET /ess/attendance/punch-policy``, but punch validation always
re-runs here.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import asin, cos, radians, sin, sqrt

EARTH_RADIUS_M = 6_371_000.0


@dataclass(frozen=True)
class Geofence:
    """One allowed punch area (a branch office or a work location)."""

    name: str
    latitude: float
    longitude: float
    radius_meters: int
    source: str  # "branch" | "location"
    fence_id: str | None = None
    branch_id: str | None = None


@dataclass(frozen=True)
class GeofenceEvaluation:
    allowed: bool
    nearest_name: str | None = None
    nearest_distance_meters: float | None = None
    nearest_radius_meters: int | None = None


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = radians(lat1), radians(lat2)
    d_phi = radians(lat2 - lat1)
    d_lambda = radians(lon2 - lon1)
    a = sin(d_phi / 2) ** 2 + cos(phi1) * cos(phi2) * sin(d_lambda / 2) ** 2
    return 2 * EARTH_RADIUS_M * asin(sqrt(a))


def is_fence_configured(
    latitude: float | None,
    longitude: float | None,
    radius_meters: int | None,
) -> bool:
    """A fence only counts when centre AND radius are all set."""
    return latitude is not None and longitude is not None and bool(radius_meters)


def evaluate_geofence(
    latitude: float,
    longitude: float,
    fences: list[Geofence],
) -> GeofenceEvaluation:
    """Allowed when inside ANY fence; otherwise report the nearest one."""
    if not fences:
        return GeofenceEvaluation(allowed=False)
    nearest: tuple[float, Geofence] | None = None
    for fence in fences:
        distance = haversine_meters(latitude, longitude, fence.latitude, fence.longitude)
        if distance <= fence.radius_meters:
            return GeofenceEvaluation(
                allowed=True,
                nearest_name=fence.name,
                nearest_distance_meters=distance,
                nearest_radius_meters=fence.radius_meters,
            )
        if nearest is None or distance < nearest[0]:
            nearest = (distance, fence)
    assert nearest is not None
    distance, fence = nearest
    return GeofenceEvaluation(
        allowed=False,
        nearest_name=fence.name,
        nearest_distance_meters=distance,
        nearest_radius_meters=fence.radius_meters,
    )
