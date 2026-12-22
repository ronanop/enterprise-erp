"""CRM CrmLead repository."""

from uuid import UUID, uuid4

from sqlalchemy import or_, true, select
from sqlalchemy.orm import Session

from modules.crm.models import CrmLead
from modules.crm.repository.base import CrmScopedRepository, utcnow
from modules.crm.service.list_filters import apply_list_filters
from modules.foundation.domain.value_objects import TenantContext


def _escape_like(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class LeadRepository(CrmScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmLead | None:
        stmt = select(CrmLead).where(CrmLead.id == row_id, CrmLead.is_deleted.is_(False))
        stmt = self.apply_crm_filter(stmt, CrmLead, ctx, branch_scoped=True)
        row = self.db.scalar(stmt)
        if row is None:
            row = self.my_jobs_tenant_row(CrmLead, row_id, ctx)
        return row

    def list_leads(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        company_account_id: UUID | None = None,
        owner_employee_id: UUID | None = None,
        created_by: UUID | None = None,
        *,
        accessible_account_ids: list[UUID] | None = None,
        tagged_presales_employee_id: UUID | None = None,
        include_all_presales_tagged: bool = False,
        north_member_employee_ids: list[UUID] | None = None,
        q: str | None = None,
        filters: list | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        stmt = select(CrmLead).where(
            (CrmLead.company_id == company_id if company_id is not None else true()),
            CrmLead.is_deleted.is_(False),
            # Converted leads live under Opportunities - keep Leads free of duplicates.
            CrmLead.blueprint_state != "converted",
            CrmLead.converted_opportunity_id.is_(None),
        )
        if company_account_id is not None:
            stmt = stmt.where(CrmLead.company_account_id == company_account_id)
        if owner_employee_id is not None:
            stmt = stmt.where(CrmLead.owner_employee_id == owner_employee_id)
        # Visibility: own rows and/or every lead on accounts the user can access,
        # plus Pre-Sales-tagged rows / Presales Head / North Team lead scope.
        visibility_clauses = []
        if created_by is not None:
            visibility_clauses.append(CrmLead.created_by == created_by)
        if accessible_account_ids:
            visibility_clauses.append(CrmLead.company_account_id.in_(accessible_account_ids))
        if tagged_presales_employee_id is not None:
            visibility_clauses.append(CrmLead.presales_owner_id == tagged_presales_employee_id)
        if include_all_presales_tagged:
            visibility_clauses.append(
                or_(
                    CrmLead.presales_owner_id.is_not(None),
                    CrmLead.presales_call_by_product.is_not(None),
                )
            )
        if north_member_employee_ids:
            visibility_clauses.append(
                or_(
                    CrmLead.owner_employee_id.in_(north_member_employee_ids),
                    CrmLead.assign_to_id.in_(north_member_employee_ids),
                )
            )
        if (
            created_by is not None
            or accessible_account_ids is not None
            or tagged_presales_employee_id is not None
            or include_all_presales_tagged
            or north_member_employee_ids is not None
        ):
            if not visibility_clauses:
                return []
            stmt = stmt.where(or_(*visibility_clauses))
        needle = (q or "").strip()
        if needle:
            pattern = f"%{_escape_like(needle)}%"
            stmt = stmt.where(
                or_(
                    CrmLead.lead_code.ilike(pattern, escape="\\"),
                    CrmLead.first_name.ilike(pattern, escape="\\"),
                    CrmLead.last_name.ilike(pattern, escape="\\"),
                    CrmLead.mobile.ilike(pattern, escape="\\"),
                    CrmLead.email.ilike(pattern, escape="\\"),
                    CrmLead.company_name.ilike(pattern, escape="\\"),
                    CrmLead.project_title.ilike(pattern, escape="\\"),
                    CrmLead.dr_number.ilike(pattern, escape="\\"),
                )
            )
        stmt = apply_list_filters(stmt, CrmLead, filters)
        stmt = self.apply_crm_filter(stmt, CrmLead, ctx, branch_scoped=True)
        stmt = stmt.order_by(CrmLead.created_at.desc())
        if offset is not None:
            stmt = stmt.offset(offset)
        if limit is not None:
            stmt = stmt.limit(limit)
        return list(self.db.scalars(stmt).all())

    def list_by_ids(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        lead_ids: list[UUID],
    ) -> list[CrmLead]:
        """Load leads by id, including converted - used for opportunity report joins."""
        if not lead_ids:
            return []
        stmt = select(CrmLead).where(
            (CrmLead.company_id == company_id if company_id is not None else true()),
            CrmLead.is_deleted.is_(False),
            CrmLead.id.in_(lead_ids),
        )
        stmt = self.apply_crm_filter(stmt, CrmLead, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def list_by_converted_opportunity_ids(
        self,
        ctx: TenantContext,
        company_id: UUID | None,
        opportunity_ids: list[UUID],
    ) -> list[CrmLead]:
        """Load converted leads linked back to opportunities for report joins."""
        if not opportunity_ids:
            return []
        stmt = select(CrmLead).where(
            (CrmLead.company_id == company_id if company_id is not None else true()),
            CrmLead.is_deleted.is_(False),
            CrmLead.converted_opportunity_id.in_(opportunity_ids),
        )
        stmt = self.apply_crm_filter(stmt, CrmLead, ctx, branch_scoped=True)
        return list(self.db.scalars(stmt).all())

    def create(self, ctx: TenantContext, **fields) -> CrmLead:
        row = CrmLead(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> CrmLead | None:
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
