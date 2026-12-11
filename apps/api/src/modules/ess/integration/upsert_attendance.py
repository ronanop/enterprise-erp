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
from modules.hr.repository.compoff_bio_repository import BiometricPunchRepository
from modules.hr.service.attendance_policy_apply import AttendancePolicyApplyService
from modules.hr.service.attendance_service import AttendanceService
from modules.master_data.service.employee_service import EmployeeService

logger = logging.getLogger(__name__)

_ESS_DEVICE_CODE = "ESS"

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
# Import ESS app punches, WFH, and remote manual marks into HRMS attendance.
# Biometric dumps stay excluded — those come from our devices.
_IMPORTABLE_SOURCES = frozenset(
    {
        "mobile",
        "web",
        "ess",
        "app",
        "ess_app",
        "employee_app",
        "manual",
    }
)
_APP_OR_WFH_SOURCES = _IMPORTABLE_SOURCES  # back-compat alias for tests/imports
_WFH_STATUSES = frozenset({"work_from_home", "wfh"})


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


def _norm_source(value: Any, *, attendance_status: str | None = None) -> str:
    raw = str(value or "").strip().lower()
    if raw in {"ess", "app", "ess_app", "employee_app"}:
        return "mobile"
    if raw in _VALID_SOURCE:
        return raw
    status = str(attendance_status or "").strip().lower()
    if status in _WFH_STATUSES:
        return "web"
    # App-origin rows with blank/unknown source default to mobile.
    return "mobile"


def is_ess_app_or_wfh_row(row: dict[str, Any]) -> bool:
    """True for ESS-importable rows: app punch, WFH, or remote manual attendance.

    Biometric rows are excluded so device attendance is not double-imported.
    """
    source = str(row.get("source") or "").strip().lower()
    if source in _IMPORTABLE_SOURCES:
        return True
    status = str(row.get("attendance_status") or row.get("status") or "").strip().lower()
    return status in _WFH_STATUSES


def _row_merge_score(row: Any, preferred_company_id: UUID | None) -> tuple:
    """Prefer biometric / punched / non-absent day as the canonical same-date row."""
    src = str(getattr(row, "source", "") or "").lower()
    status = str(getattr(row, "attendance_status", "") or "").lower()
    has_in = 1 if getattr(row, "check_in_at", None) else 0
    has_out = 1 if getattr(row, "check_out_at", None) else 0
    bio = 1 if src == "biometric" else 0
    not_absent = 0 if status in {"absent", "week_off"} else 1
    pref = 1 if preferred_company_id and getattr(row, "company_id", None) == preferred_company_id else 0
    updated = getattr(row, "updated_at", None) or datetime.min.replace(tzinfo=timezone.utc)
    return (has_in + has_out, bio, not_absent, pref, updated)


def pick_canonical_attendance(
    rows: list[Any],
    *,
    preferred_company_id: UUID | None,
) -> Any | None:
    if not rows:
        return None
    return sorted(rows, key=lambda r: _row_merge_score(r, preferred_company_id), reverse=True)[0]


def map_attendance_row(row: dict[str, Any]) -> dict[str, Any] | None:
    code = str(row.get("employee_code") or "").strip()
    day = _parse_date(row.get("attendance_date"))
    if not code or day is None:
        return None
    if not is_ess_app_or_wfh_row(row):
        return None
    check_in_at = _parse_dt(row.get("check_in_at"))
    check_out_at = _parse_dt(row.get("check_out_at"))
    status = _norm_status(row.get("attendance_status"))
    # Remote feed sometimes labels punched days as absent — trust timestamps.
    if status == "absent" and (check_in_at is not None or check_out_at is not None):
        status = "present" if check_in_at and check_out_at else "miss_punch"
    return {
        "employee_code": code,
        "attendance_date": day,
        "check_in_at": check_in_at,
        "check_out_at": check_out_at,
        "attendance_status": status,
        "source": _norm_source(row.get("source"), attendance_status=status),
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
        self._punches = BiometricPunchRepository(db)

    def _upsert_ess_punches(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        branch_id: UUID,
        employee_id: UUID,
        employee_code: str,
        attendance_date: date,
        check_in_at: datetime | None,
        check_out_at: datetime | None,
        remote_id: str | None,
    ) -> None:
        """Persist ESS check-in/out as punch rows so UI punches list shows source=ess."""
        marker = f"source:ess"
        if remote_id:
            marker = f"{marker};ess_remote_id:{remote_id}"
        for punched_at in (check_in_at, check_out_at):
            if punched_at is None:
                continue
            try:
                self._punches.upsert(
                    ctx,
                    company_id=company_id,
                    branch_id=branch_id,
                    device_id=None,
                    device_code=_ESS_DEVICE_CODE,
                    employee_id=employee_id,
                    employee_code_raw=employee_code,
                    punched_at=punched_at,
                    attendance_date=attendance_date,
                    notes=marker,
                )
            except Exception as exc:
                logger.warning(
                    "ESS punch upsert failed code=%s date=%s: %s",
                    employee_code,
                    attendance_date,
                    exc,
                )

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict[str, int]:
        stats = {
            "fetched": len(rows),
            "upserted": 0,
            "created": 0,
            "updated": 0,
            "skipped": 0,
            "skipped_non_app": 0,
            "duplicates_merged": 0,
            "punches": 0,
        }
        max_remote_updated: datetime | None = None

        for raw in rows:
            # Advance watermark from every remote row (including biometric we ignore).
            remote_updated = _parse_dt(raw.get("updated_at") if isinstance(raw, dict) else None)
            if isinstance(remote_updated, datetime):
                if max_remote_updated is None or remote_updated > max_remote_updated:
                    max_remote_updated = remote_updated

            if isinstance(raw, dict) and not is_ess_app_or_wfh_row(raw):
                stats["skipped_non_app"] += 1
                stats["skipped"] += 1
                continue

            mapped = map_attendance_row(raw)
            if mapped is None:
                stats["skipped"] += 1
                continue

            emp = self._employees.resolve_by_machine_code(
                ctx, ctx.company_id, mapped["employee_code"]
            )
            if emp is None:
                logger.info(
                    "ESS attendance skip unknown employee_code=%s", mapped["employee_code"]
                )
                stats["skipped"] += 1
                continue

            emp_company_id = getattr(emp, "company_id", None) or ctx.company_id
            emp_branch_id = getattr(emp, "branch_id", None) or ctx.branch_id
            if emp_company_id is None or emp_branch_id is None:
                stats["skipped"] += 1
                continue

            # Merge by employee code → employee_id + date across companies.
            # Biometric often lands under device company; ESS under employment company.
            day_rows = self._attendance.list_for_employee_date(
                ctx,
                employee_id=emp.id,
                attendance_date=mapped["attendance_date"],
            )
            existing = pick_canonical_attendance(
                day_rows, preferred_company_id=emp_company_id
            )
            if existing is None:
                # Soft-deleted rows still hold uk_hr_att_emp_date — revive instead of insert.
                deleted_rows = self._attendance.list_for_employee_date(
                    ctx,
                    employee_id=emp.id,
                    attendance_date=mapped["attendance_date"],
                    include_deleted=True,
                )
                existing = pick_canonical_attendance(
                    [r for r in deleted_rows if bool(getattr(r, "is_deleted", False))],
                    preferred_company_id=emp_company_id,
                )

            if existing is not None and getattr(existing, "status", None) == AttendanceRecordStatus.LOCKED.value:
                stats["skipped"] += 1
                continue

            company_id = getattr(existing, "company_id", None) or emp_company_id
            branch_id = getattr(existing, "branch_id", None) or emp_branch_id

            # Prefer complete local punch times when remote payload is partial
            # (e.g. remote check_out null while local biometric already has out).
            check_in = mapped["check_in_at"] or (
                getattr(existing, "check_in_at", None) if existing else None
            )
            check_out = mapped["check_out_at"] or (
                getattr(existing, "check_out_at", None) if existing else None
            )
            status = mapped["attendance_status"]
            local_status = (
                str(getattr(existing, "attendance_status", "") or "") if existing else ""
            )
            local_has_punch = bool(
                existing
                and (getattr(existing, "check_in_at", None) or getattr(existing, "check_out_at", None))
            )
            # Never downgrade a punched / present biometric day to ESS absent/miss.
            if existing is not None and status in {"miss_punch", "absent"}:
                if check_in and check_out:
                    status = local_status or "present"
                    if status in {"miss_punch", "absent"}:
                        status = "present"
                elif local_has_punch or local_status not in {"", "absent", "week_off", "miss_punch"}:
                    status = local_status or "present"

            # Stale ESS payload: still merge ess_remote_id onto the day, skip status overwrite.
            stale_remote = False
            if (
                existing is not None
                and not bool(getattr(existing, "is_deleted", False))
                and isinstance(remote_updated, datetime)
                and getattr(existing, "updated_at", None) is not None
            ):
                local_updated = existing.updated_at
                if local_updated.tzinfo is None:
                    local_updated = local_updated.replace(tzinfo=timezone.utc)
                if local_updated > remote_updated:
                    stale_remote = True

            keep_source = None
            if existing is not None:
                prior_source = str(getattr(existing, "source", "") or "")
                if prior_source == "biometric" or local_has_punch:
                    keep_source = prior_source or "biometric"

            fields: dict[str, Any] = {
                "shift_id": getattr(existing, "shift_id", None) if existing else None,
            }
            if not stale_remote:
                fields["attendance_status"] = status
                fields["source"] = keep_source or mapped["source"]
                if mapped["total_hours"] is not None or not local_has_punch:
                    fields["total_hours"] = mapped["total_hours"]
                if check_in is not None:
                    fields["check_in_at"] = check_in
                if check_out is not None:
                    fields["check_out_at"] = check_out
            elif keep_source:
                fields["source"] = keep_source

            if mapped.get("remote_id"):
                note = f"ess_remote_id:{mapped['remote_id']}"
                prior = (getattr(existing, "notes", None) or "") if existing else ""
                if "ess_remote_id:" not in prior:
                    fields["notes"] = f"{prior} · {note}".strip(" ·") if prior else note

            if not stale_remote:
                applied = self._policy.apply_to_fields(
                    ctx,
                    company_id,
                    emp.id,
                    {
                        "check_in_at": fields.get("check_in_at")
                        or (getattr(existing, "check_in_at", None) if existing else None),
                        "check_out_at": fields.get("check_out_at")
                        or (getattr(existing, "check_out_at", None) if existing else None),
                        "total_hours": fields.get("total_hours"),
                        "attendance_status": fields.get("attendance_status"),
                        "shift_id": fields.get("shift_id"),
                    },
                )
                for key in (
                    "attendance_status",
                    "late_minutes",
                    "total_hours",
                    "check_in_at",
                    "check_out_at",
                ):
                    if key in applied and applied[key] is not None:
                        # Don't let policy turn a present biometric day into absent from ESS.
                        if (
                            key == "attendance_status"
                            and local_has_punch
                            and str(applied[key]) in {"absent", "miss_punch"}
                            and status not in {"absent", "miss_punch"}
                        ):
                            continue
                        fields[key] = applied[key]

            try:
                # Savepoint so one unique-violation / flush error does not abort the whole pull.
                with self._db.begin_nested():
                    if existing is not None and bool(getattr(existing, "is_deleted", False)):
                        existing.is_deleted = False
                        existing.deleted_at = None
                        existing.deleted_by = None
                        self._db.flush()

                    if existing is None:
                        create_fields = {k: v for k, v in fields.items() if v is not None}
                        self._attendance_svc.create(
                            ctx,
                            company_id=emp_company_id,
                            branch_id=emp_branch_id,
                            employee_id=emp.id,
                            attendance_date=mapped["attendance_date"],
                            status=AttendanceRecordStatus.RECORDED.value,
                            **create_fields,
                        )
                        company_id = emp_company_id
                        branch_id = emp_branch_id
                        stats["created"] += 1
                    else:
                        self._attendance.apply_update(ctx, existing, **fields)
                        stats["updated"] += 1
                        # Soft-delete sibling same-date rows (other company_id) so UI shows one day.
                        for sibling in day_rows:
                            if sibling.id == existing.id:
                                continue
                            if bool(getattr(sibling, "is_deleted", False)):
                                continue
                            if getattr(sibling, "status", None) == AttendanceRecordStatus.LOCKED.value:
                                continue
                            self._attendance.soft_delete_row(ctx, sibling)
                            stats["duplicates_merged"] += 1

                    # Always mirror ESS in/out into punch log (visible in Device punches + source).
                    before_punch_writes = stats["punches"]
                    self._upsert_ess_punches(
                        ctx,
                        company_id=company_id,
                        branch_id=branch_id,
                        employee_id=emp.id,
                        employee_code=mapped["employee_code"],
                        attendance_date=mapped["attendance_date"],
                        check_in_at=fields.get("check_in_at") or mapped["check_in_at"],
                        check_out_at=fields.get("check_out_at") or mapped["check_out_at"],
                        remote_id=mapped.get("remote_id"),
                    )
                    # Count remote punch timestamps we attempted (in/out present).
                    stats["punches"] = before_punch_writes + sum(
                        1
                        for t in (
                            fields.get("check_in_at") or mapped["check_in_at"],
                            fields.get("check_out_at") or mapped["check_out_at"],
                        )
                        if t is not None
                    )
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
