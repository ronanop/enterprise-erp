"""Admin-only CRM sales target + Target/Achieved/Pipeline/Committed comparison.

FY calendar: April–March (India ERP default).
  Q1 = Apr–Jun, Q2 = Jul–Sep, Q3 = Oct–Dec, Q4 = Jan–Mar (of FY end year).

Achieved = green path (OVF shared to SCM), not orange quote-accepted Deal Won.
Lost/cancelled opportunities subtract when status is lost.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import (
    ConflictException,
    ForbiddenException,
    NotFoundException,
    ValidationException,
)
from modules.crm.models import CrmLead, CrmOpportunity, CrmOvf
from modules.crm.models.sales_target import CrmSalesTarget
from modules.crm.repository.sales_target_repository import SalesTargetRepository
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.models.employee import MasterEmployee
from modules.master_data.repository.employee_repository import EmployeeRepository

_QUARTERS = ("Q1", "Q2", "Q3", "Q4")


def current_fiscal_year(today: date | None = None) -> int:
    """Apr–Mar FY labeled by the calendar year of the FY end (Jan–Mar).

    Example: 15 May 2025 → FY2026; 10 Feb 2026 → FY2026.
    """
    d = today or date.today()
    return d.year + 1 if d.month >= 4 else d.year


def quarter_date_bounds(fiscal_year: int, quarter: str) -> tuple[datetime, datetime]:
    """Return inclusive UTC datetime window for a fiscal quarter."""
    # FY label = calendar year of FY end (Jan–Mar). Example FY2026 = Apr 2025–Mar 2026.
    q = quarter.upper()
    if q == "Q1":
        start = date(fiscal_year - 1, 4, 1)
        end = date(fiscal_year - 1, 6, 30)
    elif q == "Q2":
        start = date(fiscal_year - 1, 7, 1)
        end = date(fiscal_year - 1, 9, 30)
    elif q == "Q3":
        start = date(fiscal_year - 1, 10, 1)
        end = date(fiscal_year - 1, 12, 31)
    elif q == "Q4":
        start = date(fiscal_year, 1, 1)
        end = date(fiscal_year, 3, 31)
    else:
        raise ValidationException("quarter must be Q1, Q2, Q3, or Q4")
    return (
        datetime(start.year, start.month, start.day, tzinfo=timezone.utc),
        datetime(end.year, end.month, end.day, 23, 59, 59, tzinfo=timezone.utc),
    )


class SalesTargetService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = SalesTargetRepository(db)
        self._scope = CrmScopeValidator(db)
        self._admin = CrmModuleAdminService(db)
        self._employees = EmployeeRepository(db)

    def _ensure_admin(self, ctx: TenantContext) -> None:
        if not self._admin.is_admin(ctx):
            raise ForbiddenException("Sales targets are visible to CRM admins only")

    def _validate_quarter(self, quarter: str) -> str:
        q = (quarter or "").strip().upper()
        if q not in _QUARTERS:
            raise ValidationException("quarter must be Q1, Q2, Q3, or Q4")
        return q

    def _require_sales_employee(self, ctx: TenantContext, employee_id: UUID) -> MasterEmployee:
        emp = self._db.get(MasterEmployee, employee_id)
        if emp is None or emp.tenant_id != ctx.tenant_id or emp.is_deleted:
            raise NotFoundException("Employee not found")
        # Soft ISR exclusion: people_role / designation containing ISR.
        role_bits = " ".join(
            str(getattr(emp, key, "") or "")
            for key in ("people_role", "designation", "job_title", "employee_type")
        ).lower()
        if "isr" in role_bits.split() or role_bits.strip() == "isr":
            raise ConflictException("Sales targets are for sales persons only (ISR excluded)")
        return emp

    def list(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        fiscal_year: int | None = None,
        quarter: str | None = None,
    ) -> list[dict]:
        self._ensure_admin(ctx)
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        q = self._validate_quarter(quarter) if quarter else None
        rows = self._repo.list_targets(ctx, cid, fiscal_year=fiscal_year, quarter=q)
        return [self._payload(ctx, row) for row in rows]

    def get(self, ctx: TenantContext, target_id: UUID) -> dict:
        self._ensure_admin(ctx)
        row = self._repo.get(ctx, target_id)
        if row is None:
            raise NotFoundException("Sales target not found")
        return self._payload(ctx, row)

    def upsert(
        self,
        ctx: TenantContext,
        *,
        employee_id: UUID,
        fiscal_year: int,
        quarter: str,
        target_amount: Decimal,
        notes: str | None = None,
        company_id: UUID | None = None,
    ) -> dict:
        self._ensure_admin(ctx)
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._require_sales_employee(ctx, employee_id)
        q = self._validate_quarter(quarter)
        if int(fiscal_year) < 2000 or int(fiscal_year) > 2100:
            raise ValidationException("fiscal_year out of range")
        amount = Decimal(str(target_amount or 0))
        if amount < 0:
            raise ValidationException("target_amount cannot be negative")
        row = self._repo.upsert_amount(
            ctx,
            company_id=cid,
            employee_id=employee_id,
            fiscal_year=int(fiscal_year),
            quarter=q,
            target_amount=amount,
            notes=(notes or "").strip() or None,
        )
        return self._payload(ctx, row)

    def delete(self, ctx: TenantContext, target_id: UUID) -> None:
        self._ensure_admin(ctx)
        row = self._repo.get(ctx, target_id)
        if row is None:
            raise NotFoundException("Sales target not found")
        self._repo.soft_delete(ctx, row)

    def bulk_upsert(
        self,
        ctx: TenantContext,
        items: list[dict],
        *,
        company_id: UUID | None = None,
    ) -> list[dict]:
        self._ensure_admin(ctx)
        out: list[dict] = []
        for item in items:
            out.append(
                self.upsert(
                    ctx,
                    employee_id=item["employee_id"],
                    fiscal_year=int(item["fiscal_year"]),
                    quarter=str(item["quarter"]),
                    target_amount=Decimal(str(item.get("target_amount") or 0)),
                    notes=item.get("notes"),
                    company_id=company_id,
                )
            )
        return out

    def comparison(
        self,
        ctx: TenantContext,
        *,
        fiscal_year: int,
        quarter: str,
        company_id: UUID | None = None,
    ) -> list[dict]:
        """Target | Achieved | Pipeline | Committed per sales employee."""
        self._ensure_admin(ctx)
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        q = self._validate_quarter(quarter)
        fy = int(fiscal_year)
        start, end = quarter_date_bounds(fy, q)

        targets = self._repo.list_targets(ctx, cid, fiscal_year=fy, quarter=q)
        by_emp = {row.employee_id: row for row in targets}

        # Collect owners that have targets or open pipeline in period.
        emp_ids = set(by_emp.keys())
        opps = list(
            self._db.scalars(
                select(CrmOpportunity).where(
                    CrmOpportunity.company_id == cid,
                    CrmOpportunity.is_deleted.is_(False),
                    CrmOpportunity.tenant_id == ctx.tenant_id,
                )
            ).all()
        )
        for opp in opps:
            if opp.owner_employee_id:
                emp_ids.add(opp.owner_employee_id)

        rows: list[dict] = []
        for emp_id in sorted(emp_ids, key=str):
            emp = self._employees.get_by_id(ctx, emp_id)
            if emp is None:
                continue
            target_row = by_emp.get(emp_id)
            target_amount = Decimal(str(target_row.target_amount)) if target_row else Decimal("0")

            achieved = Decimal("0")
            pipeline = Decimal("0")
            committed = Decimal("0")

            for opp in opps:
                if opp.owner_employee_id != emp_id:
                    continue
                status = (opp.status or "").lower()
                if status == "open":
                    pipeline += Decimal(str(opp.forecast_amount or opp.expected_revenue or 0))
                committed += Decimal(str(getattr(opp, "committed_amount", None) or 0))

            # Green achievement: OVF shared to SCM in the quarter window.
            ovfs = list(
                self._db.scalars(
                    select(CrmOvf).where(
                        CrmOvf.company_id == cid,
                        CrmOvf.is_deleted.is_(False),
                        CrmOvf.tenant_id == ctx.tenant_id,
                        CrmOvf.shared_to_scm.is_(True),
                    )
                ).all()
            )
            for ovf in ovfs:
                shared_at = getattr(ovf, "shared_to_scm_at", None) or getattr(
                    ovf, "updated_at", None
                )
                if shared_at is not None:
                    if shared_at.tzinfo is None:
                        shared_at = shared_at.replace(tzinfo=timezone.utc)
                    if shared_at < start or shared_at > end:
                        continue
                # Match owner via opportunity
                opp = next((o for o in opps if o.id == ovf.opportunity_id), None)
                if opp is None or opp.owner_employee_id != emp_id:
                    continue
                if (opp.status or "").lower() == "lost":
                    continue
                amount = getattr(ovf, "deal_won_amount", None) or getattr(
                    ovf, "total_margin_amount", None
                )
                achieved += Decimal(str(amount or 0))

            # Subtract lost deals that were previously counted: if opp lost in window,
            # reduce achieved by deal_won_amount when present.
            for opp in opps:
                if opp.owner_employee_id != emp_id:
                    continue
                if (opp.status or "").lower() != "lost":
                    continue
                lost_at = getattr(opp, "lost_at", None) or getattr(opp, "updated_at", None)
                if lost_at is not None:
                    if lost_at.tzinfo is None:
                        lost_at = lost_at.replace(tzinfo=timezone.utc)
                    if lost_at < start or lost_at > end:
                        continue
                amount = getattr(opp, "deal_won_amount", None) or getattr(
                    opp, "expected_revenue", None
                )
                achieved -= Decimal(str(amount or 0))

            if achieved < 0:
                achieved = Decimal("0")

            # Lead committed fallback
            leads = list(
                self._db.scalars(
                    select(CrmLead).where(
                        CrmLead.company_id == cid,
                        CrmLead.is_deleted.is_(False),
                        CrmLead.owner_employee_id == emp_id,
                        CrmLead.converted_opportunity_id.is_(None),
                    )
                ).all()
            )
            for lead in leads:
                committed += Decimal(str(getattr(lead, "committed_amount", None) or 0))

            name = (
                " ".join(part for part in [emp.first_name, emp.last_name] if part).strip()
                or emp.employee_code
            )

            rows.append(
                {
                    "employee_id": emp_id,
                    "employee_name": name,
                    "employee_code": emp.employee_code,
                    "fiscal_year": fy,
                    "quarter": q,
                    "target_amount": target_amount,
                    "achieved_amount": achieved,
                    "pipeline_amount": pipeline,
                    "committed_amount": committed,
                    "target_id": target_row.id if target_row else None,
                }
            )
        return rows

    def _payload(self, ctx: TenantContext, row: CrmSalesTarget) -> dict:
        emp = self._employees.get_by_id(ctx, row.employee_id)
        name = None
        code = None
        if emp is not None:
            name = (
                " ".join(part for part in [emp.first_name, emp.last_name] if part).strip()
                or emp.employee_code
            )
            code = emp.employee_code
        return {
            "id": row.id,
            "employee_id": row.employee_id,
            "employee_name": name,
            "employee_code": code,
            "fiscal_year": row.fiscal_year,
            "quarter": row.quarter,
            "target_amount": row.target_amount,
            "notes": row.notes,
            "company_id": row.company_id,
            "version": row.version,
            "updated_at": row.updated_at,
            "created_at": row.created_at,
        }
