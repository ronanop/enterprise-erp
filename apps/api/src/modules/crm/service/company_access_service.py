"""Grant / request / approve CRM company-account access."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ConflictException, ForbiddenException, NotFoundException
from modules.crm.models import CrmCompany, CrmCompanyAccess, CrmCompanyAccessRequest
from modules.crm.repository.base import utcnow
from modules.crm.repository.company_access_repository import CompanyAccessRepository
from modules.crm.repository.company_repository import CompanyRepository
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser

_MEMBER_ROLES = frozenset({"sales", "isr", "other"})


class CompanyAccessService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = CompanyAccessRepository(db)
        self._companies = CompanyRepository(db)
        self._admin = CrmModuleAdminService(db)
        self._visibility = CrmRecordVisibility(db)

    def list_grants(self, ctx: TenantContext, company_account_id: UUID) -> list[dict]:
        company = self._require_company(ctx, company_account_id, for_admin=True)
        rows = self._repo.list_grants_for_account(ctx, company.id)
        return [self._grant_payload(row) for row in rows]

    def grant(
        self,
        ctx: TenantContext,
        company_account_id: UUID,
        *,
        user_id: UUID,
        member_role: str | None = "sales",
        source: str = "admin_tag",
        notify: bool = True,
    ) -> dict:
        self._admin.ensure_admin(ctx)
        company = self._require_company(ctx, company_account_id, for_admin=True)
        role = (member_role or "sales").strip().lower()
        if role not in _MEMBER_ROLES:
            raise ConflictException("member_role must be sales, isr, or other")
        if source not in {"admin_tag", "request_approved", "creator"}:
            raise ConflictException("Invalid access source")

        user = self._require_active_user(ctx, user_id)
        row = self._upsert_grant(
            ctx,
            company,
            user_id=user.id,
            member_role=role,
            source=source,
        )
        # Direct grant settles any open request + My Jobs so the inbox cannot
        # keep showing Approve/Reject after access was already given.
        self._settle_pending_requests_for_grant(
            ctx,
            company,
            user_id=user.id,
            status="approved",
            remark="Access granted directly",
        )
        if notify and source != "creator":
            self._notify_granted(ctx, company, user_id=user.id, member_role=role)
        return self._grant_payload(row)

    def revoke(self, ctx: TenantContext, company_account_id: UUID, user_id: UUID) -> None:
        self._admin.ensure_admin(ctx)
        company = self._require_company(ctx, company_account_id, for_admin=True)
        row = self._repo.get_grant(ctx, company_account_id=company.id, user_id=user_id)
        if row is None:
            raise NotFoundException("Access grant not found")
        self._repo.soft_delete_grant(ctx, row)

    def ensure_creator_grant(self, ctx: TenantContext, company: CrmCompany) -> None:
        if ctx.user_id is None:
            return
        self._upsert_grant(
            ctx,
            company,
            user_id=ctx.user_id,
            member_role="sales",
            source="creator",
        )

    def request_access(
        self,
        ctx: TenantContext,
        company_account_id: UUID,
        *,
        note: str | None = None,
    ) -> dict:
        if ctx.user_id is None:
            raise ForbiddenException("Authentication required")
        company = self._companies.get(ctx, company_account_id)
        if company is None:
            raise NotFoundException("Company account not found")

        if self._visibility.can_access_company(ctx, company):
            raise ConflictException("You already have access to this company account")

        existing = self._repo.get_pending_request(
            ctx, company_account_id=company.id, requested_by=ctx.user_id
        )
        if existing is not None:
            raise ConflictException("An access request is already pending for this account")

        request = self._repo.create_request(
            ctx,
            company_id=company.company_id,
            branch_id=company.branch_id,
            company_account_id=company.id,
            requested_by=ctx.user_id,
            status="pending",
            note=(note or "").strip() or None,
        )
        self._route_my_jobs(ctx, company, request)
        self._notify_admins_request(ctx, company, request)
        return self._request_payload(request, company)

    def apply_my_jobs_decision(
        self,
        ctx: TenantContext,
        request_id: UUID,
        decision: str,
        remark: str | None = None,
    ) -> CrmCompanyAccessRequest:
        request = self._repo.get_request(ctx, request_id)
        if request is None:
            raise NotFoundException("Company access request not found")
        # Idempotent: sibling My Jobs rows may still be open after the first
        # decision. Closing them must not fail with "already been decided".
        if request.status != "pending":
            self._cancel_my_jobs_for_request(ctx, request.id)
            return request

        company = self._companies.get(ctx, request.company_account_id)
        if company is None:
            raise NotFoundException("Company account not found")

        if decision == "approved":
            self._upsert_grant(
                ctx,
                company,
                user_id=request.requested_by,
                member_role="sales",
                source="request_approved",
            )
            self._notify_granted(
                ctx,
                company,
                user_id=request.requested_by,
                member_role="sales",
            )
            status = "approved"
        else:
            status = "rejected"

        updated = self._repo.update_request(
            ctx,
            request,
            status=status,
            decided_by=ctx.user_id,
            decided_at=utcnow(),
            decision_remark=(remark or "").strip() or None,
        )
        self._cancel_my_jobs_for_request(ctx, request.id)
        return updated

    def _settle_pending_requests_for_grant(
        self,
        ctx: TenantContext,
        company: CrmCompany,
        *,
        user_id: UUID,
        status: str,
        remark: str | None = None,
    ) -> None:
        pending = self._repo.list_pending_requests_for_user_account(
            ctx,
            company_account_id=company.id,
            requested_by=user_id,
        )
        for request in pending:
            self._repo.update_request(
                ctx,
                request,
                status=status,
                decided_by=ctx.user_id,
                decided_at=utcnow(),
                decision_remark=(remark or "").strip() or None,
            )
            self._cancel_my_jobs_for_request(ctx, request.id)

    def _cancel_my_jobs_for_request(self, ctx: TenantContext, request_id: UUID) -> None:
        from modules.crm.service.approval_task_service import ApprovalTaskService

        ApprovalTaskService(self._db).cancel_open_for_entity(
            ctx,
            entity_type="company_access_request",
            entity_id=request_id,
            action="approve_company_access",
        )

    def _upsert_grant(
        self,
        ctx: TenantContext,
        company: CrmCompany,
        *,
        user_id: UUID,
        member_role: str | None,
        source: str,
    ) -> CrmCompanyAccess:
        existing = self._repo.get_grant(
            ctx,
            company_account_id=company.id,
            user_id=user_id,
            include_deleted=True,
        )
        if existing is not None and not existing.is_deleted:
            existing.member_role = member_role
            existing.source = source
            existing.granted_by = ctx.user_id
            existing.granted_at = utcnow()
            existing.updated_at = utcnow()
            existing.updated_by = ctx.user_id
            self._db.flush()
            return existing
        if existing is not None and existing.is_deleted:
            return self._repo.revive_grant(
                ctx,
                existing,
                member_role=member_role,
                source=source,
                granted_by=ctx.user_id,
            )
        return self._repo.create_grant(
            ctx,
            company_id=company.company_id,
            branch_id=company.branch_id,
            company_account_id=company.id,
            user_id=user_id,
            member_role=member_role,
            source=source,
            granted_by=ctx.user_id,
        )

    def _route_my_jobs(
        self,
        ctx: TenantContext,
        company: CrmCompany,
        request: CrmCompanyAccessRequest,
    ) -> None:
        from modules.crm.service.approval_task_service import ApprovalTaskService

        admin_ids = self._admin.list_admin_user_ids(ctx.tenant_id)
        if not admin_ids:
            raise ConflictException("No CRM admin is available to approve this request")

        requester = self._db.get(SecUser, ctx.user_id) if ctx.user_id else None
        requester_label = (
            (requester.display_name or requester.email) if requester is not None else "User"
        )
        title = f"Company access — {company.customer_name} ({requester_label})"
        ApprovalTaskService(self._db).route_approval(
            ctx,
            assigned_user_ids=admin_ids,
            title=title,
            entity_type="company_access_request",
            entity_id=request.id,
            team_role="management",
            action="approve_company_access",
            company_id=company.company_id,
            branch_id=company.branch_id,
            remarks=request.note,
            priority="normal",
        )

    def _notify_granted(
        self,
        ctx: TenantContext,
        company: CrmCompany,
        *,
        user_id: UUID,
        member_role: str | None,
    ) -> None:
        try:
            from modules.crm.service.crm_email_notification_service import (
                CrmEmailNotificationService,
            )

            CrmEmailNotificationService(self._db).notify_company_access_granted(
                tenant_id=ctx.tenant_id,
                recipient_user_id=user_id,
                company_account_id=company.id,
                company_name=company.customer_name,
                member_role=member_role or "sales",
                granted_by=ctx.user_id,
            )
        except Exception:  # noqa: BLE001
            pass

    def _notify_admins_request(
        self,
        ctx: TenantContext,
        company: CrmCompany,
        request: CrmCompanyAccessRequest,
    ) -> None:
        try:
            from modules.crm.service.crm_email_notification_service import (
                CrmEmailNotificationService,
            )

            requester = self._db.get(SecUser, request.requested_by)
            CrmEmailNotificationService(self._db).notify_admins_company_access_requested(
                tenant_id=ctx.tenant_id,
                company_account_id=company.id,
                company_name=company.customer_name,
                requester_name=(
                    (requester.display_name or requester.email) if requester is not None else "—"
                ),
                note=request.note,
                created_by=ctx.user_id,
            )
        except Exception:  # noqa: BLE001
            pass

    def _require_company(
        self, ctx: TenantContext, company_account_id: UUID, *, for_admin: bool
    ) -> CrmCompany:
        company = self._companies.get(ctx, company_account_id)
        if company is None:
            raise NotFoundException("Company account not found")
        if for_admin:
            self._admin.ensure_admin(ctx)
        else:
            self._visibility.ensure_company_access(ctx, company)
        return company

    def _require_active_user(self, ctx: TenantContext, user_id: UUID) -> SecUser:
        user = self._db.get(SecUser, user_id)
        if (
            user is None
            or user.tenant_id != ctx.tenant_id
            or user.is_deleted
            or (user.status or "").lower() != "active"
        ):
            raise NotFoundException("User not found")
        return user

    def _grant_payload(self, row: CrmCompanyAccess) -> dict:
        user = self._db.get(SecUser, row.user_id)
        return {
            "id": row.id,
            "company_account_id": row.company_account_id,
            "user_id": row.user_id,
            "display_name": (user.display_name if user else None) or (user.email if user else None),
            "email": (user.email if user else None) or "",
            "member_role": row.member_role,
            "source": row.source,
            "granted_by": row.granted_by,
            "granted_at": row.granted_at,
        }

    @staticmethod
    def _request_payload(request: CrmCompanyAccessRequest, company: CrmCompany) -> dict:
        return {
            "id": request.id,
            "company_account_id": request.company_account_id,
            "company_name": company.customer_name,
            "requested_by": request.requested_by,
            "status": request.status,
            "note": request.note,
            "decided_by": request.decided_by,
            "decided_at": request.decided_at,
            "decision_remark": request.decision_remark,
        }
