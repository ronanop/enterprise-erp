"""CRM team groups (North Team, Presales Head, …)."""

from __future__ import annotations

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException, NotFoundException
from modules.crm.models.team_group import CrmTeamGroup, CrmTeamGroupMember
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.foundation.domain.value_objects import TenantContext
from modules.master_data.models.employee import MasterEmployee


class TeamGroupService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._admin = CrmModuleAdminService(db)

    def list_groups(self, ctx: TenantContext) -> list[CrmTeamGroup]:
        return list(
            self._db.scalars(
                select(CrmTeamGroup).where(
                    CrmTeamGroup.tenant_id == ctx.tenant_id,
                    CrmTeamGroup.is_deleted.is_(False),
                ).order_by(CrmTeamGroup.name)
            ).all()
        )

    def get(self, ctx: TenantContext, group_id: UUID) -> CrmTeamGroup:
        row = self._db.scalar(
            select(CrmTeamGroup).where(
                CrmTeamGroup.id == group_id,
                CrmTeamGroup.tenant_id == ctx.tenant_id,
                CrmTeamGroup.is_deleted.is_(False),
            )
        )
        if row is None:
            raise NotFoundException("Team group not found")
        return row

    def get_by_code(self, ctx: TenantContext, code: str) -> CrmTeamGroup | None:
        return self._db.scalar(
            select(CrmTeamGroup).where(
                CrmTeamGroup.tenant_id == ctx.tenant_id,
                CrmTeamGroup.code == code,
                CrmTeamGroup.is_deleted.is_(False),
            )
        )

    def ensure_north_team(self, ctx: TenantContext) -> CrmTeamGroup:
        """Idempotent seed for North Team (Shishir as lead when email matches)."""
        existing = self.get_by_code(ctx, "north")
        if existing is not None:
            return existing
        if not self._admin.is_admin(ctx):
            raise ConflictException("Only CRM admins can create the North Team group")
        group = CrmTeamGroup(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=ctx.company_id,
            branch_id=ctx.branch_id,
            code="north",
            name="North Team",
            is_active=True,
            created_by=ctx.user_id,
            version=1,
        )
        # Prefer Shishir Singh by email when present in tenant.
        shishir = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == ctx.tenant_id,
                MasterEmployee.is_deleted.is_(False),
                MasterEmployee.email.ilike("%shishir%"),
            )
        )
        if shishir is not None and shishir.user_id is not None:
            group.lead_user_id = shishir.user_id
        self._db.add(group)
        self._db.flush()
        if shishir is not None and shishir.user_id is not None:
            self._db.add(
                CrmTeamGroupMember(
                    id=uuid4(),
                    tenant_id=ctx.tenant_id,
                    company_id=ctx.company_id,
                    branch_id=ctx.branch_id,
                    group_id=group.id,
                    user_id=shishir.user_id,
                    employee_id=shishir.id,
                    role="lead",
                    created_by=ctx.user_id,
                    version=1,
                )
            )
            self._db.flush()
        return group

    def ensure_presales_head_group(self, ctx: TenantContext) -> CrmTeamGroup:
        """Idempotent Presales Head group (assign Mrinay via members API)."""
        existing = self.get_by_code(ctx, "presales_head")
        if existing is not None:
            return existing
        if not self._admin.is_admin(ctx):
            raise ConflictException("Only CRM admins can create the Presales Head group")
        group = CrmTeamGroup(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=ctx.company_id,
            branch_id=ctx.branch_id,
            code="presales_head",
            name="Presales Head",
            is_active=True,
            created_by=ctx.user_id,
            version=1,
        )
        mrinay = self._db.scalar(
            select(MasterEmployee).where(
                MasterEmployee.tenant_id == ctx.tenant_id,
                MasterEmployee.is_deleted.is_(False),
                MasterEmployee.email.ilike("%mrinay%"),
            )
        )
        if mrinay is not None and mrinay.user_id is not None:
            group.lead_user_id = mrinay.user_id
        self._db.add(group)
        self._db.flush()
        if mrinay is not None and mrinay.user_id is not None:
            self._db.add(
                CrmTeamGroupMember(
                    id=uuid4(),
                    tenant_id=ctx.tenant_id,
                    company_id=ctx.company_id,
                    branch_id=ctx.branch_id,
                    group_id=group.id,
                    user_id=mrinay.user_id,
                    employee_id=mrinay.id,
                    role="head",
                    created_by=ctx.user_id,
                    version=1,
                )
            )
            self._db.flush()
        return group

    def list_members(self, ctx: TenantContext, group_id: UUID) -> list[CrmTeamGroupMember]:
        self.get(ctx, group_id)
        return list(
            self._db.scalars(
                select(CrmTeamGroupMember).where(
                    CrmTeamGroupMember.group_id == group_id,
                    CrmTeamGroupMember.tenant_id == ctx.tenant_id,
                    CrmTeamGroupMember.is_deleted.is_(False),
                )
            ).all()
        )

    def add_member(
        self,
        ctx: TenantContext,
        group_id: UUID,
        *,
        user_id: UUID,
        employee_id: UUID | None = None,
        role: str = "member",
    ) -> CrmTeamGroupMember:
        if not self._admin.is_admin(ctx):
            raise ConflictException("Only CRM admins can manage team group members")
        group = self.get(ctx, group_id)
        existing = self._db.scalar(
            select(CrmTeamGroupMember).where(
                CrmTeamGroupMember.group_id == group_id,
                CrmTeamGroupMember.user_id == user_id,
                CrmTeamGroupMember.is_deleted.is_(False),
            )
        )
        if existing is not None:
            return existing
        if employee_id is None:
            employee_id = self._db.scalar(
                select(MasterEmployee.id).where(
                    MasterEmployee.tenant_id == ctx.tenant_id,
                    MasterEmployee.user_id == user_id,
                    MasterEmployee.is_deleted.is_(False),
                )
            )
        row = CrmTeamGroupMember(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            company_id=group.company_id or ctx.company_id,
            branch_id=group.branch_id or ctx.branch_id,
            group_id=group_id,
            user_id=user_id,
            employee_id=employee_id,
            role=role or "member",
            created_by=ctx.user_id,
            version=1,
        )
        self._db.add(row)
        if role in {"lead", "head"}:
            group.lead_user_id = user_id
        self._db.flush()
        return row

    def remove_member(self, ctx: TenantContext, group_id: UUID, member_id: UUID) -> None:
        if not self._admin.is_admin(ctx):
            raise ConflictException("Only CRM admins can manage team group members")
        self.get(ctx, group_id)
        row = self._db.scalar(
            select(CrmTeamGroupMember).where(
                CrmTeamGroupMember.id == member_id,
                CrmTeamGroupMember.group_id == group_id,
                CrmTeamGroupMember.tenant_id == ctx.tenant_id,
                CrmTeamGroupMember.is_deleted.is_(False),
            )
        )
        if row is None:
            raise NotFoundException("Team group member not found")
        row.is_deleted = True
        self._db.flush()
