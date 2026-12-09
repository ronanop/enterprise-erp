"""CRM sales target repository."""

from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.crm.models.sales_target import CrmSalesTarget
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.foundation.domain.value_objects import TenantContext


class SalesTargetRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmSalesTarget | None:
        stmt = select(CrmSalesTarget).where(
            CrmSalesTarget.id == row_id,
            CrmSalesTarget.is_deleted.is_(False),
        )
        stmt = self.apply_crm_filter(stmt, CrmSalesTarget, ctx, branch_scoped=False)
        return self.db.scalar(stmt)

    def list_targets(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        fiscal_year: int | None = None,
        quarter: str | None = None,
        employee_id: UUID | None = None,
    ) -> list[CrmSalesTarget]:
        stmt = select(CrmSalesTarget).where(CrmSalesTarget.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(CrmSalesTarget.company_id == company_id)
        if fiscal_year is not None:
            stmt = stmt.where(CrmSalesTarget.fiscal_year == fiscal_year)
        if quarter is not None:
            stmt = stmt.where(CrmSalesTarget.quarter == quarter)
        if employee_id is not None:
            stmt = stmt.where(CrmSalesTarget.employee_id == employee_id)
        stmt = self.apply_crm_filter(stmt, CrmSalesTarget, ctx, branch_scoped=False)
        stmt = stmt.order_by(
            CrmSalesTarget.fiscal_year.desc(),
            CrmSalesTarget.quarter.asc(),
            CrmSalesTarget.employee_id.asc(),
        )
        return list(self.db.scalars(stmt).all())

    def find_active(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        employee_id: UUID,
        fiscal_year: int,
        quarter: str,
    ) -> CrmSalesTarget | None:
        stmt = select(CrmSalesTarget).where(
            CrmSalesTarget.tenant_id == ctx.tenant_id,
            CrmSalesTarget.company_id == company_id,
            CrmSalesTarget.employee_id == employee_id,
            CrmSalesTarget.fiscal_year == fiscal_year,
            CrmSalesTarget.quarter == quarter,
            CrmSalesTarget.is_deleted.is_(False),
        )
        return self.db.scalar(stmt)

    def create(self, ctx: TenantContext, **fields) -> CrmSalesTarget:
        row = CrmSalesTarget(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row: CrmSalesTarget, **fields) -> CrmSalesTarget:
        for key, value in fields.items():
            if value is not None or key in {"notes"}:
                setattr(row, key, value)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row: CrmSalesTarget) -> None:
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()

    def upsert_amount(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID,
        employee_id: UUID,
        fiscal_year: int,
        quarter: str,
        target_amount: Decimal,
        notes: str | None = None,
    ) -> CrmSalesTarget:
        existing = self.find_active(
            ctx,
            company_id=company_id,
            employee_id=employee_id,
            fiscal_year=fiscal_year,
            quarter=quarter,
        )
        if existing is not None:
            return self.update(
                ctx,
                existing,
                target_amount=target_amount,
                notes=notes,
            )
        return self.create(
            ctx,
            company_id=company_id,
            employee_id=employee_id,
            fiscal_year=fiscal_year,
            quarter=quarter,
            target_amount=target_amount,
            notes=notes,
        )
