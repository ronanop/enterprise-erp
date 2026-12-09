"""Upsert remote ESS request rows (OD / WFH / corrections / compoff) into local HR."""

from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.ess.integration.employee_resolve import (
    EssEmployeeResolver,
    append_remote_marker,
)
from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models.attendance_correction import HrAttendanceCorrection
from modules.hr.models.compoff_request import HrCompoffRequest
from modules.hr.models.on_duty_request import HrOnDutyRequest
from modules.hr.models.wfh_request import HrWfhRequest
from modules.hr.repository.attendance_correction_repository import (
    AttendanceCorrectionRepository,
)
from modules.hr.repository.compoff_bio_repository import CompoffRequestRepository
from modules.hr.repository.on_duty_ot_repository import OnDutyRequestRepository
from modules.hr.repository.wfh_repository import WfhRequestRepository

logger = logging.getLogger(__name__)

_PORTIONS = {"first_half", "second_half", "full_day"}
_CORR_FIELDS = {"check_in", "check_out", "attendance_status"}
_REQ_STATUS = {
    "draft",
    "submitted",
    "manager_approved",
    "approved",
    "rejected",
    "cancelled",
    "pending",
}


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


def _norm_status(value: Any, *, default: str = "submitted") -> str:
    raw = str(value or default).strip().lower()
    aliases = {
        "pending": "submitted",
        "pending_approval": "submitted",
        "manager_pending": "submitted",
        "hr_approved": "approved",
        "cancel": "cancelled",
        "canceled": "cancelled",
    }
    raw = aliases.get(raw, raw)
    if raw in _REQ_STATUS:
        return "submitted" if raw == "pending" else raw
    return default


def _norm_portion(value: Any) -> str:
    raw = str(value or "full_day").strip().lower()
    return raw if raw in _PORTIONS else "full_day"


def _find_by_remote_marker(stmt_model, repo, ctx, company_id, employee_id, remote_id):
    if not remote_id:
        return None
    try:
        rid = UUID(str(remote_id))
        row = repo.get(ctx, rid)
        if row is not None and row.employee_id == employee_id:
            return row
    except ValueError:
        pass
    stmt = select(stmt_model).where(
        stmt_model.is_deleted.is_(False),
        stmt_model.company_id == company_id,
        stmt_model.employee_id == employee_id,
        stmt_model.reason.ilike(f"%ess_remote_id:{remote_id}%"),
    )
    stmt = repo.apply_hr_filter(stmt, stmt_model, ctx, branch_scoped=True)
    return repo.db.scalar(stmt)


def _should_skip_overwrite(existing_status: str, incoming_status: str) -> bool:
    return existing_status in {"approved", "rejected", "cancelled"} and incoming_status in {
        "draft",
        "submitted",
        "pending",
    }


class OnDutyUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = OnDutyRequestRepository(db)
        self._employees = EssEmployeeResolver(db)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict:
        stats = {"fetched": len(rows), "created": 0, "updated": 0, "skipped": 0, "upserted": 0}
        watermark: datetime | None = None
        for raw in rows:
            code = str(raw.get("employee_code") or "").strip().upper()
            duty_date = _parse_date(raw.get("duty_date"))
            if not code or duty_date is None:
                stats["skipped"] += 1
                continue
            remote_updated = _parse_dt(raw.get("updated_at"))
            if remote_updated and (watermark is None or remote_updated > watermark):
                watermark = remote_updated
            emp = self._employees.resolve(ctx, code)
            if emp is None:
                stats["skipped"] += 1
                continue
            company_id = emp.company_id
            branch_id = emp.branch_id
            if not company_id or not branch_id:
                stats["skipped"] += 1
                continue
            remote_id = str(raw.get("id") or "").strip() or None
            status = _norm_status(raw.get("status"))
            existing = _find_by_remote_marker(
                HrOnDutyRequest, self._repo, ctx, company_id, emp.id, remote_id
            )
            if existing is None:
                # natural key fallback
                stmt = select(HrOnDutyRequest).where(
                    HrOnDutyRequest.is_deleted.is_(False),
                    HrOnDutyRequest.company_id == company_id,
                    HrOnDutyRequest.employee_id == emp.id,
                    HrOnDutyRequest.duty_date == duty_date,
                    HrOnDutyRequest.status.notin_(("cancelled", "rejected")),
                )
                stmt = self._repo.apply_hr_filter(stmt, HrOnDutyRequest, ctx, branch_scoped=True)
                existing = self._db.scalar(stmt)

            fields = {
                "duty_date": duty_date,
                "end_date": _parse_date(raw.get("end_date")) or duty_date,
                "portion": _norm_portion(raw.get("portion")),
                "duty_location": (str(raw.get("duty_location")).strip() if raw.get("duty_location") else None),
                "purpose": (str(raw.get("purpose")).strip() if raw.get("purpose") else None),
                "reason": append_remote_marker(
                    str(raw.get("reason")).strip() if raw.get("reason") else None,
                    remote_id,
                ),
                "status": status,
            }
            try:
                if existing is None:
                    row_id = None
                    if remote_id:
                        try:
                            row_id = UUID(remote_id)
                        except ValueError:
                            row_id = None
                    from uuid import uuid4

                    row = HrOnDutyRequest(
                        id=row_id or uuid4(),
                        tenant_id=ctx.tenant_id,
                        company_id=company_id,
                        branch_id=branch_id,
                        employee_id=emp.id,
                        created_by=ctx.user_id,
                        updated_by=ctx.user_id,
                        **fields,
                    )
                    self._db.add(row)
                    self._db.flush()
                    stats["created"] += 1
                else:
                    if _should_skip_overwrite(existing.status, status):
                        stats["skipped"] += 1
                        continue
                    for k, v in fields.items():
                        setattr(existing, k, v)
                    existing.updated_at = datetime.now(timezone.utc)
                    existing.updated_by = ctx.user_id
                    existing.version = int(existing.version or 1) + 1
                    self._db.flush()
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning("ESS on-duty upsert failed code=%s: %s", code, exc)
                stats["skipped"] += 1
        if watermark is not None:
            stats["watermark"] = watermark.isoformat()
        return stats


class WfhUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = WfhRequestRepository(db)
        self._employees = EssEmployeeResolver(db)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict:
        stats = {"fetched": len(rows), "created": 0, "updated": 0, "skipped": 0, "upserted": 0}
        watermark: datetime | None = None
        for raw in rows:
            code = str(raw.get("employee_code") or "").strip().upper()
            wfh_date = _parse_date(raw.get("wfh_date") or raw.get("start_date"))
            if not code or wfh_date is None:
                stats["skipped"] += 1
                continue
            remote_updated = _parse_dt(raw.get("updated_at"))
            if remote_updated and (watermark is None or remote_updated > watermark):
                watermark = remote_updated
            emp = self._employees.resolve(ctx, code)
            if emp is None or not emp.company_id or not emp.branch_id:
                stats["skipped"] += 1
                continue
            remote_id = str(raw.get("id") or "").strip() or None
            status = _norm_status(raw.get("status"))
            existing = _find_by_remote_marker(
                HrWfhRequest, self._repo, ctx, emp.company_id, emp.id, remote_id
            )
            fields = {
                "wfh_date": wfh_date,
                "end_date": _parse_date(raw.get("end_date")) or wfh_date,
                "portion": _norm_portion(raw.get("portion")),
                "reason": append_remote_marker(
                    str(raw.get("reason")).strip() if raw.get("reason") else None,
                    remote_id,
                ),
                "status": status,
            }
            try:
                if existing is None:
                    self._repo.create(
                        ctx,
                        company_id=emp.company_id,
                        branch_id=emp.branch_id,
                        employee_id=emp.id,
                        **fields,
                    )
                    stats["created"] += 1
                else:
                    if _should_skip_overwrite(existing.status, status):
                        stats["skipped"] += 1
                        continue
                    self._repo.update(ctx, existing.id, **fields)
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning("ESS wfh upsert failed code=%s: %s", code, exc)
                stats["skipped"] += 1
        if watermark is not None:
            stats["watermark"] = watermark.isoformat()
        return stats


class CorrectionUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = AttendanceCorrectionRepository(db)
        self._employees = EssEmployeeResolver(db)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict:
        stats = {"fetched": len(rows), "created": 0, "updated": 0, "skipped": 0, "upserted": 0}
        watermark: datetime | None = None
        for raw in rows:
            code = str(raw.get("employee_code") or "").strip().upper()
            att_date = _parse_date(raw.get("attendance_date"))
            field_name = str(raw.get("field_name") or "").strip().lower()
            if field_name in {"checkin", "in"}:
                field_name = "check_in"
            if field_name in {"checkout", "out"}:
                field_name = "check_out"
            if not code or att_date is None or field_name not in _CORR_FIELDS:
                stats["skipped"] += 1
                continue
            remote_updated = _parse_dt(raw.get("updated_at"))
            if remote_updated and (watermark is None or remote_updated > watermark):
                watermark = remote_updated
            emp = self._employees.resolve(ctx, code)
            if emp is None or not emp.company_id or not emp.branch_id:
                stats["skipped"] += 1
                continue
            remote_id = str(raw.get("id") or "").strip() or None
            status = _norm_status(raw.get("status"))
            existing = _find_by_remote_marker(
                HrAttendanceCorrection, self._repo, ctx, emp.company_id, emp.id, remote_id
            )
            new_value = str(raw.get("new_value") or "").strip()
            if not new_value:
                # Regularization / miss-punch often omits concrete new_value.
                if field_name == "attendance_status":
                    new_value = "miss_punch"
                elif field_name == "check_in":
                    new_value = f"{att_date.isoformat()}T09:00:00+05:30"
                else:
                    new_value = f"{att_date.isoformat()}T18:00:00+05:30"
            fields = {
                "attendance_date": att_date,
                "field_name": field_name,
                "old_value": (
                    str(raw.get("old_value")).strip() if raw.get("old_value") is not None else None
                ),
                "new_value": new_value,
                "reason": append_remote_marker(
                    str(raw.get("reason")).strip() if raw.get("reason") else None,
                    remote_id,
                ),
                "status": status if status in {"draft", "submitted", "approved", "rejected"} else "submitted",
            }
            try:
                if existing is None:
                    # Bypass yearly max-3 service rule for ESS sync import.
                    self._repo.create(
                        ctx,
                        company_id=emp.company_id,
                        branch_id=emp.branch_id,
                        employee_id=emp.id,
                        **fields,
                    )
                    stats["created"] += 1
                else:
                    if _should_skip_overwrite(existing.status, fields["status"]):
                        stats["skipped"] += 1
                        continue
                    self._repo.update(ctx, existing.id, **fields)
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning("ESS correction upsert failed code=%s: %s", code, exc)
                stats["skipped"] += 1
        if watermark is not None:
            stats["watermark"] = watermark.isoformat()
        return stats


class CompoffUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = CompoffRequestRepository(db)
        self._employees = EssEmployeeResolver(db)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict:
        stats = {"fetched": len(rows), "created": 0, "updated": 0, "skipped": 0, "upserted": 0}
        watermark: datetime | None = None
        for raw in rows:
            code = str(raw.get("employee_code") or "").strip().upper()
            earned = _parse_date(raw.get("earned_date"))
            if not code or earned is None:
                stats["skipped"] += 1
                continue
            remote_updated = _parse_dt(raw.get("updated_at"))
            if remote_updated and (watermark is None or remote_updated > watermark):
                watermark = remote_updated
            emp = self._employees.resolve(ctx, code)
            if emp is None or not emp.company_id or not emp.branch_id:
                stats["skipped"] += 1
                continue
            remote_id = str(raw.get("id") or "").strip() or None
            status = _norm_status(raw.get("status"))
            existing = _find_by_remote_marker(
                HrCompoffRequest, self._repo, ctx, emp.company_id, emp.id, remote_id
            )
            try:
                hours = Decimal(str(raw.get("extra_hours") or "8"))
            except Exception:
                hours = Decimal("8")
            try:
                days = Decimal(str(raw.get("requested_days") or "1"))
            except Exception:
                days = Decimal("1")
            if hours <= 0:
                hours = Decimal("8")
            if days <= 0:
                days = Decimal("1")
            fields = {
                "earned_date": earned,
                "extra_hours": hours,
                "requested_days": days,
                "reason": append_remote_marker(
                    str(raw.get("reason")).strip() if raw.get("reason") else None,
                    remote_id,
                ),
                "status": status,
            }
            try:
                if existing is None:
                    self._repo.create(
                        ctx,
                        company_id=emp.company_id,
                        branch_id=emp.branch_id,
                        employee_id=emp.id,
                        **fields,
                    )
                    stats["created"] += 1
                else:
                    if _should_skip_overwrite(existing.status, status):
                        stats["skipped"] += 1
                        continue
                    self._repo.update(ctx, existing.id, **fields)
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning("ESS compoff upsert failed code=%s: %s", code, exc)
                stats["skipped"] += 1
        if watermark is not None:
            stats["watermark"] = watermark.isoformat()
        return stats
