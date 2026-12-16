"""CRM CrmOvf / CrmOvfLine repositories."""

from uuid import UUID, uuid4

from sqlalchemy import true, select
from sqlalchemy.orm import Session

from modules.crm.models import CrmOvf, CrmOvfCustomerPo, CrmOvfExpense, CrmOvfLine, CrmOvfPayment
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.foundation.domain.org_data_scope import (
    apply_org_scope_filter,
    has_module_wide_data_access,
)
from modules.foundation.domain.value_objects import TenantContext

PROCUREMENT_MODULE_KEY = "procurement"


def _apply_procurement_ovf_scope(stmt, model, ctx: TenantContext):
    stmt = CrmScopedRepository.apply_tenant_filter(stmt, model, ctx)
    return apply_org_scope_filter(
        stmt, model, ctx, module_key=PROCUREMENT_MODULE_KEY, branch_scoped=True
    )


class OvfRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID, *, branch_scoped: bool = True) -> CrmOvf | None:
        stmt = select(CrmOvf).where(CrmOvf.id == row_id, CrmOvf.is_deleted.is_(False))
        if has_module_wide_data_access(ctx, PROCUREMENT_MODULE_KEY):
            stmt = _apply_procurement_ovf_scope(stmt, CrmOvf, ctx)
        else:
            stmt = self.apply_crm_filter(stmt, CrmOvf, ctx, branch_scoped=branch_scoped)
        row = self.db.scalar(stmt)
        if row is None:
            row = self.my_jobs_tenant_row(CrmOvf, row_id, ctx)
        return row

    def list_ovfs(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        opportunity_id: UUID | None = None,
        opportunity_ids: list[UUID] | None = None,
        created_by: UUID | None = None,
    ):
        stmt = select(CrmOvf).where(
            (CrmOvf.company_id == company_id if company_id is not None else true()),
            CrmOvf.is_deleted.is_(False),
        )
        if opportunity_id is not None:
            stmt = stmt.where(CrmOvf.opportunity_id == opportunity_id)
        if opportunity_ids is not None:
            if not opportunity_ids:
                return []
            stmt = stmt.where(CrmOvf.opportunity_id.in_(opportunity_ids))
        if created_by is not None:
            stmt = stmt.where(CrmOvf.created_by == created_by)
        stmt = self.apply_crm_filter(stmt, CrmOvf, ctx, branch_scoped=True)
        stmt = stmt.order_by(CrmOvf.created_at.desc())
        return list(self.db.scalars(stmt).all())

    def list_shared_to_scm(self, ctx: TenantContext, company_id: UUID | None) -> list[CrmOvf]:
        """OVFs Finance/Sales shared to SCM (approved commercial lock)."""
        stmt = select(CrmOvf).where(
            CrmOvf.is_deleted.is_(False),
            CrmOvf.shared_to_scm.is_(True),
            CrmOvf.blueprint_state.in_(("shared_scm", "deal_won")),
        )
        if company_id is not None:
            stmt = stmt.where((CrmOvf.company_id == company_id if company_id is not None else true()))
        stmt = _apply_procurement_ovf_scope(stmt, CrmOvf, ctx)
        stmt = stmt.order_by(CrmOvf.updated_at.desc())
        return list(self.db.scalars(stmt).all())

    def list_for_procurement_timeline(
        self, ctx: TenantContext, company_id: UUID | None
    ) -> list[CrmOvf]:
        """OVFs in procurement (shared to SCM or completed)."""
        stmt = select(CrmOvf).where(
            CrmOvf.is_deleted.is_(False),
            CrmOvf.shared_to_scm.is_(True),
        )
        if company_id is not None:
            stmt = stmt.where((CrmOvf.company_id == company_id if company_id is not None else true()))
        stmt = _apply_procurement_ovf_scope(stmt, CrmOvf, ctx)
        stmt = stmt.order_by(CrmOvf.updated_at.desc())
        return list(self.db.scalars(stmt).all())

    def list_by_ids(self, ctx: TenantContext, row_ids: list[UUID]) -> list[CrmOvf]:
        if not row_ids:
            return []
        stmt = select(CrmOvf).where(CrmOvf.id.in_(row_ids), CrmOvf.is_deleted.is_(False))
        if has_module_wide_data_access(ctx, PROCUREMENT_MODULE_KEY):
            stmt = _apply_procurement_ovf_scope(stmt, CrmOvf, ctx)
        else:
            stmt = self.apply_crm_filter(stmt, CrmOvf, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmOvf:
        row = CrmOvf(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmOvf | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row_id: UUID) -> bool:
        row = self.get(ctx, row_id)
        if row is None:
            return False
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        self.db.flush()
        return True


class OvfLineRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmOvfLine | None:
        stmt = select(CrmOvfLine).where(CrmOvfLine.id == row_id, CrmOvfLine.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmOvfLine, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_for_ovf(self, ctx: TenantContext, ovf_id: UUID):
        stmt = select(CrmOvfLine).where(
            CrmOvfLine.ovf_id == ovf_id,
            CrmOvfLine.is_deleted.is_(False),
        ).order_by(
            CrmOvfLine.side,
            CrmOvfLine.line_no,
            CrmOvfLine.created_at,
            CrmOvfLine.id,
        )
        stmt = self.apply_crm_filter(stmt, CrmOvfLine, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def list_for_ovf_ids(self, ctx: TenantContext, ovf_ids: list[UUID]):
        """One query for SCM queue line totals (no per-OVF round trips)."""
        if not ovf_ids:
            return []
        stmt = select(CrmOvfLine).where(
            CrmOvfLine.ovf_id.in_(ovf_ids),
            CrmOvfLine.is_deleted.is_(False),
        ).order_by(
            CrmOvfLine.ovf_id,
            CrmOvfLine.side,
            CrmOvfLine.line_no,
            CrmOvfLine.created_at,
            CrmOvfLine.id,
        )
        stmt = self.apply_crm_filter(stmt, CrmOvfLine, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmOvfLine:
        row = CrmOvfLine(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmOvfLine | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row: CrmOvfLine) -> None:
        now = utcnow()
        row.is_deleted = True
        row.deleted_at = now
        row.deleted_by = ctx.user_id
        row.updated_at = now
        row.updated_by = ctx.user_id
        self.db.flush()


class _OvfChildRepository(CrmScopedRepository):
    """Payments / expenses hang off an OVF the caller has already resolved."""

    model: type

    def get(self, ctx: TenantContext, row_id: UUID):
        stmt = select(self.model).where(self.model.id == row_id, self.model.is_deleted.is_(False))
        stmt = self.apply_tenant_filter(stmt, self.model, ctx)
        return self.db.scalar(stmt)

    def list_for_ovf(self, ctx: TenantContext, ovf_id: UUID) -> list:
        stmt = select(self.model).where(self.model.ovf_id == ovf_id, self.model.is_deleted.is_(False))
        stmt = self.apply_tenant_filter(stmt, self.model, ctx)
        return list(self.db.scalars(stmt.order_by(self.model.created_at)).all())

    def create(self, ctx: TenantContext, **fields):
        row = self.model(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row, **fields):
        for k, v in fields.items():
            setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row

    def soft_delete(self, ctx: TenantContext, row) -> None:
        now = utcnow()
        row.is_deleted = True
        row.deleted_at = now
        row.deleted_by = ctx.user_id
        row.updated_at = now
        row.updated_by = ctx.user_id
        self.db.flush()


class OvfPaymentRepository(_OvfChildRepository):
    model = CrmOvfPayment


class OvfExpenseRepository(_OvfChildRepository):
    model = CrmOvfExpense


class OvfCustomerPoRepository(_OvfChildRepository):
    """Customer PO + ship-to rows under one OVF (ordered by ``seq``)."""

    model = CrmOvfCustomerPo

    def list_for_ovf(self, ctx: TenantContext, ovf_id: UUID) -> list[CrmOvfCustomerPo]:
        stmt = select(CrmOvfCustomerPo).where(
            CrmOvfCustomerPo.ovf_id == ovf_id,
            CrmOvfCustomerPo.is_deleted.is_(False),
        )
        stmt = self.apply_tenant_filter(stmt, CrmOvfCustomerPo, ctx)
        return list(self.db.scalars(stmt.order_by(CrmOvfCustomerPo.seq, CrmOvfCustomerPo.created_at)).all())

    def list_for_ovf_ids(self, ctx: TenantContext, ovf_ids: list[UUID]) -> list[CrmOvfCustomerPo]:
        if not ovf_ids:
            return []
        stmt = select(CrmOvfCustomerPo).where(
            CrmOvfCustomerPo.ovf_id.in_(ovf_ids),
            CrmOvfCustomerPo.is_deleted.is_(False),
        )
        stmt = self.apply_tenant_filter(stmt, CrmOvfCustomerPo, ctx)
        return list(self.db.scalars(stmt.order_by(CrmOvfCustomerPo.ovf_id, CrmOvfCustomerPo.seq)).all())
