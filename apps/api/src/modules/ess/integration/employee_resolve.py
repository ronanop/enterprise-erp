"""Resolve or create local employees for ESS integration upserts."""

from __future__ import annotations

import logging
from datetime import date as date_cls
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.service.employee_service import EmployeeService
from modules.organization.models.branch import OrgBranch
from modules.organization.models.company import OrgCompany
from modules.organization.models.hierarchy import OrgDepartment

logger = logging.getLogger(__name__)


class EssEmployeeResolver:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._employees = EmployeeService(db)
        self._cache: dict[str, Any] = {}

    def resolve(self, ctx: TenantContext, employee_code: str):
        code = (employee_code or "").strip().upper()
        if not code:
            return None
        cached = self._cache.get(code)
        if cached is not None:
            return cached

        emp = self._employees.resolve_by_machine_code(ctx, ctx.company_id, code)
        if emp is not None:
            self._cache[code] = emp
            return emp

        companies = list(
            self._db.scalars(
                select(OrgCompany).where(
                    OrgCompany.tenant_id == ctx.tenant_id,
                    OrgCompany.is_deleted.is_(False),
                )
            ).all()
        )
        if not companies:
            return None

        preferred = None
        for c in companies:
            ccode = str(getattr(c, "company_code", "") or "").upper()
            cname = str(getattr(c, "company_name", "") or "").lower()
            if ccode in {"DEMOCO", "CACHEDIGITECH"} or "digitech" in cname:
                preferred = c
                break
        # Prefer company matching employee-code prefix when possible.
        for c in companies:
            prefix = str(getattr(c, "employee_code_prefix", "") or "").upper()
            ccode = str(getattr(c, "company_code", "") or "").upper()
            if prefix and code.startswith(prefix):
                preferred = c
                break
            if ccode == "ENT-001" and code.startswith("VPL"):
                preferred = c
                break
            if ccode == "CACHETECH" and code.startswith("CT"):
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
        if dept is None:
            # ENT-001 often reuses DEMOCO departments.
            democo = next(
                (
                    c
                    for c in companies
                    if str(getattr(c, "company_code", "")).upper() == "DEMOCO"
                ),
                None,
            )
            if democo is not None:
                dept = self._db.scalar(
                    select(OrgDepartment)
                    .where(
                        OrgDepartment.company_id == democo.id,
                        OrgDepartment.is_deleted.is_(False),
                    )
                    .order_by(OrgDepartment.created_at.asc())
                    .limit(1)
                )
        if branch is None or dept is None:
            logger.warning(
                "ESS resolve: missing branch/dept for company=%s code=%s",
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
            self._cache[code] = created
            return created
        except Exception as exc:
            logger.warning("ESS placeholder create failed code=%s: %s", code, exc)
            emp = self._employees.resolve_by_machine_code(ctx, company.id, code)
            if emp is not None:
                self._cache[code] = emp
            return emp


def append_remote_marker(reason: str | None, remote_id: str | None) -> str | None:
    if not remote_id:
        return reason
    marker = f"ess_remote_id:{remote_id}"
    text = (reason or "").strip()
    if marker in text:
        return text or None
    return f"{text} · {marker}".strip(" ·") if text else marker


def extract_remote_id(reason: str | None) -> str | None:
    text = str(reason or "")
    token = "ess_remote_id:"
    if token not in text:
        return None
    start = text.find(token) + len(token)
    chunk = text[start:].strip()
    for sep in (" ", "·", "|", ";", ","):
        if sep in chunk:
            chunk = chunk.split(sep, 1)[0]
    chunk = chunk.strip()
    try:
        UUID(chunk)
        return chunk
    except Exception:
        return chunk or None
