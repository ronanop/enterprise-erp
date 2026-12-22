"""Payslip email send queue repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.payroll.models import PayPayslipSendBatch, PayPayslipSendItem
from modules.payroll.repository.base import PayScopedRepository, utcnow


class PayslipSendRepository(PayScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get_batch(self, ctx: TenantContext, row_id: UUID) -> PayPayslipSendBatch | None:
        stmt = select(PayPayslipSendBatch).where(
            PayPayslipSendBatch.id == row_id,
            PayPayslipSendBatch.is_deleted.is_(False),
        )
        stmt = self.apply_tenant_filter(stmt, PayPayslipSendBatch, ctx)
        return self.db.scalar(stmt)

    def get_batch_by_id(self, row_id: UUID) -> PayPayslipSendBatch | None:
        return self.db.scalar(
            select(PayPayslipSendBatch).where(
                PayPayslipSendBatch.id == row_id,
                PayPayslipSendBatch.is_deleted.is_(False),
            )
        )

    def list_batches_for_month(self, ctx: TenantContext, month_key: str) -> list[PayPayslipSendBatch]:
        stmt = (
            select(PayPayslipSendBatch)
            .where(
                PayPayslipSendBatch.is_deleted.is_(False),
                PayPayslipSendBatch.month_key == month_key,
            )
            .order_by(PayPayslipSendBatch.created_at.desc())
        )
        stmt = self.apply_tenant_filter(stmt, PayPayslipSendBatch, ctx)
        return list(self.db.scalars(stmt).all())

    def active_batches(self, ctx: TenantContext, month_key: str) -> list[PayPayslipSendBatch]:
        stmt = select(PayPayslipSendBatch).where(
            PayPayslipSendBatch.is_deleted.is_(False),
            PayPayslipSendBatch.month_key == month_key,
            PayPayslipSendBatch.status.in_(("queued", "running")),
        )
        stmt = self.apply_tenant_filter(stmt, PayPayslipSendBatch, ctx)
        return list(self.db.scalars(stmt).all())

    def drainable_batches(self) -> list[PayPayslipSendBatch]:
        stmt = (
            select(PayPayslipSendBatch)
            .where(
                PayPayslipSendBatch.is_deleted.is_(False),
                PayPayslipSendBatch.status.in_(("queued", "running")),
            )
            .order_by(PayPayslipSendBatch.created_at.asc())
        )
        return list(self.db.scalars(stmt).all())

    def create_batch(self, ctx: TenantContext, **fields) -> PayPayslipSendBatch:
        row = PayPayslipSendBatch(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def create_item(self, ctx: TenantContext, **fields) -> PayPayslipSendItem:
        row = PayPayslipSendItem(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def items_for_batch(self, batch_id: UUID) -> list[PayPayslipSendItem]:
        stmt = select(PayPayslipSendItem).where(
            PayPayslipSendItem.batch_id == batch_id,
            PayPayslipSendItem.is_deleted.is_(False),
        )
        return list(self.db.scalars(stmt).all())

    def latest_items_for_month(
        self,
        ctx: TenantContext,
        month_key: str,
        company_id: UUID | None = None,
    ) -> list[PayPayslipSendItem]:
        stmt = (
            select(PayPayslipSendItem)
            .where(
                PayPayslipSendItem.is_deleted.is_(False),
                PayPayslipSendItem.month_key == month_key,
            )
            .order_by(PayPayslipSendItem.created_at.desc())
        )
        if company_id is not None:
            stmt = stmt.where(PayPayslipSendItem.company_id == company_id)
        stmt = self.apply_pay_filter(stmt, PayPayslipSendItem, ctx, branch_scoped=False)
        return list(self.db.scalars(stmt).all())

    def touch(self, row) -> None:
        row.updated_at = utcnow()
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
