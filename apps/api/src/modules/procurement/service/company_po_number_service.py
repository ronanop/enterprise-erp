"""Entity-based company PO numbers.

Format: ``{PREFIX} PO/{FY}/{NNN}{SUFFIX}``

- ``CDT``  Cache DigiTech Pvt. Ltd.          -> ``CDT PO/26-27/001``
- ``CT``   Cache Technologies                 -> ``CT PO/26-27/001``
- ``CMT``  Cache DigiTech Pvt. Ltd. Mumbai    -> ``CDT PO/26-27/001M``

Each series counts separately. The financial year runs April to March and the
counter restarts at 001 each year. Legacy numbers (``PO/CDT/001``, ``PO/CMT/001``)
are left as they are: the prefix filter never matches them.
"""

import re
from datetime import date
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException
from modules.procurement.models.order import ProcOrderHeader

_PAD = 3


class _Series:
    __slots__ = ("prefix", "suffix")

    def __init__(self, prefix: str, suffix: str) -> None:
        self.prefix = prefix
        self.suffix = suffix


# Entity code -> (document prefix, suffix). CMT is the Mumbai location; it is
# written with the CDT prefix and an M suffix, and keeps its own counter.
_SERIES: dict[str, _Series] = {
    "CDT": _Series(prefix="CDT", suffix=""),
    "CT": _Series(prefix="CT", suffix=""),
    "CMT": _Series(prefix="CDT", suffix="M"),
}
VALID_ENTITY_CODES = frozenset(_SERIES)

# Last company PO number already issued before the ERP took over numbering, per
# (entity, financial year). The next ERP number continues right after it:
#   CDT PO/26-27/410  -> next CDT PO/26-27/411
#   CDT PO/26-27/078M -> next CDT PO/26-27/079M  (Mumbai / CMT)
#   CT  PO/26-27/244  -> next CT  PO/26-27/245
# Numbers already in the ERP above these values still win (max is used).
_SERIES_START_AFTER: dict[tuple[str, str], int] = {
    ("CDT", "26-27"): 410,
    ("CMT", "26-27"): 78,
    ("CT", "26-27"): 244,
}


def normalize_entity_code(entity_code: str | None) -> str:
    code = (entity_code or "").strip().upper()
    if code not in VALID_ENTITY_CODES:
        raise ConflictException(
            f"entity_code must be one of: {', '.join(sorted(VALID_ENTITY_CODES))}"
        )
    return code


def entity_code_from_company_po(number: str | None) -> str | None:
    """Best-effort entity from a company PO number (``CDT PO/…``, ``CT PO/…``, legacy ``PO/CDT/…``)."""
    text = (number or "").strip().upper()
    if not text:
        return None
    legacy = re.match(r"^PO/(CDT|CMT|CT)/", text)
    if legacy:
        return legacy.group(1)
    if text.startswith("CT PO/"):
        return "CT"
    if text.startswith("CDT PO/"):
        # Mumbai series keeps the CDT prefix and ends with M after the counter.
        if re.search(r"/\d+M$", text):
            return "CMT"
        return "CDT"
    return None


def financial_year_label(on: date | None = None) -> str:
    """Indian financial year label, e.g. ``26-27`` for April 2026 to March 2027."""
    day = on or date.today()
    start = day.year if day.month >= 4 else day.year - 1
    return f"{start % 100:02d}-{(start + 1) % 100:02d}"


def series_prefix(entity_code: str, fy: str) -> str:
    """Everything before the counter, e.g. ``CDT PO/26-27/``."""
    series = _SERIES[normalize_entity_code(entity_code)]
    return f"{series.prefix} PO/{fy}/"


def format_company_po_number(entity_code: str, fy: str, counter: int) -> str:
    series = _SERIES[normalize_entity_code(entity_code)]
    return f"{series_prefix(entity_code, fy)}{str(counter).zfill(_PAD)}{series.suffix}"


def counter_from_company_po_number(number: str, entity_code: str, fy: str) -> int | None:
    """Return the counter if ``number`` belongs to this entity series and FY, else None."""
    series = _SERIES[normalize_entity_code(entity_code)]
    prefix = series_prefix(entity_code, fy)
    if not number.startswith(prefix):
        return None
    rest = number[len(prefix) :]
    if series.suffix:
        if not rest.endswith(series.suffix):
            return None
        rest = rest[: -len(series.suffix)]
    if not re.fullmatch(r"\d+", rest):
        return None
    return int(rest)


def peek_next_company_po_number(
    db: Session,
    *,
    company_id: UUID,
    entity_code: str,
    tenant_id: UUID | None = None,
    on_date: date | None = None,
) -> str:
    """Return the next company PO number for the entity series in the current FY.

    Series is tenant-wide by entity code (not per company_id). ``company_id`` is
    retained for call-site compatibility.
    """
    _ = company_id
    code = normalize_entity_code(entity_code)
    fy = financial_year_label(on_date)
    prefix = series_prefix(code, fy)
    filters = [
        ProcOrderHeader.is_deleted.is_(False),
        ProcOrderHeader.company_po_number.like(f"{prefix}%"),
    ]
    if tenant_id is not None:
        filters.append(ProcOrderHeader.tenant_id == tenant_id)
    numbers = db.scalars(select(ProcOrderHeader.company_po_number).where(*filters)).all()
    # Start from the last number already issued outside the ERP (never go below it).
    last = _SERIES_START_AFTER.get((code, fy), 0)
    for number in numbers:
        counter = counter_from_company_po_number(number or "", code, fy)
        if counter is not None and counter > last:
            last = counter
    return format_company_po_number(code, fy, last + 1)
