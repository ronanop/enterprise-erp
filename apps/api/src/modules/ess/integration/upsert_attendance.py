"""Upsert remote attendance rows into local hr_attendance."""

from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.domain.enums import AttendanceRecordStatus
from modules.hr.repository.attendance_repository import AttendanceRepository
from modules.hr.service.attendance_policy_apply import AttendancePolicyApplyService
from modules.hr.service.attendance_service import AttendanceService
from modules.master_data.service.employee_service import EmployeeService

logger = logging.getLogger(__name__)

_VALID_STATUS = {
    "present",
    "absent",
    "half_day",
    "work_from_home",
    "holiday",
    "late",
    "week_off",
    "on_duty",
    "miss_punch",
}
_VALID_SOURCE = {"manual", "biometric", "mobile", "web", "device"}


def _parse_date(value: Any) -> date | None:
    if value is None:
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    text = str(value).strip()[:10]
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _parse_dt(value: Any) -> datetime | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value
    else:
        text = str(value).strip().replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(text)
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _parse_hours(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        return Decimal(str(value))
    except Exception:
        return None


def _norm_status(value: Any) -> str:
    raw = str(value or "present").strip().lower()
    if raw == "weekend":
        return "week_off"
    if raw in {"full_day", "fullday"}:
        return "present"
    if raw in _VALID_STATUS:
        return raw
    return "present"


def _norm_source(value: Any) -> str:
    raw = str(value or "mobile").strip().lower()
    if raw in _VALID_SOURCE:
        return raw
    if raw in {"ess", "app"}:
        return "mobile"
    return "mobile"


def map_attendance_row(row: dict[str, Any]) -> dict[str, Any] | None:
    code = str(row.get("employee_code") or "").strip()
    day = _parse_date(row.get("attendance_date"))
    if not code or day is None:
        return None
    return {
        "employee_code": code,
        "attendance_date": day,
        "check_in_at": _parse_dt(row.get("check_in_at")),
        "check_out_at": _parse_dt(row.get("check_out_at")),
        "attendance_status": _norm_status(row.get("attendance_status")),
        "source": _norm_source(row.get("source")),
        "total_hours": _parse_hours(row.get("total_hours")),
        "remote_updated_at": _parse_dt(row.get("updated_at")),
        "remote_id": str(row.get("id") or "").strip() or None,
    }


class AttendanceUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._employees = EmployeeService(db)
        self._attendance = AttendanceRepository(db)
        self._attendance_svc = AttendanceService(db)
        self._policy = AttendancePolicyApplyService(db)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict[str, int]:
        stats = {"fetched": len(rows), "upserted": 0, "created": 0, "updated": 0, "skipped": 0}
        max_remote_updated: datetime | None = None

        for raw in rows:
            mapped = map_attendance_row(raw)
            if mapped is None:
                stats["skipped"] += 1
                continue
            remote_updated = mapped.get("remote_updated_at")
            if isinstance(remote_updated, datetime):
                if max_remote_updated is None or remote_updated > max_remote_updated:
                    max_remote_updated = remote_updated

            emp = self._employees.resolve_by_machine_code(
                ctx, ctx.company_id, mapped["employee_code"]
            )
            if emp is None:
                logger.info(
                    "ESS attendance skip unknown employee_code=%s", mapped["employee_code"]
                )
                stats["skipped"] += 1
                continue

            company_id = getattr(emp, "company_id", None) or ctx.company_id
            branch_id = getattr(emp, "branch_id", None) or ctx.branch_id
            if company_id is None or branch_id is None:
                stats["skipped"] += 1
                continue

            existing = self._attendance.get_for_employee_date(
                ctx,
                company_id=company_id,
                employee_id=emp.id,
                attendance_date=mapped["attendance_date"],
            )
            if existing is not None and getattr(existing, "status", None) == AttendanceRecordStatus.LOCKED.value:
                stats["skipped"] += 1
                continue

            # Skip stale remote updates when we already have a newer local row.
            if (
                existing is not None
                and isinstance(remote_updated, datetime)
                and getattr(existing, "updated_at", None) is not None
            ):
                local_updated = existing.updated_at
                if local_updated.tzinfo is None:
                    local_updated = local_updated.replace(tzinfo=timezone.utc)
                if local_updated > remote_updated:
                    stats["skipped"] += 1
                    continue

            fields: dict[str, Any] = {
                "check_in_at": mapped["check_in_at"],
                "check_out_at": mapped["check_out_at"],
                "attendance_status": mapped["attendance_status"],
                "source": mapped["source"],
                "total_hours": mapped["total_hours"],
                "shift_id": getattr(existing, "shift_id", None) if existing else None,
            }
            if mapped.get("remote_id"):
                note = f"ess_remote_id:{mapped['remote_id']}"
                prior = (getattr(existing, "notes", None) or "") if existing else ""
                if "ess_remote_id:" not in prior:
                    fields["notes"] = f"{prior} · {note}".strip(" ·") if prior else note

            applied = self._policy.apply_to_fields(
                ctx,
                company_id,
                emp.id,
                {
                    "check_in_at": fields.get("check_in_at"),
                    "check_out_at": fields.get("check_out_at"),
                    "total_hours": fields.get("total_hours"),
                    "attendance_status": fields.get("attendance_status"),
                    "shift_id": fields.get("shift_id"),
                },
            )
            for key in ("attendance_status", "late_minutes", "total_hours", "check_in_at", "check_out_at"):
                if key in applied and applied[key] is not None:
                    fields[key] = applied[key]

            try:
                if existing is None:
                    create_fields = {k: v for k, v in fields.items() if v is not None}
                    self._attendance_svc.create(
                        ctx,
                        company_id=company_id,
                        branch_id=branch_id,
                        employee_id=emp.id,
                        attendance_date=mapped["attendance_date"],
                        status=AttendanceRecordStatus.RECORDED.value,
                        **create_fields,
                    )
                    stats["created"] += 1
                else:
                    self._attendance_svc.update(ctx, existing.id, **fields)
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning(
                    "ESS attendance upsert failed code=%s date=%s: %s",
                    mapped["employee_code"],
                    mapped["attendance_date"],
                    exc,
                )
                stats["skipped"] += 1

        if max_remote_updated is not None:
            stats["watermark"] = max_remote_updated.isoformat()  # type: ignore[assignment]
        return stats
