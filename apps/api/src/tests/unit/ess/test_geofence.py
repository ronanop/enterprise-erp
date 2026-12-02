"""Geofence math + fence decision tests (pure, no DB)."""

from modules.ess.geofence import (
    Geofence,
    evaluate_geofence,
    haversine_meters,
    is_fence_configured,
)

# Cache Digitech-ish office coordinate (New Delhi area)
OFFICE = Geofence(
    name="Head Office",
    latitude=28.6139,
    longitude=77.2090,
    radius_meters=100,
    source="branch",
)
SITE = Geofence(
    name="Client Site",
    latitude=28.4595,
    longitude=77.0266,
    radius_meters=50,
    source="location",
)


def test_haversine_zero_and_known_distance():
    assert haversine_meters(28.6139, 77.2090, 28.6139, 77.2090) == 0
    # Delhi -> Gurugram office is roughly 26 km
    assert 20_000 < haversine_meters(28.6139, 77.2090, 28.4595, 77.0266) < 35_000


def test_fence_config_requires_centre_and_radius():
    assert is_fence_configured(28.6, 77.2, 100)
    assert not is_fence_configured(None, 77.2, 100)
    assert not is_fence_configured(28.6, None, 100)
    assert not is_fence_configured(28.6, 77.2, None)
    assert not is_fence_configured(28.6, 77.2, 0)


def test_inside_branch_fence_allowed():
    # ~11 m from office centre
    result = evaluate_geofence(28.6140, 77.2090, [OFFICE])
    assert result.allowed
    assert result.nearest_name == "Head Office"


def test_outside_all_fences_rejected_with_nearest_detail():
    # ~1.1 km east of the office
    result = evaluate_geofence(28.6139, 77.2190, [OFFICE, SITE])
    assert not result.allowed
    assert result.nearest_name == "Head Office"
    assert result.nearest_distance_meters is not None
    assert result.nearest_distance_meters > 100
    assert result.nearest_radius_meters == 100


def test_smaller_radius_is_stricter():
    lat, lon = 28.6146, 77.2090  # ~78 m from office
    assert evaluate_geofence(lat, lon, [OFFICE]).allowed  # 100 m fence
    tight = Geofence(**{**OFFICE.__dict__, "radius_meters": 50})
    assert not evaluate_geofence(lat, lon, [tight]).allowed  # 50 m fence


def test_second_fence_can_allow():
    result = evaluate_geofence(28.4595, 77.0266, [OFFICE, SITE])
    assert result.allowed
    assert result.nearest_name == "Client Site"


def test_no_fences_never_allowed_by_evaluation():
    assert not evaluate_geofence(28.6, 77.2, []).allowed
