"""Recruitment RecBackgroundVerification repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.recruitment.models import RecBackgroundVerification
from modules.recruitment.repository.base import RecScopedRepository, utcnow


class BackgroundVerificationRepository(RecScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> RecBackgroundVerification | None:
        stmt = select(RecBackgroundVerification).where(
            RecBackgroundVerification.id == row_id, RecBackgroundVerification.is_deleted.is_(False)
        )
        stmt = self.apply_rec_filter(stmt, RecBackgroundVerification, ctx, branch_scoped=True)
        return self.db.scalar(stmt)

    def list_rows(self, ctx: TenantContext, company_id: UUID | None):
        stmt = select(RecBackgroundVerification).where(
            RecBackgroundVerification.is_deleted.is_(False)
        )
        if company_id is not None:
            stmt = stmt.where(RecBackgroundVerification.company_id == company_id)
        stmt = self.apply_rec_filter(stmt, RecBackgroundVerification, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> RecBackgroundVerification:
        row = RecBackgroundVerification(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(
        self, ctx: TenantContext, row_id: UUID, **fields
    ) -> RecBackgroundVerification | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        for k, v in fields.items():
            if v is not None:
                setattr(row, k, v)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        if hasattr(row, "version"):
            row.version = int(row.version or 1) + 1
        self.db.flush()
        return row
