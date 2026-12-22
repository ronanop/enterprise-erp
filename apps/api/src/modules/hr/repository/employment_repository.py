"""HR HrEmployment repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.hr.models import HrEmployment
from modules.hr.repository.base import HrScopedRepository, utcnow


class EmploymentRepository(HrScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> HrEmployment | None:
        stmt = select(HrEmployment).where(HrEmployment.id == row_id, HrEmployment.is_deleted.is_(False))
        stmt = self.apply_hr_filter(stmt, HrEmployment, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_rows(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        offset: int | None = None,
        limit: int | None = None,
    ):
        stmt = select(HrEmployment).where(HrEmployment.is_deleted.is_(False))
        if company_id is not None:
            stmt = stmt.where(HrEmployment.company_id == company_id)
        stmt = self.apply_hr_filter(stmt, HrEmployment, ctx, branch_scoped=True)
        stmt = stmt.order_by(HrEmployment.id)
        if offset:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> HrEmployment:
        row = HrEmployment(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> HrEmployment | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None or k == "payroll_eligible":
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        self.db.flush()
        return row

    def get_by_employee_id(self, ctx: TenantContext, employee_id: UUID) -> HrEmployment | None:
        stmt = select(HrEmployment).where(
            HrEmployment.employee_id == employee_id,
            HrEmployment.is_deleted.is_(False),
            HrEmployment.tenant_id == ctx.tenant_id,
        )
        # Not branch-scoped: payroll/salary assign must resolve employment for any
        # entity the user can see (company filter still applied via module access).
        stmt = self.apply_hr_filter(stmt, HrEmployment, ctx, branch_scoped=False)
        stmt = stmt.order_by(HrEmployment.date_of_joining.desc())
        return self.db.scalars(stmt).first()
