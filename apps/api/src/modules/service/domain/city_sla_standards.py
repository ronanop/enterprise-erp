"""City-wise SLA standards (from City-wise SLA sheet).

Support tier response timings (mapped to ticket priority):
  Tier 1 = P1: 4–8 hours  → target 8 hours (calendar)
  Tier 2 = P2: 8–16 hours → target 16 hours (working)
  Tier 3 = P3: 16–24 hours or NBD → target 24 working hours / NBD
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# Upper-bound commitment per tier (minutes) + calendar mode.
# Tier N maps 1:1 to priority pN for tickets and dashboard charts.
TIER_SLA: dict[str, dict] = {
    "tier_1": {
        "label": "Tier 1",
        "priority": "p1",
        "priority_label": "P1",
        "range_label": "P1 · 4–8 hours",
        "duration_minutes": 8 * 60,
        "calendar_type": "calendar",
    },
    "tier_2": {
        "label": "Tier 2",
        "priority": "p2",
        "priority_label": "P2",
        "range_label": "P2 · 8–16 hours",
        "duration_minutes": 16 * 60,
        "calendar_type": "working",
    },
    "tier_3": {
        "label": "Tier 3",
        "priority": "p3",
        "priority_label": "P3",
        "range_label": "P3 · 16–24 hours / NBD",
        "duration_minutes": 24 * 60,
        "calendar_type": "working",
    },
}

TIER_TO_PRIORITY = {key: meta["priority"] for key, meta in TIER_SLA.items()}
PRIORITY_TO_TIER = {meta["priority"]: key for key, meta in TIER_SLA.items()}

# Normalized city/state name → tier_1|tier_2|tier_3
CITY_TIER_MAP: dict[str, str] = {
    "agra": "tier_2",
    "ahmedabad": "tier_1",
    "ahmednagar": "tier_3",
    "ajmer": "tier_3",
    "aligarh": "tier_1",
    "allahabad": "tier_3",
    "alwar": "tier_1",
    "ambala": "tier_1",
    "anantapur": "tier_3",
    "andhra pradesh": "tier_1",
    "arunachal pradesh": "tier_1",
    "assam": "tier_3",
    "aurangabad": "tier_3",
    "bangalore": "tier_1",
    "belgaum": "tier_3",
    "bellary": "tier_3",
    "bengaluru": "tier_1",
    "bharuch": "tier_3",
    "bhopal": "tier_1",
    "bhubaneswar": "tier_3",
    "bihar": "tier_1",
    "bikaner": "tier_3",
    "bilaspur": "tier_3",
    "chamba": "tier_3",
    "chandigarh": "tier_1",
    "chennai": "tier_1",
    "chhattisgarh": "tier_2",
    "chitoor": "tier_3",
    "chittoor": "tier_3",
    "coimbatore": "tier_3",
    "cuddalore": "tier_3",
    "cuttack": "tier_3",
    "darjeeling": "tier_3",
    "dehradun": "tier_3",
    "delhi": "tier_1",
    "dhar": "tier_3",
    "dharamshala": "tier_3",
    "dharmapuri": "tier_3",
    "dindigul": "tier_3",
    "dindugal": "tier_3",
    "east godavari": "tier_3",
    "ernakulam": "tier_3",
    "erode": "tier_3",
    "etah": "tier_3",
    "faizabad": "tier_3",
    "faridabad": "tier_1",
    "farrukhabad": "tier_3",
    "gautam buddha nagar": "tier_2",
    "ghaziabad": "tier_1",
    "goa": "tier_3",
    "gorakhpur": "tier_3",
    "gujarat": "tier_1",
    "gulbarga": "tier_3",
    "guntur": "tier_3",
    "gurgaon": "tier_1",
    "gurugram": "tier_1",
    "guwahati": "tier_2",
    "gwalior": "tier_3",
    "hamirpur": "tier_3",
    "haridwar": "tier_2",
    "haryana": "tier_1",
    "himachal pradesh": "tier_1",
    "hooghly": "tier_3",
    "howrah": "tier_3",
    "hyderabad": "tier_1",
    "indore": "tier_1",
    "jabalpur": "tier_1",
    "jaipur": "tier_1",
    "jaisalmer": "tier_3",
    "jajpur": "tier_3",
    "jalandhar": "tier_2",
    "jammu": "tier_3",
    "jammu and kashmir": "tier_1",
    "jamshedpur": "tier_1",
    "jhajjar": "tier_1",
    "jharkhand": "tier_1",
    "jharsuguda": "tier_3",
    "jodhpur": "tier_3",
    "k.v.rangareddy": "tier_3",
    "kamrup": "tier_3",
    "kanchipuram": "tier_3",
    "kangra": "tier_3",
    "kannauj": "tier_3",
    "kanpur": "tier_1",
    "kanyakumari": "tier_3",
    "karnal": "tier_1",
    "karnataka": "tier_1",
    "karur": "tier_3",
    "kerala": "tier_1",
    "kolar": "tier_3",
    "kolhapur": "tier_3",
    "kolkata": "tier_1",
    "koppal": "tier_3",
    "krishangiri": "tier_3",
    "krishna": "tier_3",
    "kullu": "tier_3",
    "kurukshetra": "tier_1",
    "lucknow": "tier_1",
    "ludhiana": "tier_1",
    "madhya pradesh": "tier_1",
    "madurai": "tier_3",
    "mahabubnagar": "tier_3",
    "maharashtra": "tier_1",
    "mandi": "tier_3",
    "manesar": "tier_1",
    "mangalore": "tier_3",
    "mathura": "tier_1",
    "medak": "tier_3",
    "meerut": "tier_2",
    "meghalaya": "tier_3",
    "mohali": "tier_1",
    "moradabad": "tier_3",
    "mumbai": "tier_1",
    "muzaffarpur": "tier_3",
    "mysore": "tier_3",
    "nagapattinam": "tier_3",
    "nagpur": "tier_2",
    "nainital": "tier_3",
    "namakkal": "tier_3",
    "nashik": "tier_2",
    "nasik": "tier_2",
    "nellore": "tier_3",
    "new delhi": "tier_1",
    "noida": "tier_1",
    "north 24 parganas": "tier_3",
    "north goa": "tier_3",
    "odisha": "tier_1",
    "orissa": "tier_1",
    "panchkula": "tier_1",
    "panipat": "tier_1",
    "patiala": "tier_2",
    "patna": "tier_1",
    "perambalur": "tier_3",
    "pondicherry": "tier_3",
    "prakasam": "tier_3",
    "pratapgarh": "tier_3",
    "puducherry": "tier_3",
    "pudukkottai": "tier_3",
    "pune": "tier_1",
    "punjab": "tier_2",
    "puri": "tier_3",
    "raigad": "tier_3",
    "raipur": "tier_1",
    "rajasthan": "tier_1",
    "rajkot": "tier_3",
    "ramanathapuram": "tier_3",
    "ranchi": "tier_1",
    "rangareddi": "tier_3",
    "rewari": "tier_1",
    "rohtak": "tier_1",
    "salem": "tier_3",
    "shimla": "tier_3",
    "sirmaur": "tier_3",
    "sivagangai": "tier_3",
    "solan": "tier_3",
    "sonipat": "tier_1",
    "srikakulam": "tier_3",
    "srinagar": "tier_3",
    "surat": "tier_1",
    "telangana": "tier_1",
    "thane": "tier_2",
    "thanjavur": "tier_3",
    "theni": "tier_3",
    "thirunelveli": "tier_3",
    "thiruvallur": "tier_3",
    "thiruvananthapuram": "tier_3",
    "thiruvarur": "tier_2",
    "tiruchirappalli": "tier_2",
    "tirunelveli": "tier_3",
    "tiruppur": "tier_3",
    "tiruvallur": "tier_3",
    "tiruvannamalai": "tier_3",
    "trichy": "tier_3",
    "tuticorin": "tier_3",
    "udaipur": "tier_3",
    "udham singh nagar": "tier_3",
    "una": "tier_3",
    "uttar pradesh": "tier_1",
    "uttarakhand": "tier_2",
    "vadodara": "tier_1",
    "vadodra": "tier_1",
    "valsad": "tier_3",
    "varanasi": "tier_3",
    "vellore": "tier_3",
    "villupuram": "tier_3",
    "virudhunagar": "tier_3",
    "visakhapatnam": "tier_3",
    "warangal": "tier_3",
    "west bengal": "tier_1",
    "west godavari": "tier_3",
}


def normalize_city_name(value: str | None) -> str | None:
    if not value or not str(value).strip():
        return None
    cleaned = re.sub(r"\s+", " ", str(value).strip().lower())
    cleaned = cleaned.replace(".", "")
    return cleaned or None


def normalize_tier_key(value: str | None) -> str | None:
    if not value:
        return None
    m = re.search(r"tier\s*([123])", str(value).strip().lower())
    if m:
        return f"tier_{m.group(1)}"
    key = str(value).strip().lower().replace(" ", "_")
    if key in TIER_SLA:
        return key
    return None


def lookup_city_tier(city: str | None, city_type: str | None = None) -> str | None:
    """Resolve SLA tier from explicit city_type, else city name lookup."""
    from_type = normalize_tier_key(city_type)
    if from_type:
        return from_type
    key = normalize_city_name(city)
    if not key:
        return None
    if key in CITY_TIER_MAP:
        return CITY_TIER_MAP[key]
    # soft match: strip suffix like " city"
    for suffix in (" city", " dist", " district"):
        if key.endswith(suffix):
            base = key[: -len(suffix)].strip()
            if base in CITY_TIER_MAP:
                return CITY_TIER_MAP[base]
    return None


@dataclass(frozen=True)
class CitySlaStandard:
    tier: str
    label: str
    priority: str
    priority_label: str
    range_label: str
    duration_minutes: int
    calendar_type: str
    city: str | None
    source: str  # "city_map" | "city_type"


def tier_to_priority(tier: str | None) -> str | None:
    if not tier:
        return None
    return TIER_TO_PRIORITY.get(tier)


def resolve_city_sla(
    city: str | None,
    city_type: str | None = None,
) -> CitySlaStandard | None:
    tier = None
    source = "city_map"
    if normalize_tier_key(city_type):
        tier = normalize_tier_key(city_type)
        source = "city_type"
    if tier is None:
        tier = lookup_city_tier(city, None)
        source = "city_map"
    if tier is None or tier not in TIER_SLA:
        return None
    meta = TIER_SLA[tier]
    return CitySlaStandard(
        tier=tier,
        label=meta["label"],
        priority=str(meta["priority"]),
        priority_label=str(meta["priority_label"]),
        range_label=meta["range_label"],
        duration_minutes=int(meta["duration_minutes"]),
        calendar_type=str(meta["calendar_type"]),
        city=city.strip() if city and str(city).strip() else None,
        source=source,
    )


def city_sla_snapshot(standard: CitySlaStandard, *, captured_at_iso: str) -> dict:
    return {
        "source": "city_wise_sla",
        "tier": standard.tier,
        "tier_label": standard.label,
        "priority": standard.priority,
        "priority_label": standard.priority_label,
        "range_label": standard.range_label,
        "city": standard.city,
        "duration_minutes": standard.duration_minutes,
        "calendar_type": standard.calendar_type,
        "matched_via": standard.source,
        "captured_at": captured_at_iso,
    }
