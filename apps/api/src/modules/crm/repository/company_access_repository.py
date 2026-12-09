"""CRM company account access + access-request repository."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.crm.models import CrmCompanyAccess, CrmCompanyAccessRequest
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.foundation.domain.value_objects import TenantContext


class CompanyAccessRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get_grant(
        self,
        ctx: TenantContext,
        *,
        company_account_id: UUID,
        user_id: UUID,
        include_deleted: bool = False,
    ) -> CrmCompanyAccess | None:
        stmt = select(CrmCompanyAccess).where(
            CrmCompanyAccess.tenant_id == ctx.tenant_id,
            CrmCompanyAccess.company_account_id == company_account_id,
            CrmCompanyAccess.user_id == user_id,
        )
        if not include_deleted:
            stmt = stmt.where(CrmCompanyAccess.is_deleted.is_(False))
        return self.db.scalar(stmt)

    def list_grants_for_account(
        self, ctx: TenantContext, company_account_id: UUID
    ) -> list[CrmCompanyAccess]:
        stmt = (
            select(CrmCompanyAccess)
            .where(
                CrmCompanyAccess.tenant_id == ctx.tenant_id,
                CrmCompanyAccess.company_account_id == company_account_id,
                CrmCompanyAccess.is_deleted.is_(False),
            )
            .order_by(CrmCompanyAccess.granted_at.desc())
        )
        return list(self.db.scalars(stmt).all())

    def list_account_ids_for_user(self, ctx: TenantContext, user_id: UUID) -> list[UUID]:
        stmt = select(CrmCompanyAccess.company_account_id).where(
            CrmCompanyAccess.tenant_id == ctx.tenant_id,
            CrmCompanyAccess.user_id == user_id,
            CrmCompanyAccess.is_deleted.is_(False),
        )
        return list(self.db.scalars(stmt).all())

    def create_grant(self, ctx: TenantContext, **fields) -> CrmCompanyAccess:
        now = utcnow()
        row = CrmCompanyAccess(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_at=now,
            created_by=ctx.user_id,
            updated_at=now,
            updated_by=ctx.user_id,
            granted_at=fields.pop("granted_at", None) or now,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def revive_grant(
        self,
        ctx: TenantContext,
        row: CrmCompanyAccess,
        *,
        member_role: str | None,
        source: str,
        granted_by: UUID | None,
    ) -> CrmCompanyAccess:
        row.is_deleted = False
        row.deleted_at = None
        row.deleted_by = None
        row.member_role = member_role
        row.source = source
        row.granted_by = granted_by
        row.granted_at = utcnow()
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        self.db.flush()
        return row

    def soft_delete_grant(self, ctx: TenantContext, row: CrmCompanyAccess) -> None:
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        self.db.flush()

    def get_request(self, ctx: TenantContext, request_id: UUID) -> CrmCompanyAccessRequest | None:
        stmt = select(CrmCompanyAccessRequest).where(
            CrmCompanyAccessRequest.id == request_id,
            CrmCompanyAccessRequest.tenant_id == ctx.tenant_id,
            CrmCompanyAccessRequest.is_deleted.is_(False),
        )
        return self.db.scalar(stmt)

    def get_pending_request(
        self,
        ctx: TenantContext,
        *,
        company_account_id: UUID,
        requested_by: UUID,
    ) -> CrmCompanyAccessRequest | None:
        stmt = select(CrmCompanyAccessRequest).where(
            CrmCompanyAccessRequest.tenant_id == ctx.tenant_id,
            CrmCompanyAccessRequest.company_account_id == company_account_id,
            CrmCompanyAccessRequest.requested_by == requested_by,
            CrmCompanyAccessRequest.status == "pending",
            CrmCompanyAccessRequest.is_deleted.is_(False),
        )
        return self.db.scalar(stmt)

    def list_pending_requests_for_user_account(
        self,
        ctx: TenantContext,
        *,
        company_account_id: UUID,
        requested_by: UUID,
    ) -> list[CrmCompanyAccessRequest]:
        stmt = select(CrmCompanyAccessRequest).where(
            CrmCompanyAccessRequest.tenant_id == ctx.tenant_id,
            CrmCompanyAccessRequest.company_account_id == company_account_id,
            CrmCompanyAccessRequest.requested_by == requested_by,
            CrmCompanyAccessRequest.status == "pending",
            CrmCompanyAccessRequest.is_deleted.is_(False),
        )
        return list(self.db.scalars(stmt).all())

    def list_request_statuses(
        self, ctx: TenantContext, request_ids: list[UUID]
    ) -> dict[UUID, str]:
        if not request_ids:
            return {}
        stmt = select(
            CrmCompanyAccessRequest.id,
            CrmCompanyAccessRequest.status,
        ).where(
            CrmCompanyAccessRequest.tenant_id == ctx.tenant_id,
            CrmCompanyAccessRequest.id.in_(request_ids),
            CrmCompanyAccessRequest.is_deleted.is_(False),
        )
        return {row_id: status for row_id, status in self.db.execute(stmt).all()}

    def list_pending_statuses_for_user(
        self, ctx: TenantContext, user_id: UUID, account_ids: list[UUID]
    ) -> dict[UUID, str]:
        if not account_ids:
            return {}
        stmt = select(
            CrmCompanyAccessRequest.company_account_id,
            CrmCompanyAccessRequest.status,
        ).where(
            CrmCompanyAccessRequest.tenant_id == ctx.tenant_id,
            CrmCompanyAccessRequest.requested_by == user_id,
            CrmCompanyAccessRequest.company_account_id.in_(account_ids),
            CrmCompanyAccessRequest.status == "pending",
            CrmCompanyAccessRequest.is_deleted.is_(False),
        )
        return {account_id: status for account_id, status in self.db.execute(stmt).all()}

    def create_request(self, ctx: TenantContext, **fields) -> CrmCompanyAccessRequest:
        now = utcnow()
        row = CrmCompanyAccessRequest(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_at=now,
            created_by=ctx.user_id,
            updated_at=now,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update_request(
        self, ctx: TenantContext, row: CrmCompanyAccessRequest, **fields
    ) -> CrmCompanyAccessRequest:
        for key, value in fields.items():
            setattr(row, key, value)
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        self.db.flush()
        return row
