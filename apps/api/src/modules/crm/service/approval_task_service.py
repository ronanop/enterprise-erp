"""My Jobs - team-routed approval task service.

Raised by the sales blueprint whenever a record needs to be "sent for
approval to {Team}" (product rule #8). Deciding a task (approve/reject)
resumes the originating blueprint transition via a small dispatch table so
the approval workflow stays decoupled from the entity-specific services.
"""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ConflictException, ForbiddenException, NotFoundException
from modules.crm.domain.enums import APPROVAL_TEAM_ROLES, CrmEntityType
from modules.crm.models import CrmApprovalTask
from modules.crm.repository.approval_task_repository import ApprovalTaskRepository
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.crm.service.document_number_service import DocumentNumberService
from modules.foundation.domain.value_objects import TenantContext


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# Maps the approve-action stored on a task to its corresponding reject action,
# so a single "action" field on CrmApprovalTask can resume either outcome.
_REJECT_ACTION_MAP = {
    "approve_boq": "reject_boq",
    "approve_sow": "reject_sow",
    "provide_boq_attachment": "reject_boq_attachment",
    "provide_sow_attachment": "reject_sow_attachment",
    "approve_po_finance": "reject_po_finance",
    "approve_po_terms": "reject_po_terms",
    "approve_po": "reject_po",
    "approve_cloud_discount": "reject_cloud_discount",
    "approve_internally": "reject_internally",
    "approve": "reject",
}

_REJECT_DOC_LABEL = {
    "approve_boq": "BOQ",
    "approve_sow": "SOW",
    "provide_boq_attachment": "BOQ",
    "provide_sow_attachment": "SOW",
    "approve_po_finance": "customer PO",
    "approve_po_terms": "customer PO terms & conditions",
    "approve_po": "customer PO",
    "approve_internally": "quote",
    "approve": "OVF",
    "approve_company_access": "company access request",
    "provide_freight": "freight charges",
    "provide_supporting_items": "supporting items",
    "price_supporting_items": "supporting item prices",
    "provide_service_visits": "service visits",
}

_ACTION_LABELS = {
    "approve_boq": "Approve BOQ",
    "approve_sow": "Approve SOW",
    "provide_boq_attachment": "Attach BOQ",
    "provide_sow_attachment": "Attach SOW",
    "approve_po_finance": "Approve customer PO (Finance)",
    "approve_po_terms": "Approve customer PO (Legal)",
    "approve_po": "Approve customer PO (legacy Management)",
    "approve_internally": "Approve quote internally",
    "approve": "Approve OVF",
    "approve_cloud_discount": "Approve cloud discount",
    "approve_company_access": "Approve company access",
    "provide_freight": "Provide freight charges",
    "provide_supporting_items": "Provide supporting items",
    "price_supporting_items": "Price supporting items",
    "provide_service_visits": "Provide service visit plan",
}


class ApprovalTaskService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = ApprovalTaskRepository(db)
        self._scope = CrmScopeValidator(db)
        self._numbers = DocumentNumberService(db)

    def _is_crm_admin(self, ctx: TenantContext) -> bool:
        from modules.crm.service.crm_module_admin import CrmModuleAdminService

        return CrmModuleAdminService(self._db).is_admin(ctx)

    def list(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        team_role: str | None = None,
        status: str | None = None,
        my_tasks_only: bool = False,
        entity_type: str | None = None,
        entity_id: UUID | None = None,
    ):
        # Full tenant inbox only when the client asks for it (mine=false) and
        # the caller is a real CRM/ERP admin. Never expand a mine=true request
        # into every open step — that made non-assignees see all jobs as
        # “Awaiting” when admin detection disagreed with the UI.
        #
        # mine=true must also skip CRM company-grant scope: Procurement SCM
        # freight owners often have no CRM sales-account grants, and
        # apply_crm_filter would otherwise return zero rows (false()).
        is_admin = self._is_crm_admin(ctx)
        tenant_wide = bool(is_admin and not my_tasks_only) or bool(my_tasks_only)

        if tenant_wide:
            cid = company_id  # optional narrow; None = all companies in tenant
        else:
            cid = self._scope.resolve_list_company_id(ctx, company_id)

        assigned_user_id = ctx.user_id if my_tasks_only else None
        rows = self._repo.list_tasks(
            ctx,
            cid,
            team_role=team_role,
            status=status,
            assigned_user_id=assigned_user_id,
            entity_type=entity_type,
            entity_id=entity_id,
            tenant_wide=tenant_wide,
        )
        # Assigned-to-me inbox also surfaces requests I sent (quote internal
        # approval, BOQ/SOW, etc.) so creators can track step status — not act.
        if my_tasks_only and ctx.user_id is not None:
            sent = self._repo.list_tasks(
                ctx,
                cid,
                team_role=team_role,
                status=status,
                requested_by=ctx.user_id,
                entity_type=entity_type,
                entity_id=entity_id,
                # Sent-by-me tracking still uses company grants when available;
                # assignees already loaded above via tenant_wide mine query.
                tenant_wide=False,
            )
            by_id = {row.id: row for row in rows}
            for row in sent:
                if row.assigned_user_id == ctx.user_id:
                    by_id.setdefault(row.id, row)
                    continue
                # Skip Admin fan-out copies; keep the primary owner task for tracking.
                title = (row.title or "").strip()
                if title.endswith("(Admin)"):
                    continue
                if (row.assigned_role or "") == "admin_copy":
                    continue
                by_id.setdefault(row.id, row)
            rows = sorted(
                by_id.values(),
                key=lambda row: row.created_at or utcnow(),
                reverse=True,
            )
        rows = self._heal_stale_company_access_tasks(ctx, rows)
        rows = self._heal_lost_opportunity_tasks(ctx, rows)
        rows = self._heal_duplicate_assignee_tasks(ctx, rows)
        collapsed = self._unique_open_tasks(rows, preferred_user_id=ctx.user_id)
        # Personal inbox: never let admin-copy collapse hide the caller's own assignment.
        if my_tasks_only and ctx.user_id is not None:
            return self._ensure_own_assignments_visible(
                collapsed, source=rows, user_id=ctx.user_id
            )
        return collapsed

    def _heal_lost_opportunity_tasks(
        self,
        ctx: TenantContext,
        rows: list[CrmApprovalTask],
    ) -> list[CrmApprovalTask]:
        """Cancel pending jobs on opportunities already marked Lost (they can't be actioned)."""
        opp_rows = [
            row for row in rows if row.entity_type == "opportunity" and row.status == "pending"
        ]
        if not opp_rows:
            return rows

        from sqlalchemy import select

        from modules.crm.models import CrmOpportunity

        lost_ids = set(
            self._db.scalars(
                select(CrmOpportunity.id).where(
                    CrmOpportunity.id.in_({row.entity_id for row in opp_rows}),
                    CrmOpportunity.tenant_id == ctx.tenant_id,
                    CrmOpportunity.status == "lost",
                )
            ).all()
        )
        if not lost_ids:
            return rows
        stale_ids: set[UUID] = set()
        for row in opp_rows:
            if row.entity_id in lost_ids:
                stale_ids.add(row.id)
                row.status = "cancelled"
                row.updated_at = utcnow()
                row.updated_by = ctx.user_id
        self._db.flush()
        return [row for row in rows if row.id not in stale_ids]

    def _heal_duplicate_assignee_tasks(
        self,
        ctx: TenantContext,
        rows: list[CrmApprovalTask],
    ) -> list[CrmApprovalTask]:
        """Keep one pending row per assignee for the same logical approval.

        Re-sends that missed sibling cancel left the same owner with 2+ pending
        jobs; approving one left the ghost visible. Keep the newest, cancel rest.
        """
        pending = [row for row in rows if row.status == "pending"]
        if len(pending) < 2:
            return rows

        groups: dict[tuple[str, UUID, str, UUID | None, UUID | None], list[CrmApprovalTask]] = {}
        for row in pending:
            key = (
                row.entity_type,
                row.entity_id,
                row.action or "",
                row.sub_entity_id,
                row.assigned_user_id,
            )
            groups.setdefault(key, []).append(row)

        cancel_ids: set[UUID] = set()
        for group in groups.values():
            if len(group) < 2:
                continue
            group.sort(key=lambda r: r.created_at or utcnow(), reverse=True)
            for ghost in group[1:]:
                cancel_ids.add(ghost.id)
                ghost.status = "cancelled"
                ghost.updated_at = utcnow()
                ghost.updated_by = ctx.user_id
        if cancel_ids:
            self._db.flush()
        return [row for row in rows if row.id not in cancel_ids]

    def cancel_open_for_entity(
        self,
        ctx: TenantContext,
        *,
        entity_type: str,
        entity_id: UUID,
        action: str | None = None,
    ) -> None:
        """Cancel every open My Jobs row for an entity (tenant-wide)."""
        self._repo.cancel_pending_siblings(
            ctx,
            entity_type,
            entity_id,
            action,
            except_id=None,
            tenant_wide=True,
        )

    def _heal_stale_company_access_tasks(
        self,
        ctx: TenantContext,
        rows: list[CrmApprovalTask],
    ) -> list[CrmApprovalTask]:
        """Drop/cancel company-access jobs whose request is already decided."""
        access_rows = [
            row
            for row in rows
            if row.entity_type == "company_access_request" and row.status == "pending"
        ]
        if not access_rows:
            return rows

        from modules.crm.repository.company_access_repository import CompanyAccessRepository

        statuses = CompanyAccessRepository(self._db).list_request_statuses(
            ctx, [row.entity_id for row in access_rows]
        )
        stale_ids: set[UUID] = set()
        for row in access_rows:
            status = statuses.get(row.entity_id)
            if status is None or status != "pending":
                stale_ids.add(row.id)
                row.status = "cancelled"
                row.updated_at = utcnow()
                row.updated_by = ctx.user_id
        if stale_ids:
            self._db.flush()
        return [row for row in rows if row.id not in stale_ids]

    @staticmethod
    def _unique_open_tasks(
        rows: list[CrmApprovalTask],
        *,
        preferred_user_id: UUID | None,
    ) -> list[CrmApprovalTask]:
        """One inbox row per logical approval (entity + action).

        Admin fan-out creates an ``admin_copy`` per CRM/ERP admin; without
        collapsing, My Jobs shows the same work many times ("25 shown").
        Prefer the caller's own assignment, then the primary (non-admin) task,
        then the newest row.
        """

        def rank(row: CrmApprovalTask) -> tuple[int, int, float]:
            is_mine = 0 if preferred_user_id and row.assigned_user_id == preferred_user_id else 1
            is_admin_copy = 1 if (row.assigned_role or "") == "admin_copy" else 0
            # Newer first when other ranks tie (negate timestamp).
            created = row.created_at or utcnow()
            return (is_mine, is_admin_copy, -created.timestamp())

        best: dict[tuple[str, UUID, str, UUID | None], CrmApprovalTask] = {}
        for row in rows:
            key = (row.entity_type, row.entity_id, row.action or "", row.sub_entity_id)
            current = best.get(key)
            if current is None or rank(row) < rank(current):
                best[key] = row
        return sorted(
            best.values(),
            key=lambda row: row.created_at or utcnow(),
            reverse=True,
        )

    @staticmethod
    def _ensure_own_assignments_visible(
        collapsed: list[CrmApprovalTask],
        *,
        source: list[CrmApprovalTask],
        user_id: UUID,
    ) -> list[CrmApprovalTask]:
        """Guarantee every pending task assigned to ``user_id`` remains in the inbox.

        ``_unique_open_tasks`` collapses by entity+action so an admin-copy or a
        sent-by-me tracker can otherwise replace the caller's actionable row.
        """
        by_id = {row.id: row for row in collapsed}
        for row in source:
            if row.status != "pending":
                continue
            if row.assigned_user_id != user_id:
                continue
            if (row.assigned_role or "") == "admin_copy":
                continue
            by_id[row.id] = row
        return sorted(
            by_id.values(),
            key=lambda row: row.created_at or utcnow(),
            reverse=True,
        )

    def get(self, ctx: TenantContext, row_id: UUID) -> CrmApprovalTask:
        is_admin = self._is_crm_admin(ctx)
        row = self._repo.get(ctx, row_id, tenant_wide=is_admin)
        if row is None and not is_admin and ctx.user_id is not None:
            # Assignees without CRM company grants (e.g. SCM freight) still need
            # to open and decide their own task.
            candidate = self._repo.get(ctx, row_id, tenant_wide=True)
            if candidate is not None and candidate.assigned_user_id == ctx.user_id:
                row = candidate
        if row is None:
            raise NotFoundException("My Jobs task not found")
        return row

    def create_task(
        self,
        ctx: TenantContext,
        *,
        title: str,
        entity_type: str,
        entity_id: UUID,
        team_role: str,
        action: str,
        company_id: UUID,
        branch_id: UUID,
        assigned_user_id: UUID | None = None,
        assigned_role: str | None = None,
        remarks: str | None = None,
        priority: str = "normal",
        email_attachments: list[dict] | None = None,
        sub_entity_id: UUID | None = None,
    ) -> CrmApprovalTask:
        if team_role not in APPROVAL_TEAM_ROLES:
            raise ConflictException(f"Unknown approval team role '{team_role}'")
        from modules.foundation.service.approval_sla_service import ApprovalSlaService

        code = self._numbers.generate(CrmEntityType.APPROVAL_TASK, company_id, CrmApprovalTask, "task_code")
        task = self._repo.create(
            ctx,
            **ApprovalSlaService(self._db).deadlines_for(ctx.tenant_id, action),
            company_id=company_id,
            branch_id=branch_id,
            task_code=code,
            title=title,
            entity_type=entity_type,
            entity_id=entity_id,
            team_role=team_role,
            assigned_role=assigned_role,
            assigned_user_id=assigned_user_id,
            status="pending",
            requested_by=ctx.user_id,
            remarks=remarks,
            priority=priority,
            action=action,
            sub_entity_id=sub_entity_id,
        )
        self._send_notification_stub(task, email_attachments=email_attachments)
        return task

    def route_approval(
        self,
        ctx: TenantContext,
        *,
        assigned_user_ids: list[UUID] | None = None,
        assigned_user_id: UUID | None = None,
        title: str,
        entity_type: str,
        entity_id: UUID,
        team_role: str,
        action: str,
        company_id: UUID,
        branch_id: UUID,
        remarks: str | None = None,
        priority: str = "normal",
        email_attachments: list[dict] | None = None,
        include_admin_copies: bool = True,
        sub_entity_id: UUID | None = None,
    ) -> CrmApprovalTask:
        """Create My Jobs for step owners and CRM/ERP admins (admin_copy fan-out).

        Step owners remain the primary assignees. Super / tenant / CRM module
        admins also get an ``admin_copy`` so every approval (legal, finance, …)
        appears in their inbox and notifications. List views collapse duplicates.
        """
        recipient_ids: list[UUID] = []
        seen: set[UUID] = set()
        for uid in assigned_user_ids or []:
            if uid in seen:
                continue
            seen.add(uid)
            recipient_ids.append(uid)
        if assigned_user_id is not None and assigned_user_id not in seen:
            recipient_ids.insert(0, assigned_user_id)
            seen.add(assigned_user_id)
        if not recipient_ids:
            raise ConflictException("Select at least one approver before sending for approval")

        # Always tenant-wide: non-admin re-sends must still clear prior ghosts
        # that company-scope filters would miss (otherwise assignees see 2 jobs).
        self._repo.cancel_pending_siblings(
            ctx,
            entity_type,
            entity_id,
            action,
            except_id=None,
            tenant_wide=True,
            sub_entity_id=sub_entity_id,
        )

        primary: CrmApprovalTask | None = None
        for uid in recipient_ids:
            task = self.create_task(
                ctx,
                title=title,
                entity_type=entity_type,
                entity_id=entity_id,
                team_role=team_role,
                action=action,
                company_id=company_id,
                branch_id=branch_id,
                assigned_user_id=uid,
                remarks=remarks,
                priority=priority,
                email_attachments=email_attachments,
                sub_entity_id=sub_entity_id,
            )
            if primary is None:
                primary = task

        if include_admin_copies:
            for admin_id in self._admin_recipient_ids(ctx):
                if admin_id in seen:
                    continue
                seen.add(admin_id)
                self.create_task(
                    ctx,
                    title=f"{title} (Admin)",
                    entity_type=entity_type,
                    entity_id=entity_id,
                    team_role=team_role,
                    action=action,
                    company_id=company_id,
                    branch_id=branch_id,
                    assigned_user_id=admin_id,
                    assigned_role="admin_copy",
                    remarks=remarks,
                    priority=priority,
                    sub_entity_id=sub_entity_id,
                )
        assert primary is not None
        return primary

    def _admin_recipient_ids(self, ctx: TenantContext) -> list[UUID]:
        """CRM module admins + ERP admins (by user_type) only.

        Do not use TENANT_ADMIN / SUPER_ADMIN role codes here - those roles are
        widely assigned and would fan out one task per employee.
        """
        from sqlalchemy import select

        from modules.foundation.domain.erp_modules import ADMIN_USER_TYPES
        from modules.foundation.models.security import SecUser
        from modules.foundation.repository.user_module_repository import UserModuleRepository

        modules = UserModuleRepository(self._db)
        ids: set[UUID] = set(modules.list_admin_user_ids_for_module(ctx.tenant_id, "crm"))

        erp_admin_stmt = select(SecUser.id).where(
            SecUser.tenant_id == ctx.tenant_id,
            SecUser.is_deleted.is_(False),
            SecUser.status == "active",
            SecUser.user_type.in_(tuple(ADMIN_USER_TYPES)),
        )
        ids.update(self._db.scalars(erp_admin_stmt).all())
        return list(ids)

    def list_approval_user_options(self, ctx: TenantContext) -> list[dict]:
        from modules.crm.service.crm_member_service import CrmMemberService

        return CrmMemberService(self._db).list_approval_user_options(ctx)

    def _send_notification_stub(
        self,
        task: CrmApprovalTask,
        *,
        email_attachments: list[dict] | None = None,
    ) -> None:
        """Mark dispatched and email the assignee (task + approver CTA)."""
        task.notification_sent = True
        self._db.flush()
        try:
            from modules.crm.service.crm_email_notification_service import CrmEmailNotificationService

            title = (task.title or "").strip()
            is_admin_copy = title.endswith("(Admin)") or (task.assigned_role or "") == "admin_copy"
            CrmEmailNotificationService(self._db).notify_task_assigned_and_approver(
                tenant_id=task.tenant_id,
                assignee_user_id=task.assigned_user_id,
                task_title=title or "CRM approval task",
                entity_type=task.entity_type,
                entity_id=task.entity_id,
                action=task.action,
                assigner_user_id=task.requested_by,
                priority=task.priority or "normal",
                remarks=task.remarks,
                is_admin_copy=is_admin_copy,
                attachments=email_attachments,
                due_at=task.due_at,
                created_at=getattr(task, "created_at", None),
            )
        except Exception:  # noqa: BLE001
            pass

    def decide(
        self,
        ctx: TenantContext,
        task_id: UUID,
        *,
        decision: str,
        remark: str | None = None,
        freight: object | None = None,
        freight_medium: str | None = None,
        freight_weight_kg: object | None = None,
        freight_insurance: bool | None = None,
        supporting_items: list | None = None,
        service_plan: object | None = None,
        file_name: str | None = None,
        content_base64: str | None = None,
        content_type: str | None = None,
        file_path: str | None = None,
        files: list | None = None,
    ) -> CrmApprovalTask:
        if decision not in {"approved", "rejected"}:
            raise ConflictException("decision must be 'approved' or 'rejected'")
        task = self.get(ctx, task_id)
        if task.status != "pending":
            raise ConflictException(f"Task {task.task_code} has already been decided")
        self._ensure_assignee_or_admin(ctx, task)

        if decision == "approved" and task.action == "provide_freight":
            if freight is None:
                raise ConflictException("Freight amount is required to complete this task")
        if decision == "approved" and task.action == "provide_supporting_items":
            if not supporting_items:
                raise ConflictException("Add at least one supporting item to complete this task")
        if decision == "approved" and task.action == "price_supporting_items":
            if not supporting_items:
                raise ConflictException("Enter unit prices for supporting items to complete this task")
        if decision == "approved" and task.action == "provide_service_visits":
            if service_plan is None:
                raise ConflictException("A service plan is required to complete this task")
        if decision == "approved" and task.action in {
            "provide_boq_attachment",
            "provide_sow_attachment",
        }:
            from modules.crm.service.attachment_service import iter_attachment_upload_items

            upload_probe = {
                "file_name": file_name,
                "content_base64": content_base64,
                "content_type": content_type,
                "file_path": file_path,
                "files": files,
            }
            if not iter_attachment_upload_items(upload_probe):
                raise ConflictException(
                    "At least one file upload is required to complete this attachment task"
                )

        is_admin = self._is_crm_admin(ctx)
        is_assignee = ctx.user_id is not None and task.assigned_user_id == ctx.user_id
        # Always clear siblings tenant-wide so ghost Approve rows cannot linger
        # after one owner decides (company-scope would miss other assignees' copies).
        # Apply blueprint / side effects while the task is still pending so a
        # failure (e.g. service PO spawn) does not leave My Jobs "approved"
        # while the opportunity stays locked.
        #
        # Default task owners often have no sales-account grant. Mark this
        # session as a trusted My Jobs actor so nested get/attach/approve
        # paths skip company-grant checks (assignee already verified above).
        previous_actor = self._db.info.get("crm_my_jobs_actor")
        self._db.info["crm_my_jobs_actor"] = True
        try:
            self._resume(
                ctx,
                task,
                decision,
                remark,
                freight=freight,
                freight_medium=freight_medium,
                freight_weight_kg=freight_weight_kg,
                freight_insurance=freight_insurance,
                supporting_items=supporting_items,
                service_plan=service_plan,
                file_name=file_name,
                content_base64=content_base64,
                content_type=content_type,
                file_path=file_path,
                files=files,
            )
        finally:
            if previous_actor is None:
                self._db.info.pop("crm_my_jobs_actor", None)
            else:
                self._db.info["crm_my_jobs_actor"] = previous_actor
        self._repo.cancel_pending_siblings(
            ctx,
            task.entity_type,
            task.entity_id,
            task.action,
            except_id=task.id,
            tenant_wide=True,
            sub_entity_id=task.sub_entity_id,
        )

        task = self._repo.update(
            ctx,
            task_id,
            tenant_wide=is_admin or is_assignee,
            status=decision,
            decision_remark=remark,
            decided_at=utcnow(),
            decided_by=ctx.user_id,
        )
        if task is None:
            raise ConflictException(
                f"Could not update task {task_id}; it may already have been decided. Refresh My Jobs."
            )
        if decision == "rejected":
            self._notify_rejection(ctx, task, remark)
        self._notify_decision_emails(ctx, task, decision, remark)
        return task

    def _notify_rejection(
        self,
        ctx: TenantContext,
        task: CrmApprovalTask,
        remark: str | None,
    ) -> None:
        if not task.requested_by:
            return
        from modules.crm.service.crm_notification_service import notify_approval_rejected

        doc = _REJECT_DOC_LABEL.get(task.action or "", "item")
        reason = (remark or "").strip()
        body = (
            f"Your approval request was rejected"
            f"{f': {reason}' if reason else '.'} "
            f"Please re-attach the {doc} and send for approval again."
        )
        notify_approval_rejected(
            self._db,
            tenant_id=ctx.tenant_id,
            recipient_user_id=task.requested_by,
            title=f"Approval rejected - {task.title}",
            body=body,
            entity_type=task.entity_type,
            entity_id=task.entity_id,
            task_title=task.title,
            remark=reason or None,
            created_by=ctx.user_id,
        )

    def _notify_decision_emails(
        self,
        ctx: TenantContext,
        task: CrmApprovalTask,
        decision: str,
        remark: str | None,
    ) -> None:
        """Email requester (owner) and original assignee about approve/reject."""
        try:
            from modules.crm.service.crm_email_notification_service import (
                CrmEmailNotificationService,
                entity_record_url,
            )
            from modules.foundation.models.security import SecUser

            status = "approved" if decision == "approved" else "rejected"
            doc = _REJECT_DOC_LABEL.get(task.action or "", "submission")
            record_title = (task.title or "").strip() or doc
            record_url = entity_record_url(task.entity_type, task.entity_id)
            mail = CrmEmailNotificationService(self._db)

            approver = self._db.get(SecUser, ctx.user_id) if ctx.user_id else None
            approver_name = (
                (approver.display_name or approver.email) if approver is not None else "Approver"
            )
            requester = self._db.get(SecUser, task.requested_by) if task.requested_by else None
            owner_name = (
                (requester.display_name or requester.email) if requester is not None else "—"
            )

            if task.requested_by:
                mail.notify_owner_approval_result(
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.requested_by,
                    owner_name=owner_name,
                    entity_label=task.entity_type.replace("_", " ").title(),
                    record_title=record_title,
                    approval_status=status,
                    approver_name=approver_name or "—",
                    comments=remark,
                    record_url=record_url,
                    created_by=ctx.user_id,
                    entity_type=task.entity_type,
                    entity_id=task.entity_id,
                )

            # Attachment / provide-* tasks: notify the assignee who submitted work.
            provide_actions = {
                "provide_boq_attachment",
                "provide_sow_attachment",
                "provide_freight",
                "provide_supporting_items",
                "price_supporting_items",
                "provide_service_visits",
            }
            if task.action in provide_actions and task.assigned_user_id:
                mail.notify_assignee_submission_result(
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.assigned_user_id,
                    document_type=doc,
                    record_title=record_title,
                    approval_status=status,
                    comments=remark,
                    record_url=record_url,
                    created_by=ctx.user_id,
                    entity_type=task.entity_type,
                    entity_id=task.entity_id,
                )
        except Exception:  # noqa: BLE001
            pass

    def _resume(
        self,
        ctx: TenantContext,
        task: CrmApprovalTask,
        decision: str,
        remark: str | None = None,
        *,
        freight: object | None = None,
        freight_medium: str | None = None,
        freight_weight_kg: object | None = None,
        freight_insurance: bool | None = None,
        supporting_items: list | None = None,
        service_plan: object | None = None,
        file_name: str | None = None,
        content_base64: str | None = None,
        content_type: str | None = None,
        file_path: str | None = None,
        files: list | None = None,
    ) -> None:
        if task.action == "provide_freight":
            if decision != "approved":
                return
            from modules.crm.service.ovf_service import OvfService
            from modules.crm.service.crm_notification_service import notify_ovf_freight_provided

            ovf = OvfService(self._db).apply_freight_from_scm(
                ctx,
                task.entity_id,
                freight=freight,
                medium=freight_medium,
                weight_kg=freight_weight_kg,
                insurance=freight_insurance,
                customer_po_id=task.sub_entity_id,
            )
            if task.requested_by:
                amount = float(ovf.freight or 0)
                if task.sub_entity_id is not None:
                    po_row = next(
                        (p for p in ovf.customer_pos if p.id == task.sub_entity_id), None
                    )
                    if po_row is not None and po_row.freight_amount is not None:
                        amount = float(po_row.freight_amount)
                freight_txt = f"{amount:,.2f}"
                notify_ovf_freight_provided(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.requested_by,
                    ovf_id=ovf.id,
                    ovf_no=ovf.ovf_no,
                    freight=freight_txt,
                    created_by=ctx.user_id,
                )
            return

        if task.action == "provide_supporting_items":
            if decision != "approved":
                return
            from modules.crm.service.ovf_service import OvfService
            from modules.crm.service.crm_notification_service import notify_crm_user

            items_payload: list[dict] = []
            for raw in supporting_items or []:
                if hasattr(raw, "model_dump"):
                    items_payload.append(raw.model_dump())
                elif isinstance(raw, dict):
                    items_payload.append(raw)
            ovf_svc = OvfService(self._db)
            ovf = ovf_svc.apply_supporting_items_from_ops(
                ctx, task.entity_id, items_payload
            )
            # Ops list is complete — automatically raise SCM pricing My Jobs.
            try:
                ovf_svc.request_supporting_item_prices_from_scm(
                    ctx,
                    ovf.id,
                    remarks=(
                        f"Auto-requested after Operations submitted "
                        f"{len(items_payload)} supporting item(s)."
                    ),
                )
            except ConflictException:
                # Already pending / no owners / deal won — Sales still sees items at ₹0.
                pass
            if task.requested_by:
                notify_crm_user(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.requested_by,
                    event_type="crm.ovf.supporting_items_provided",
                    title=f"Supporting items ready - OVF {ovf.ovf_no}",
                    body=(
                        f"Operations submitted {len(items_payload)} supporting item(s) "
                        f"for OVF {ovf.ovf_no}. SCM has been asked to price them."
                    ),
                    entity_type="ovf",
                    entity_id=ovf.id,
                    href=f"/crm/ovf/{ovf.id}/edit",
                    digest_key=f"ovf:{ovf.id}:supporting_items",
                    created_by=ctx.user_id,
                )
            return

        if task.action == "price_supporting_items":
            if decision != "approved":
                return
            from modules.crm.service.ovf_service import OvfService
            from modules.crm.service.crm_notification_service import notify_crm_user

            items_payload: list[dict] = []
            for raw in supporting_items or []:
                if hasattr(raw, "model_dump"):
                    items_payload.append(raw.model_dump(mode="json"))
                elif isinstance(raw, dict):
                    items_payload.append(raw)
            ovf = OvfService(self._db).apply_supporting_item_prices_from_scm(
                ctx, task.entity_id, items_payload
            )
            if task.requested_by:
                notify_crm_user(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.requested_by,
                    event_type="crm.ovf.supporting_item_prices_provided",
                    title=f"Supporting item prices ready - OVF {ovf.ovf_no}",
                    body=(
                        f"SCM priced {len(items_payload)} supporting item(s) "
                        f"for OVF {ovf.ovf_no}."
                    ),
                    entity_type="ovf",
                    entity_id=ovf.id,
                    href=f"/crm/ovf/{ovf.id}/edit",
                    digest_key=f"ovf:{ovf.id}:supporting_item_prices",
                    created_by=ctx.user_id,
                )
            return

        if task.action == "provide_service_visits":
            if decision != "approved":
                return
            from modules.crm.service.ovf_service import OvfService
            from modules.crm.service.crm_notification_service import notify_crm_user

            plan_payload: dict = {}
            if hasattr(service_plan, "model_dump"):
                plan_payload = service_plan.model_dump()
            elif isinstance(service_plan, dict):
                plan_payload = service_plan
            ovf = OvfService(self._db).apply_service_plan_from_ops(
                ctx, task.entity_id, plan_payload
            )
            if task.requested_by:
                notify_crm_user(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=task.requested_by,
                    event_type="crm.ovf.service_visits_provided",
                    title=f"Service visits planned - OVF {ovf.ovf_no}",
                    body=(
                        f"Operations set up a service visit plan for OVF {ovf.ovf_no}. "
                        "Planned cost is included in Additional Charges."
                    ),
                    entity_type="ovf",
                    entity_id=ovf.id,
                    href=f"/crm/ovf/{ovf.id}",
                    digest_key=f"ovf:{ovf.id}:service_visits",
                    created_by=ctx.user_id,
                )
            return

        if task.entity_type == "company_access_request":
            from modules.crm.service.company_access_service import CompanyAccessService

            CompanyAccessService(self._db).apply_my_jobs_decision(
                ctx, task.entity_id, decision, remark
            )
            return

        action = task.action if decision == "approved" else _REJECT_ACTION_MAP.get(task.action or "", None)
        if not action:
            return

        payload: dict = {}
        if remark:
            payload["remark"] = remark
        if file_name:
            payload["file_name"] = file_name
        if content_base64:
            payload["content_base64"] = content_base64
        if content_type:
            payload["content_type"] = content_type
        if file_path:
            payload["file_path"] = file_path
        if files:
            payload["files"] = [
                row.model_dump() if hasattr(row, "model_dump") else row for row in files
            ]

        if task.entity_type == "opportunity":
            from modules.crm.service.blueprint_service import OpportunityBlueprintService

            OpportunityBlueprintService(self._db).perform_action(ctx, task.entity_id, action, payload)
        elif task.entity_type == "lead":
            from modules.crm.service.lead_service import LeadService

            LeadService(self._db).apply_attachment_action(ctx, task.entity_id, action, payload)
        elif task.entity_type == "quote":
            from modules.crm.service.quote_service import QuoteService

            QuoteService(self._db).apply_blueprint_action(ctx, task.entity_id, action, payload)
        elif task.entity_type == "ovf":
            from modules.crm.service.ovf_service import OvfService

            OvfService(self._db).apply_blueprint_action(ctx, task.entity_id, action, payload)

    def respond(
        self,
        ctx: TenantContext,
        task_id: UUID,
        *,
        can_submit: bool,
        reason: str | None = None,
    ) -> CrmApprovalTask:
        """BOQ/SOW assignee confirms within the SLA whether they can submit the document."""
        from modules.crm.service.boq_sow_sla_service import BoqSowSlaService

        task = self.get(ctx, task_id)
        self._ensure_assignee_or_admin(ctx, task)
        return BoqSowSlaService(self._db).respond(ctx, task, can_submit=can_submit, reason=reason)

    def _ensure_assignee_or_admin(self, ctx: TenantContext, task: CrmApprovalTask) -> None:
        """Only the step assignee (or CRM admin) may act on a My Jobs task."""
        if self._is_crm_admin(ctx):
            return
        if ctx.user_id is not None and task.assigned_user_id == ctx.user_id:
            return
        raise ForbiddenException(
            "Only the Default task owner assigned to this step can action this job"
        )

    def list_inbox_for_user(self, ctx: TenantContext, *, limit: int = 30) -> list[dict]:
        from modules.foundation.repository.notification_repository import NotificationRepository

        if ctx.user_id is None:
            return []
        return NotificationRepository(self._db).list_events_for_recipient(
            ctx.tenant_id,
            ctx.user_id,
            event_type_prefix="crm.",
            limit=limit,
        )

    def serialize_task(self, task: CrmApprovalTask):
        """ORM row → API response with requester / purpose / entity label."""
        return self.serialize_tasks([task])[0]

    def serialize_tasks(self, rows: list[CrmApprovalTask]):
        """Batch-enrich My Jobs rows for inbox UI (who / what / purpose)."""
        from sqlalchemy import select

        from modules.crm.models import CrmCompany, CrmLead, CrmOpportunity, CrmOvf, CrmQuote
        from modules.crm.schemas import ApprovalTaskResponse
        from modules.foundation.models.security import SecUser

        if not rows:
            return []

        requester_ids = {row.requested_by for row in rows if row.requested_by}
        name_by_user: dict[UUID, str] = {}
        if requester_ids:
            for user in self._db.scalars(
                select(SecUser).where(SecUser.id.in_(requester_ids))
            ).all():
                name = (user.display_name or "").strip() or (user.email or "").strip()
                if name:
                    name_by_user[user.id] = name

        by_type: dict[str, set[UUID]] = {}
        for row in rows:
            by_type.setdefault((row.entity_type or "").strip().lower(), set()).add(row.entity_id)

        label_by_key: dict[tuple[str, UUID], str] = {}

        lead_ids = by_type.get("lead") or set()
        if lead_ids:
            for lead in self._db.scalars(select(CrmLead).where(CrmLead.id.in_(lead_ids))).all():
                person = f"{lead.first_name or ''} {lead.last_name or ''}".strip()
                company = (lead.company_name or "").strip()
                code = (lead.lead_code or "").strip()
                bits = [bit for bit in [code, person or None, company or None] if bit]
                label_by_key[("lead", lead.id)] = " · ".join(bits) if bits else f"Lead {lead.id}"

        opp_ids = by_type.get("opportunity") or set()
        if opp_ids:
            for opp in self._db.scalars(
                select(CrmOpportunity).where(CrmOpportunity.id.in_(opp_ids))
            ).all():
                name = (opp.opportunity_name or "").strip()
                code = (opp.opportunity_code or "").strip()
                label_by_key[("opportunity", opp.id)] = (
                    f"{code} · {name}" if code and name and code != name else (name or code or str(opp.id))
                )

        quote_ids = by_type.get("quote") or set()
        if quote_ids:
            for quote in self._db.scalars(select(CrmQuote).where(CrmQuote.id.in_(quote_ids))).all():
                no = (quote.quote_no or "").strip()
                subject = (quote.subject or quote.project_title or quote.account_name or "").strip()
                label_by_key[("quote", quote.id)] = (
                    f"{no} · {subject}" if no and subject else (no or subject or str(quote.id))
                )

        ovf_ids = by_type.get("ovf") or set()
        if ovf_ids:
            for ovf in self._db.scalars(select(CrmOvf).where(CrmOvf.id.in_(ovf_ids))).all():
                no = (ovf.ovf_no or "").strip()
                label_by_key[("ovf", ovf.id)] = no or str(ovf.id)

        company_ids = by_type.get("company") or by_type.get("company_account") or set()
        if company_ids:
            for company in self._db.scalars(
                select(CrmCompany).where(CrmCompany.id.in_(company_ids))
            ).all():
                label_by_key[("company", company.id)] = (company.customer_name or "").strip() or str(
                    company.id
                )
                label_by_key[("company_account", company.id)] = label_by_key[("company", company.id)]

        out: list[ApprovalTaskResponse] = []
        for row in rows:
            et = (row.entity_type or "").strip().lower()
            entity_label = label_by_key.get((et, row.entity_id))
            action = (row.action or "").strip()
            action_label = _ACTION_LABELS.get(action) or (
                action.replace("_", " ").strip().title() if action else None
            )
            purpose_bits = [bit for bit in [action_label, entity_label] if bit]
            if not purpose_bits and row.title:
                purpose_bits = [row.title]
            purpose = " · ".join(purpose_bits) if purpose_bits else None
            base = ApprovalTaskResponse.model_validate(row)
            out.append(
                base.model_copy(
                    update={
                        "requested_by_name": (
                            name_by_user.get(row.requested_by) if row.requested_by else None
                        ),
                        "entity_label": entity_label,
                        "purpose": purpose,
                        "action_label": action_label,
                    }
                )
            )
        return out
