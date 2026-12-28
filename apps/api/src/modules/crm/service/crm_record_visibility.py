"""CRM record visibility.

Admins / ERP admins see everything.

Non-admins:
- May open a sales account they created, own (account_owner), were granted, or
  already work on (created a lead/opp under it).
- Inside an accessible sales account they see the same records as the owner
  (leads, opportunities, and downstream quotes/OVFs), not only rows they created.
- Outside those accounts they still only see records they created (plus pending
  My Jobs assignments).
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import ForbiddenException
from modules.crm.models import (
    CrmApprovalTask,
    CrmCompany,
    CrmCompanyAccess,
    CrmLead,
    CrmOpportunity,
    CrmOvf,
    CrmQuote,
)
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser
from modules.master_data.models.employee import MasterEmployee


class CrmRecordVisibility:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._admin = CrmModuleAdminService(db)

    def is_admin(self, ctx: TenantContext) -> bool:
        return self._admin.is_admin(ctx)

    def requires_creator_scope(self, ctx: TenantContext) -> bool:
        return not self.is_admin(ctx)

    def current_user_id(self, ctx: TenantContext) -> UUID | None:
        return ctx.user_id

    def current_employee_id(self, ctx: TenantContext) -> UUID | None:
        if ctx.user_id is None:
            return None
        user = self._db.get(SecUser, ctx.user_id)
        if user is not None and user.employee_id is not None:
            return user.employee_id
        return self._db.scalar(
            select(MasterEmployee.id).where(
                MasterEmployee.tenant_id == ctx.tenant_id,
                MasterEmployee.user_id == ctx.user_id,
                MasterEmployee.is_deleted.is_(False),
            )
        )

    def is_my_jobs_actor(self) -> bool:
        """True while ApprovalTaskService resumes a decided My Jobs task.

        Default task owners may lack a sales-account grant; once assignee/admin
        is verified, nested lead/opp/quote/ovf/attachment writes must not re-check
        company grants.
        """
        return bool(self._db.info.get("crm_my_jobs_actor"))

    def has_pending_approval_on(
        self,
        ctx: TenantContext,
        *,
        entity_type: str,
        entity_id: UUID,
    ) -> bool:
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        stmt = (
            select(CrmApprovalTask.id)
            .where(
                CrmApprovalTask.tenant_id == ctx.tenant_id,
                CrmApprovalTask.is_deleted.is_(False),
                CrmApprovalTask.status == "pending",
                CrmApprovalTask.entity_type == entity_type,
                CrmApprovalTask.entity_id == entity_id,
                CrmApprovalTask.assigned_user_id == ctx.user_id,
            )
            .limit(1)
        )
        return self._db.scalar(stmt) is not None

    def has_pending_approval_for_org_company(self, ctx: TenantContext, company_id: UUID) -> bool:
        """Pending My Jobs on this legal entity (org company_id) for the current user."""
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        stmt = (
            select(CrmApprovalTask.id)
            .where(
                CrmApprovalTask.tenant_id == ctx.tenant_id,
                CrmApprovalTask.is_deleted.is_(False),
                CrmApprovalTask.status == "pending",
                CrmApprovalTask.company_id == company_id,
                CrmApprovalTask.assigned_user_id == ctx.user_id,
            )
            .limit(1)
        )
        return self._db.scalar(stmt) is not None

    def has_pending_approval_on_sales_account(
        self, ctx: TenantContext, company_account_id: UUID
    ) -> bool:
        """Pending My Jobs for this user on any lead/opp/quote/ovf under the sales account."""
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        pending = (
            CrmApprovalTask.tenant_id == ctx.tenant_id,
            CrmApprovalTask.is_deleted.is_(False),
            CrmApprovalTask.status == "pending",
            CrmApprovalTask.assigned_user_id == ctx.user_id,
        )
        lead_hit = self._db.scalar(
            select(CrmApprovalTask.id)
            .join(
                CrmLead,
                (CrmLead.id == CrmApprovalTask.entity_id)
                & (CrmApprovalTask.entity_type == "lead"),
            )
            .where(
                *pending,
                CrmLead.company_account_id == company_account_id,
                CrmLead.is_deleted.is_(False),
                CrmLead.tenant_id == ctx.tenant_id,
            )
            .limit(1)
        )
        if lead_hit is not None:
            return True
        opp_hit = self._db.scalar(
            select(CrmApprovalTask.id)
            .join(
                CrmOpportunity,
                (CrmOpportunity.id == CrmApprovalTask.entity_id)
                & (CrmApprovalTask.entity_type == "opportunity"),
            )
            .where(
                *pending,
                CrmOpportunity.company_account_id == company_account_id,
                CrmOpportunity.is_deleted.is_(False),
                CrmOpportunity.tenant_id == ctx.tenant_id,
            )
            .limit(1)
        )
        if opp_hit is not None:
            return True
        quote_hit = self._db.scalar(
            select(CrmApprovalTask.id)
            .join(
                CrmQuote,
                (CrmQuote.id == CrmApprovalTask.entity_id)
                & (CrmApprovalTask.entity_type == "quote"),
            )
            .where(
                *pending,
                CrmQuote.company_account_id == company_account_id,
                CrmQuote.is_deleted.is_(False),
                CrmQuote.tenant_id == ctx.tenant_id,
            )
            .limit(1)
        )
        if quote_hit is not None:
            return True
        ovf_hit = self._db.scalar(
            select(CrmApprovalTask.id)
            .join(
                CrmOvf,
                (CrmOvf.id == CrmApprovalTask.entity_id)
                & (CrmApprovalTask.entity_type == "ovf"),
            )
            .where(
                *pending,
                CrmOvf.company_account_id == company_account_id,
                CrmOvf.is_deleted.is_(False),
                CrmOvf.tenant_id == ctx.tenant_id,
            )
            .limit(1)
        )
        return ovf_hit is not None

    def has_company_access_grant(self, ctx: TenantContext, company_account_id: UUID) -> bool:
        if ctx.user_id is None:
            return False
        return (
            self._db.scalar(
                select(CrmCompanyAccess.id).where(
                    CrmCompanyAccess.tenant_id == ctx.tenant_id,
                    CrmCompanyAccess.company_account_id == company_account_id,
                    CrmCompanyAccess.user_id == ctx.user_id,
                    CrmCompanyAccess.is_deleted.is_(False),
                ).limit(1)
            )
            is not None
        )

    def has_true_company_access(self, ctx: TenantContext, company: CrmCompany) -> bool:
        """Account owner / creator / explicit grant — not My Jobs or Pre-Sales tags."""
        if self.is_admin(ctx):
            return True
        if ctx.user_id is None:
            return False
        if company.created_by == ctx.user_id:
            return True
        employee_id = self.current_employee_id(ctx)
        if employee_id is not None and company.account_owner_id == employee_id:
            return True
        return self.has_company_access_grant(ctx, company.id)

    def is_presales_head(self, ctx: TenantContext) -> bool:
        """Presales Head (e.g. Mrinay) — sees all Pre-Sales-tagged leads/opps."""
        if ctx.user_id is None:
            return False
        from modules.crm.models.team_group import CrmTeamGroup, CrmTeamGroupMember

        # Dedicated Presales Head group code, or role=head on any presales_* group.
        hit = self._db.scalar(
            select(CrmTeamGroupMember.id)
            .join(CrmTeamGroup, CrmTeamGroup.id == CrmTeamGroupMember.group_id)
            .where(
                CrmTeamGroupMember.tenant_id == ctx.tenant_id,
                CrmTeamGroupMember.user_id == ctx.user_id,
                CrmTeamGroupMember.is_deleted.is_(False),
                CrmTeamGroup.is_deleted.is_(False),
                CrmTeamGroup.is_active.is_(True),
                (
                    (CrmTeamGroup.code == "presales_head")
                    | (
                        (CrmTeamGroup.code.like("presales%"))
                        & (CrmTeamGroupMember.role == "head")
                    )
                ),
            )
            .limit(1)
        )
        return hit is not None

    def is_team_group_lead(self, ctx: TenantContext, *, group_code: str) -> bool:
        if ctx.user_id is None:
            return False
        from modules.crm.models.team_group import CrmTeamGroup, CrmTeamGroupMember

        hit = self._db.scalar(
            select(CrmTeamGroup.id)
            .outerjoin(
                CrmTeamGroupMember,
                (CrmTeamGroupMember.group_id == CrmTeamGroup.id)
                & (CrmTeamGroupMember.is_deleted.is_(False))
                & (CrmTeamGroupMember.user_id == ctx.user_id),
            )
            .where(
                CrmTeamGroup.tenant_id == ctx.tenant_id,
                CrmTeamGroup.code == group_code,
                CrmTeamGroup.is_deleted.is_(False),
                CrmTeamGroup.is_active.is_(True),
                (
                    (CrmTeamGroup.lead_user_id == ctx.user_id)
                    | (
                        (CrmTeamGroupMember.id.is_not(None))
                        & (CrmTeamGroupMember.role.in_(("lead", "head")))
                    )
                ),
            )
            .limit(1)
        )
        return hit is not None

    def team_member_employee_ids(self, ctx: TenantContext, *, group_code: str) -> set[UUID]:
        from modules.crm.models.team_group import CrmTeamGroup, CrmTeamGroupMember

        rows = self._db.execute(
            select(CrmTeamGroupMember.employee_id, CrmTeamGroupMember.user_id)
            .join(CrmTeamGroup, CrmTeamGroup.id == CrmTeamGroupMember.group_id)
            .where(
                CrmTeamGroup.tenant_id == ctx.tenant_id,
                CrmTeamGroup.code == group_code,
                CrmTeamGroup.is_deleted.is_(False),
                CrmTeamGroupMember.is_deleted.is_(False),
            )
        ).all()
        out: set[UUID] = set()
        for employee_id, user_id in rows:
            if employee_id is not None:
                out.add(employee_id)
            elif user_id is not None:
                emp = self._db.scalar(
                    select(MasterEmployee.id).where(
                        MasterEmployee.tenant_id == ctx.tenant_id,
                        MasterEmployee.user_id == user_id,
                        MasterEmployee.is_deleted.is_(False),
                    )
                )
                if emp is not None:
                    out.add(emp)
        return out

    def _presales_contact_user_ids_on_lead(self, lead: CrmLead) -> set[UUID]:
        import json

        raw = getattr(lead, "presales_call_by_product", None)
        if not raw:
            return set()
        try:
            data = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError, json.JSONDecodeError):
            return set()
        if not isinstance(data, dict):
            return set()
        ids: set[UUID] = set()
        for entry in data.values():
            if not isinstance(entry, dict):
                continue
            raw_uid = str(entry.get("contact_user_id") or "").strip()
            if not raw_uid:
                continue
            try:
                ids.add(UUID(raw_uid))
            except ValueError:
                continue
        return ids

    def is_presales_tagged_on_lead(self, ctx: TenantContext, lead: CrmLead) -> bool:
        if ctx.user_id is None:
            return False
        if ctx.user_id in self._presales_contact_user_ids_on_lead(lead):
            return True
        employee_id = self.current_employee_id(ctx)
        if employee_id is not None and lead.presales_owner_id == employee_id:
            return True
        return False

    def lead_has_any_presales_tag(self, lead: CrmLead) -> bool:
        if lead.presales_owner_id is not None:
            return True
        return bool(self._presales_contact_user_ids_on_lead(lead))

    def is_presales_tagged_on_opportunity(self, ctx: TenantContext, opp: CrmOpportunity) -> bool:
        if ctx.user_id is None:
            return False
        employee_id = self.current_employee_id(ctx)
        if employee_id is not None and getattr(opp, "presales_owner_id", None) == employee_id:
            return True
        if opp.lead_id is None:
            return False
        lead = self._db.scalar(
            select(CrmLead).where(
                CrmLead.id == opp.lead_id,
                CrmLead.is_deleted.is_(False),
                CrmLead.tenant_id == ctx.tenant_id,
            )
        )
        return lead is not None and self.is_presales_tagged_on_lead(ctx, lead)

    def can_access_company(self, ctx: TenantContext, company: CrmCompany) -> bool:
        if self.is_admin(ctx):
            return True
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        if self.has_true_company_access(ctx, company):
            return True
        # Team leads (North / Presales Head) can open accounts where their members work.
        if self.is_presales_head(ctx) or self.is_team_group_lead(ctx, group_code="north"):
            return True
        employee_id = self.current_employee_id(ctx)
        # Visible if the user created or is sales-assigned a lead/opportunity under this account.
        # Pre-Sales tags and pending My Jobs do NOT unlock the whole account.
        lead_filters = [
            CrmLead.company_account_id == company.id,
            CrmLead.is_deleted.is_(False),
            CrmLead.tenant_id == ctx.tenant_id,
        ]
        if employee_id is not None:
            lead_hit = self._db.scalar(
                select(CrmLead.id)
                .where(
                    *lead_filters,
                    (
                        (CrmLead.created_by == ctx.user_id)
                        | (CrmLead.owner_employee_id == employee_id)
                        | (CrmLead.assign_to_id == employee_id)
                    ),
                )
                .limit(1)
            )
        else:
            lead_hit = self._db.scalar(
                select(CrmLead.id)
                .where(*lead_filters, CrmLead.created_by == ctx.user_id)
                .limit(1)
            )
        if lead_hit is not None:
            return True
        opp_filters = [
            CrmOpportunity.company_account_id == company.id,
            CrmOpportunity.is_deleted.is_(False),
            CrmOpportunity.tenant_id == ctx.tenant_id,
        ]
        if employee_id is not None:
            opp_hit = self._db.scalar(
                select(CrmOpportunity.id)
                .where(
                    *opp_filters,
                    (
                        (CrmOpportunity.created_by == ctx.user_id)
                        | (CrmOpportunity.owner_employee_id == employee_id)
                    ),
                )
                .limit(1)
            )
        else:
            opp_hit = self._db.scalar(
                select(CrmOpportunity.id)
                .where(*opp_filters, CrmOpportunity.created_by == ctx.user_id)
                .limit(1)
            )
        return opp_hit is not None

    def can_access_company_account_id(self, ctx: TenantContext, company_account_id: UUID | None) -> bool:
        if company_account_id is None:
            return False
        if self.is_admin(ctx):
            return True
        company = self._db.scalar(
            select(CrmCompany).where(
                CrmCompany.id == company_account_id,
                CrmCompany.is_deleted.is_(False),
                CrmCompany.tenant_id == ctx.tenant_id,
            )
        )
        if company is None:
            return False
        return self.can_access_company(ctx, company)

    def ensure_company_access(self, ctx: TenantContext, company: CrmCompany) -> None:
        if not self.can_access_company(ctx, company):
            raise ForbiddenException("You can only access company accounts you created or use")

    def _is_assigned_employee(self, ctx: TenantContext, employee_id: UUID | None) -> bool:
        if employee_id is None:
            return False
        current = self.current_employee_id(ctx)
        return current is not None and current == employee_id

    def ensure_lead_access(self, ctx: TenantContext, lead: CrmLead) -> None:
        if self.is_admin(ctx):
            return
        if self.is_my_jobs_actor():
            return
        if ctx.user_id is not None and lead.created_by == ctx.user_id:
            return
        # Assigned sales / ISR owner (or assign-to) may open and edit their lead.
        if self._is_assigned_employee(ctx, lead.owner_employee_id):
            return
        if self._is_assigned_employee(ctx, lead.assign_to_id):
            return
        # Tagged Pre-Sales contact / Presales Owner — this lead only (not whole account).
        if self.is_presales_tagged_on_lead(ctx, lead):
            return
        # Presales Head sees every Pre-Sales-tagged lead for workload tracking.
        if self.is_presales_head(ctx) and self.lead_has_any_presales_tag(lead):
            return
        # North Team lead sees leads owned by North members.
        if self.is_team_group_lead(ctx, group_code="north"):
            north_emps = self.team_member_employee_ids(ctx, group_code="north")
            if lead.owner_employee_id in north_emps or lead.assign_to_id in north_emps:
                return
        # True account grant / owner / creator — full account visibility.
        if lead.company_account_id is not None:
            company = self._db.scalar(
                select(CrmCompany).where(
                    CrmCompany.id == lead.company_account_id,
                    CrmCompany.is_deleted.is_(False),
                    CrmCompany.tenant_id == ctx.tenant_id,
                )
            )
            if company is not None and self.has_true_company_access(ctx, company):
                return
        if lead.converted_opportunity_id is not None:
            opp = self._db.scalar(
                select(CrmOpportunity).where(
                    CrmOpportunity.id == lead.converted_opportunity_id,
                    CrmOpportunity.is_deleted.is_(False),
                    CrmOpportunity.tenant_id == ctx.tenant_id,
                )
            )
            if opp is not None and self._is_assigned_employee(ctx, opp.owner_employee_id):
                return
        if self.has_pending_approval_on(ctx, entity_type="lead", entity_id=lead.id):
            return
        raise ForbiddenException(
            "You can only access leads you own, were tagged on, or hold an account grant for"
        )

    def can_access_opportunity(self, ctx: TenantContext, opp: CrmOpportunity) -> bool:
        if self.is_admin(ctx):
            return True
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        if opp.created_by == ctx.user_id:
            return True
        if self._is_assigned_employee(ctx, opp.owner_employee_id):
            return True
        if self.is_presales_tagged_on_opportunity(ctx, opp):
            return True
        if self.is_presales_head(ctx):
            if getattr(opp, "presales_owner_id", None) is not None:
                return True
            if opp.lead_id is not None:
                lead = self._db.scalar(
                    select(CrmLead).where(
                        CrmLead.id == opp.lead_id,
                        CrmLead.is_deleted.is_(False),
                        CrmLead.tenant_id == ctx.tenant_id,
                    )
                )
                if lead is not None and self.lead_has_any_presales_tag(lead):
                    return True
        if self.is_team_group_lead(ctx, group_code="north"):
            north_emps = self.team_member_employee_ids(ctx, group_code="north")
            if opp.owner_employee_id in north_emps:
                return True
        if opp.company_account_id is not None:
            company = self._db.scalar(
                select(CrmCompany).where(
                    CrmCompany.id == opp.company_account_id,
                    CrmCompany.is_deleted.is_(False),
                    CrmCompany.tenant_id == ctx.tenant_id,
                )
            )
            if company is not None and self.has_true_company_access(ctx, company):
                return True
        if opp.lead_id is not None:
            lead = self._db.scalar(
                select(CrmLead).where(
                    CrmLead.id == opp.lead_id,
                    CrmLead.is_deleted.is_(False),
                    CrmLead.tenant_id == ctx.tenant_id,
                )
            )
            if lead is not None and lead.created_by == ctx.user_id:
                return True
            if lead is not None and self._is_assigned_employee(ctx, lead.owner_employee_id):
                return True
            if lead is not None and self._is_assigned_employee(ctx, lead.assign_to_id):
                return True
            if lead is not None and self.is_presales_tagged_on_lead(ctx, lead):
                return True
        if self.has_pending_approval_on(ctx, entity_type="opportunity", entity_id=opp.id):
            return True
        return False

    def ensure_opportunity_access(self, ctx: TenantContext, opp: CrmOpportunity) -> None:
        if not self.can_access_opportunity(ctx, opp):
            raise ForbiddenException(
                "You can only access opportunities on accounts you own or were granted"
            )

    def can_access_quote(self, ctx: TenantContext, quote: CrmQuote) -> bool:
        if self.is_admin(ctx):
            return True
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        if quote.created_by == ctx.user_id:
            return True
        if getattr(quote, "company_account_id", None) and self.can_access_company_account_id(
            ctx, quote.company_account_id
        ):
            return True
        opp = self._db.scalar(
            select(CrmOpportunity).where(
                CrmOpportunity.id == quote.opportunity_id,
                CrmOpportunity.is_deleted.is_(False),
                CrmOpportunity.tenant_id == ctx.tenant_id,
            )
        )
        if opp is not None and self.can_access_opportunity(ctx, opp):
            return True
        if self.has_pending_approval_on(ctx, entity_type="quote", entity_id=quote.id):
            return True
        if quote.company_id is not None and self.has_pending_approval_for_org_company(
            ctx, quote.company_id
        ):
            return True
        return False

    def ensure_quote_access(self, ctx: TenantContext, quote: CrmQuote) -> None:
        if not self.can_access_quote(ctx, quote):
            raise ForbiddenException(
                "You can only access quotes on accounts you own or were granted"
            )

    def can_access_ovf(self, ctx: TenantContext, ovf: CrmOvf) -> bool:
        if self.is_admin(ctx):
            return True
        if self.is_my_jobs_actor():
            return True
        if ctx.user_id is None:
            return False
        if ovf.created_by == ctx.user_id:
            return True
        if getattr(ovf, "company_account_id", None) and self.can_access_company_account_id(
            ctx, ovf.company_account_id
        ):
            return True
        opp = self._db.scalar(
            select(CrmOpportunity).where(
                CrmOpportunity.id == ovf.opportunity_id,
                CrmOpportunity.is_deleted.is_(False),
                CrmOpportunity.tenant_id == ctx.tenant_id,
            )
        )
        if opp is not None and self.can_access_opportunity(ctx, opp):
            return True
        if self.has_pending_approval_on(ctx, entity_type="ovf", entity_id=ovf.id):
            return True
        if ovf.company_id is not None and self.has_pending_approval_for_org_company(
            ctx, ovf.company_id
        ):
            return True
        if bool(ovf.shared_to_scm) and self.can_procurement_read_shared_ovf(ctx, ovf):
            return True
        return False

    def can_procurement_read_shared_ovf(self, ctx: TenantContext, ovf: CrmOvf) -> bool:
        """SCM queue / Create PO may open OVFs that Sales shared to Procurement."""
        from modules.foundation.domain.org_data_scope import (
            effective_company_ids,
            has_module_wide_data_access,
        )
        from modules.foundation.repository.user_module_repository import UserModuleRepository

        if ctx.user_id is None or not bool(ovf.shared_to_scm):
            return False
        modules = UserModuleRepository(self._db)
        if modules.get_assignment(ctx.tenant_id, ctx.user_id, "procurement") is None:
            return False
        if has_module_wide_data_access(ctx, "procurement"):
            return True
        ids = effective_company_ids(ctx, module_key="procurement")
        if ids is None:
            return True
        return ovf.company_id in ids

    def ensure_ovf_access(self, ctx: TenantContext, ovf: CrmOvf) -> None:
        if not self.can_access_ovf(ctx, ovf):
            raise ForbiddenException(
                "You can only access OVFs on accounts you own or were granted"
            )

    def filter_opportunity_ids_for_user(self, ctx: TenantContext, company_id: UUID) -> list[UUID] | None:
        """Return allowed opportunity ids for non-admins, or None when admin (no filter)."""
        if self.is_admin(ctx):
            return None
        if ctx.user_id is None:
            return []
        employee_id = self.current_employee_id(ctx)
        # Opportunities the user created or owns (sales) or is Presales Owner on.
        owned_clause = (CrmOpportunity.created_by == ctx.user_id)
        if employee_id is not None:
            owned_clause = (
                (CrmOpportunity.created_by == ctx.user_id)
                | (CrmOpportunity.owner_employee_id == employee_id)
                | (CrmOpportunity.presales_owner_id == employee_id)
            )
        owned_or_created = list(
            self._db.scalars(
                select(CrmOpportunity.id).where(
                    CrmOpportunity.company_id == company_id,
                    CrmOpportunity.is_deleted.is_(False),
                    owned_clause,
                )
            ).all()
        )
        # Opportunities from leads the user created, is assigned, or is Presales-tagged on.
        lead_owner_clause = (CrmLead.created_by == ctx.user_id)
        if employee_id is not None:
            lead_owner_clause = (
                (CrmLead.created_by == ctx.user_id)
                | (CrmLead.owner_employee_id == employee_id)
                | (CrmLead.assign_to_id == employee_id)
                | (CrmLead.presales_owner_id == employee_id)
            )
        from_leads = list(
            self._db.scalars(
                select(CrmOpportunity.id)
                .join(CrmLead, CrmLead.id == CrmOpportunity.lead_id)
                .where(
                    CrmOpportunity.company_id == company_id,
                    CrmOpportunity.is_deleted.is_(False),
                    CrmLead.is_deleted.is_(False),
                    lead_owner_clause,
                )
            ).all()
        )
        # Presales Head: every opportunity that carries a Pre-Sales tag.
        from_presales_head: list[UUID] = []
        if self.is_presales_head(ctx):
            from_presales_head = list(
                self._db.scalars(
                    select(CrmOpportunity.id)
                    .outerjoin(CrmLead, CrmLead.id == CrmOpportunity.lead_id)
                    .where(
                        CrmOpportunity.company_id == company_id,
                        CrmOpportunity.is_deleted.is_(False),
                        (
                            CrmOpportunity.presales_owner_id.is_not(None)
                            | CrmLead.presales_owner_id.is_not(None)
                            | CrmLead.presales_call_by_product.is_not(None)
                        ),
                    )
                ).all()
            )
        # North Team lead: opportunities owned by North members.
        from_north: list[UUID] = []
        if self.is_team_group_lead(ctx, group_code="north"):
            north_emps = list(self.team_member_employee_ids(ctx, group_code="north"))
            if north_emps:
                from_north = list(
                    self._db.scalars(
                        select(CrmOpportunity.id).where(
                            CrmOpportunity.company_id == company_id,
                            CrmOpportunity.is_deleted.is_(False),
                            CrmOpportunity.owner_employee_id.in_(north_emps),
                        )
                    ).all()
                )
        # Full visibility on sales accounts the user can access (owner / grant / creator).
        accessible_accounts = self.company_account_ids_for_user(ctx, company_id) or []
        from_accounts: list[UUID] = []
        if accessible_accounts:
            from_accounts = list(
                self._db.scalars(
                    select(CrmOpportunity.id).where(
                        CrmOpportunity.company_id == company_id,
                        CrmOpportunity.is_deleted.is_(False),
                        CrmOpportunity.company_account_id.in_(accessible_accounts),
                    )
                ).all()
            )
        # Pending approval assignments.
        approval_ids = list(
            self._db.scalars(
                select(CrmApprovalTask.entity_id).where(
                    CrmApprovalTask.tenant_id == ctx.tenant_id,
                    CrmApprovalTask.is_deleted.is_(False),
                    CrmApprovalTask.status == "pending",
                    CrmApprovalTask.entity_type == "opportunity",
                    CrmApprovalTask.assigned_user_id == ctx.user_id,
                    CrmApprovalTask.company_id == company_id,
                )
            ).all()
        )
        return list(
            {
                *owned_or_created,
                *from_leads,
                *from_presales_head,
                *from_north,
                *from_accounts,
                *approval_ids,
            }
        )

    def filter_quote_scope(
        self, ctx: TenantContext, company_id: UUID
    ) -> tuple[list[UUID] | None, UUID | None, list[UUID]]:
        """Returns (opportunity_ids|None for admin, created_by filter, approval quote ids)."""
        if self.is_admin(ctx):
            return None, None, []
        if ctx.user_id is None:
            return [], None, []
        opp_ids = self.filter_opportunity_ids_for_user(ctx, company_id) or []
        approval_quote_ids = list(
            self._db.scalars(
                select(CrmApprovalTask.entity_id).where(
                    CrmApprovalTask.tenant_id == ctx.tenant_id,
                    CrmApprovalTask.is_deleted.is_(False),
                    CrmApprovalTask.status == "pending",
                    CrmApprovalTask.entity_type == "quote",
                    CrmApprovalTask.assigned_user_id == ctx.user_id,
                    CrmApprovalTask.company_id == company_id,
                )
            ).all()
        )
        # When user has account access, opportunity ids already cover those quotes.
        # Keep created_by as an additional path for orphan rows.
        return opp_ids, ctx.user_id, approval_quote_ids

    def filter_ovf_scope(
        self, ctx: TenantContext, company_id: UUID
    ) -> tuple[list[UUID] | None, UUID | None, list[UUID]]:
        if self.is_admin(ctx):
            return None, None, []
        if ctx.user_id is None:
            return [], None, []
        opp_ids = self.filter_opportunity_ids_for_user(ctx, company_id) or []
        approval_ovf_ids = list(
            self._db.scalars(
                select(CrmApprovalTask.entity_id).where(
                    CrmApprovalTask.tenant_id == ctx.tenant_id,
                    CrmApprovalTask.is_deleted.is_(False),
                    CrmApprovalTask.status == "pending",
                    CrmApprovalTask.entity_type == "ovf",
                    CrmApprovalTask.assigned_user_id == ctx.user_id,
                    CrmApprovalTask.company_id == company_id,
                )
            ).all()
        )
        return opp_ids, ctx.user_id, approval_ovf_ids

    def company_account_ids_for_user(self, ctx: TenantContext, company_id: UUID) -> list[UUID] | None:
        """Allowed sales-account ids for non-admins, or None when admin."""
        if self.is_admin(ctx):
            return None
        if ctx.user_id is None:
            return []
        created = list(
            self._db.scalars(
                select(CrmCompany.id).where(
                    CrmCompany.company_id == company_id,
                    CrmCompany.is_deleted.is_(False),
                    CrmCompany.created_by == ctx.user_id,
                )
            ).all()
        )
        owned: list[UUID] = []
        employee_id = self.current_employee_id(ctx)
        if employee_id is not None:
            owned = list(
                self._db.scalars(
                    select(CrmCompany.id).where(
                        CrmCompany.company_id == company_id,
                        CrmCompany.is_deleted.is_(False),
                        CrmCompany.account_owner_id == employee_id,
                    )
                ).all()
            )
        if employee_id is not None:
            from_leads = list(
                self._db.scalars(
                    select(CrmLead.company_account_id).where(
                        CrmLead.company_id == company_id,
                        CrmLead.is_deleted.is_(False),
                        CrmLead.company_account_id.is_not(None),
                        (
                            (CrmLead.created_by == ctx.user_id)
                            | (CrmLead.owner_employee_id == employee_id)
                            | (CrmLead.assign_to_id == employee_id)
                        ),
                    )
                ).all()
            )
            from_opps = list(
                self._db.scalars(
                    select(CrmOpportunity.company_account_id).where(
                        CrmOpportunity.company_id == company_id,
                        CrmOpportunity.is_deleted.is_(False),
                        CrmOpportunity.company_account_id.is_not(None),
                        (
                            (CrmOpportunity.created_by == ctx.user_id)
                            | (CrmOpportunity.owner_employee_id == employee_id)
                        ),
                    )
                ).all()
            )
        else:
            from_leads = list(
                self._db.scalars(
                    select(CrmLead.company_account_id).where(
                        CrmLead.company_id == company_id,
                        CrmLead.is_deleted.is_(False),
                        CrmLead.created_by == ctx.user_id,
                        CrmLead.company_account_id.is_not(None),
                    )
                ).all()
            )
            from_opps = list(
                self._db.scalars(
                    select(CrmOpportunity.company_account_id).where(
                        CrmOpportunity.company_id == company_id,
                        CrmOpportunity.is_deleted.is_(False),
                        CrmOpportunity.created_by == ctx.user_id,
                        CrmOpportunity.company_account_id.is_not(None),
                    )
                ).all()
            )
        from_grants = list(
            self._db.scalars(
                select(CrmCompanyAccess.company_account_id).where(
                    CrmCompanyAccess.tenant_id == ctx.tenant_id,
                    CrmCompanyAccess.user_id == ctx.user_id,
                    CrmCompanyAccess.is_deleted.is_(False),
                )
            ).all()
        )
        ids = {
            cid
            for cid in (*created, *owned, *from_leads, *from_opps, *from_grants)
            if cid is not None
        }
        return list(ids)

    def _row_company_account_id(self, row) -> UUID | None:
        account_id = getattr(row, "company_account_id", None)
        if account_id is not None:
            return account_id
        return None

    def can_access_created_or_account_row(self, ctx: TenantContext, row) -> bool:
        """Own row, or any row under an accessible sales account."""
        if self.is_admin(ctx):
            return True
        if ctx.user_id is None:
            return False
        if getattr(row, "created_by", None) == ctx.user_id:
            return True
        account_id = self._row_company_account_id(row)
        return self.can_access_company_account_id(ctx, account_id)

    def filter_created_rows(self, ctx: TenantContext, rows: list) -> list:
        if self.is_admin(ctx):
            return rows
        if ctx.user_id is None:
            return []
        # Cache account checks within one list call.
        account_ok: dict[UUID, bool] = {}
        out: list = []
        for row in rows:
            if getattr(row, "created_by", None) == ctx.user_id:
                out.append(row)
                continue
            account_id = self._row_company_account_id(row)
            if account_id is None:
                continue
            if account_id not in account_ok:
                account_ok[account_id] = self.can_access_company_account_id(ctx, account_id)
            if account_ok[account_id]:
                out.append(row)
        return out

    def ensure_created_access(self, ctx: TenantContext, row, *, label: str = "record") -> None:
        if self.can_access_created_or_account_row(ctx, row):
            return
        raise ForbiddenException(f"You can only access {label}s you created or were granted")
