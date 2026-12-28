"""CRM CrmCompany (sales account) repository."""

from uuid import UUID, uuid4

from sqlalchemy import or_, true, select
from sqlalchemy.orm import Session

from modules.crm.models import CrmCompany
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.crm.service.list_filters import apply_list_filters
from modules.foundation.domain.value_objects import TenantContext


def _escape_like(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class CompanyRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID, *, branch_scoped: bool = True) -> CrmCompany | None:
        stmt = select(CrmCompany).where(CrmCompany.id == row_id, CrmCompany.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmCompany, ctx, branch_scoped=branch_scoped)
        return self.db.scalar(stmt)

    def list_companies(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        *,
        account_ids: list[UUID] | None = None,
        q: str | None = None,
        filters: list | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        stmt = select(CrmCompany).where(
            (CrmCompany.company_id == company_id if company_id is not None else true()),
            CrmCompany.is_deleted.is_(False),
        )
        if account_ids is not None:
            if not account_ids:
                return []
            stmt = stmt.where(CrmCompany.id.in_(account_ids))
        needle = (q or "").strip()
        if needle:
            pattern = f"%{_escape_like(needle)}%"
            stmt = stmt.where(
                or_(
                    CrmCompany.customer_name.ilike(pattern, escape="\\"),
                    CrmCompany.customer_email.ilike(pattern, escape="\\"),
                    CrmCompany.phone.ilike(pattern, escape="\\"),
                    CrmCompany.account_number.ilike(pattern, escape="\\"),
                    CrmCompany.customer_id_ext.ilike(pattern, escape="\\"),
                )
            )
        stmt = apply_list_filters(stmt, CrmCompany, filters)
        stmt = self.apply_crm_filter(stmt, CrmCompany, ctx, branch_scoped=True)
        stmt = stmt.order_by(CrmCompany.created_at.desc())
        if offset is not None:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmCompany:
        row = CrmCompany(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmCompany | None:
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
