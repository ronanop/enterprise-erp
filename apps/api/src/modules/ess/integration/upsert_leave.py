"""Upsert remote leave-request rows into local hr_leave_request."""

from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import HrLeaveRequest
from modules.hr.repository.leave_request_repository import LeaveRequestRepository
from modules.hr.repository.leave_type_repository import LeaveTypeRepository
from modules.master_data.service.employee_service import EmployeeService

logger = logging.getLogger(__name__)

_VALID_STATUS = {
    "draft",
    "submitted",
    "manager_approved",
    "approved",
    "rejected",
    "cancelled",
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


def _parse_days(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        d = Decimal(str(value))
    except Exception:
        return None
    return d if d > 0 else None


def _norm_status(value: Any) -> str:
    raw = str(value or "submitted").strip().lower()
    aliases = {
        "pending": "submitted",
        "pending_approval": "submitted",
        "manager_pending": "submitted",
        "hr_approved": "approved",
        "cancel": "cancelled",
        "canceled": "cancelled",
    }
    raw = aliases.get(raw, raw)
    if raw in _VALID_STATUS:
        return raw
    return "submitted"


def map_leave_row(row: dict[str, Any]) -> dict[str, Any] | None:
    code = str(row.get("employee_code") or "").strip()
    start = _parse_date(row.get("start_date"))
    end = _parse_date(row.get("end_date")) or start
    if not code or start is None or end is None:
        return None
    if end < start:
        end = start
    days = _parse_days(row.get("days_count"))
    if days is None:
        days = Decimal(str((end - start).days + 1))
    doc = str(row.get("document_number") or "").strip() or None
    return {
        "employee_code": code,
        "document_number": doc,
        "start_date": start,
        "end_date": end,
        "days_count": days,
        "status": _norm_status(row.get("status")),
        "reason": (str(row.get("reason")).strip() if row.get("reason") is not None else None),
        "remote_updated_at": _parse_dt(row.get("updated_at")),
        "remote_id": str(row.get("id") or "").strip() or None,
        "leave_type_code": (
            str(row.get("leave_type_code") or row.get("leave_type") or "").strip().upper() or None
        ),
    }


class LeaveUpsertService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._employees = EmployeeService(db)
        self._repo = LeaveRequestRepository(db)
        self._types = LeaveTypeRepository(db)
        self._type_cache: dict[UUID, UUID | None] = {}
        self._placeholder_cache: dict[str, Any] = {}

    def _ensure_employee(self, ctx: TenantContext, employee_code: str):
        """Resolve Emp ID; create a minimal active placeholder when ESS code is new."""
        code = (employee_code or "").strip().upper()
        if not code:
            return None
        cached = self._placeholder_cache.get(code)
        if cached is not None:
            return cached

        emp = self._employees.resolve_by_machine_code(ctx, ctx.company_id, code)
        if emp is not None:
            self._placeholder_cache[code] = emp
            return emp

        from datetime import date as date_cls

        from modules.organization.models.branch import OrgBranch
        from modules.organization.models.company import OrgCompany
        from modules.organization.models.hierarchy import OrgDepartment

        # Prefer a company that already has leave types (Cache Digitech / DEMOCO first).
        companies = list(
            self._db.scalars(
                select(OrgCompany).where(
                    OrgCompany.tenant_id == ctx.tenant_id,
                    OrgCompany.is_deleted.is_(False),
                )
            ).all()
        )
        if not companies:
            logger.warning("ESS leave: no local company for placeholder employee %s", code)
            return None

        preferred = None
        for c in companies:
            ccode = str(getattr(c, "company_code", "") or "").upper()
            cname = str(getattr(c, "company_name", "") or "").lower()
            if ccode in {"DEMOCO", "CACHEDIGITECH"} or "digitech" in cname:
                preferred = c
                break
        company = preferred or companies[0]

        branch = self._db.scalar(
            select(OrgBranch)
            .where(
                OrgBranch.tenant_id == ctx.tenant_id,
                OrgBranch.company_id == company.id,
                OrgBranch.is_deleted.is_(False),
            )
            .order_by(OrgBranch.created_at.asc())
            .limit(1)
        )
        dept = self._db.scalar(
            select(OrgDepartment)
            .where(
                OrgDepartment.tenant_id == ctx.tenant_id,
                OrgDepartment.company_id == company.id,
                OrgDepartment.is_deleted.is_(False),
            )
            .order_by(OrgDepartment.created_at.asc())
            .limit(1)
        )
        if branch is None or dept is None:
            logger.warning(
                "ESS leave: missing branch/department for company=%s placeholder=%s",
                company.id,
                code,
            )
            return None

        try:
            created = self._employees.create_employee(
                ctx,
                company_id=company.id,
                branch_id=branch.id,
                department_id=dept.id,
                employee_code=code,
                first_name=code,
                last_name="ESS",
                email=f"{code.lower().replace(' ', '.')}@ess.local",
                mobile="0000000000",
                designation="ESS Import",
                date_of_joining=date_cls.today(),
                status="active",
                hire_source="directory_sync",
                bypass_onboarding=True,
                skip_department_validation=True,
            )
            logger.info(
                "ESS leave created placeholder employee code=%s id=%s company=%s",
                code,
                created.id,
                company.id,
            )
            self._placeholder_cache[code] = created
            return created
        except Exception as exc:
            logger.warning("ESS leave placeholder create failed code=%s: %s", code, exc)
            # Race: another worker may have created it.
            emp = self._employees.resolve_by_machine_code(ctx, company.id, code)
            if emp is not None:
                self._placeholder_cache[code] = emp
            return emp

    def _resolve_leave_type_id(
        self, ctx: TenantContext, company_id: UUID, preferred_code: str | None
    ) -> UUID | None:
        if company_id in self._type_cache and preferred_code is None:
            return self._type_cache[company_id]
        rows = self._types.list_rows(ctx, company_id)
        active = [r for r in rows if str(getattr(r, "status", "")).lower() == "active"]
        pool = active or rows
        if not pool:
            self._type_cache[company_id] = None
            return None
        if preferred_code:
            for r in pool:
                code = str(getattr(r, "leave_type_code", "") or "").strip().upper()
                if code == preferred_code:
                    return r.id
        for prefer in ("CL", "CASUAL", "SL", "EL"):
            for r in pool:
                code = str(getattr(r, "leave_type_code", "") or "").strip().upper()
                if code == prefer:
                    self._type_cache[company_id] = r.id
                    return r.id
        chosen = pool[0].id
        self._type_cache[company_id] = chosen
        return chosen

    def _find_existing(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        employee_id: UUID,
        mapped: dict[str, Any],
    ) -> HrLeaveRequest | None:
        remote_id = mapped.get("remote_id")
        if remote_id:
            try:
                rid = UUID(str(remote_id))
                row = self._repo.get(ctx, rid)
                if row is not None and row.employee_id == employee_id:
                    return row
            except ValueError:
                pass
            # Marker in reason
            stmt = select(HrLeaveRequest).where(
                HrLeaveRequest.is_deleted.is_(False),
                HrLeaveRequest.company_id == company_id,
                HrLeaveRequest.employee_id == employee_id,
                HrLeaveRequest.reason.ilike(f"%ess_remote_id:{remote_id}%"),
            )
            stmt = self._repo.apply_hr_filter(stmt, HrLeaveRequest, ctx, branch_scoped=True)
            found = self._db.scalar(stmt)
            if found is not None:
                return found

        doc = mapped.get("document_number")
        if doc:
            stmt = select(HrLeaveRequest).where(
                HrLeaveRequest.is_deleted.is_(False),
                HrLeaveRequest.company_id == company_id,
                HrLeaveRequest.document_number == doc,
            )
            stmt = self._repo.apply_hr_filter(stmt, HrLeaveRequest, ctx, branch_scoped=True)
            found = self._db.scalar(stmt)
            if found is not None:
                return found
            # Distinct ESS document numbers must stay distinct even when dates overlap.
            return None

        # Fallback only for remote rows without document_number / remote_id marker.
        stmt = select(HrLeaveRequest).where(
            HrLeaveRequest.is_deleted.is_(False),
            HrLeaveRequest.company_id == company_id,
            HrLeaveRequest.employee_id == employee_id,
            HrLeaveRequest.start_date == mapped["start_date"],
            HrLeaveRequest.end_date == mapped["end_date"],
            HrLeaveRequest.status.notin_(("cancelled", "rejected")),
        )
        stmt = self._repo.apply_hr_filter(stmt, HrLeaveRequest, ctx, branch_scoped=True)
        return self._db.scalar(stmt)

    def upsert_rows(self, ctx: TenantContext, rows: list[dict[str, Any]]) -> dict[str, int]:
        stats = {"fetched": len(rows), "upserted": 0, "created": 0, "updated": 0, "skipped": 0}
        max_remote_updated: datetime | None = None

        for raw in rows:
            mapped = map_leave_row(raw)
            if mapped is None:
                stats["skipped"] += 1
                continue
            remote_updated = mapped.get("remote_updated_at")
            if isinstance(remote_updated, datetime):
                if max_remote_updated is None or remote_updated > max_remote_updated:
                    max_remote_updated = remote_updated

            emp = self._ensure_employee(ctx, mapped["employee_code"])
            if emp is None:
                logger.info("ESS leave skip unknown employee_code=%s", mapped["employee_code"])
                stats["skipped"] += 1
                continue

            company_id = getattr(emp, "company_id", None) or ctx.company_id
            branch_id = getattr(emp, "branch_id", None) or ctx.branch_id
            if company_id is None or branch_id is None:
                stats["skipped"] += 1
                continue

            leave_type_id = self._resolve_leave_type_id(
                ctx, company_id, mapped.get("leave_type_code")
            )
            if leave_type_id is None:
                logger.warning(
                    "ESS leave skip: no leave type for company=%s code=%s",
                    company_id,
                    mapped["employee_code"],
                )
                stats["skipped"] += 1
                continue

            existing = self._find_existing(
                ctx, company_id=company_id, employee_id=emp.id, mapped=mapped
            )

            reason = mapped.get("reason") or ""
            if mapped.get("remote_id") and f"ess_remote_id:{mapped['remote_id']}" not in reason:
                marker = f"ess_remote_id:{mapped['remote_id']}"
                reason = f"{reason} · {marker}".strip(" ·") if reason else marker

            fields = {
                "leave_type_id": leave_type_id,
                "start_date": mapped["start_date"],
                "end_date": mapped["end_date"],
                "days_count": mapped["days_count"],
                "status": mapped["status"],
                "reason": reason or None,
            }

            try:
                if existing is None:
                    doc = (
                        mapped.get("document_number")
                        or f"ESS-{mapped.get('remote_id') or 'NEW'}"[:50]
                    )
                    # Ensure unique document_number within company
                    collision = self._db.scalar(
                        select(HrLeaveRequest).where(
                            HrLeaveRequest.is_deleted.is_(False),
                            HrLeaveRequest.company_id == company_id,
                            HrLeaveRequest.document_number == doc,
                        )
                    )
                    if collision is not None:
                        doc = f"{doc}-{str(mapped.get('remote_id') or emp.id)[:8]}"[:50]
                    self._repo.create(
                        ctx,
                        company_id=company_id,
                        branch_id=branch_id,
                        employee_id=emp.id,
                        document_number=doc,
                        **fields,
                    )
                    stats["created"] += 1
                else:
                    # Do not overwrite terminal local decisions with older remote drafts
                    if existing.status in {"approved", "rejected", "cancelled"} and fields[
                        "status"
                    ] in {"draft", "submitted"}:
                        stats["skipped"] += 1
                        continue
                    self._repo.update(ctx, existing.id, **fields)
                    stats["updated"] += 1
                stats["upserted"] += 1
            except Exception as exc:
                logger.warning(
                    "ESS leave upsert failed code=%s: %s",
                    mapped["employee_code"],
                    exc,
                )
                stats["skipped"] += 1

        if max_remote_updated is not None:
            stats["watermark"] = max_remote_updated.isoformat()  # type: ignore[assignment]
        return stats
