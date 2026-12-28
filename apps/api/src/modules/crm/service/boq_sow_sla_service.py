"""My Jobs SLA: response/attach windows for BOQ·SOW, due windows for all approvals.

Deadlines are stamped from Admin → Approval Settings when tasks are created.
A miss escalates (in-app + email) to the assignee, their manager, and the requester.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from core.exceptions import ConflictException, ForbiddenException
from modules.crm.models import CrmApprovalTask
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_notification_service import notify_crm_user, resolve_user_manager_user_id
from modules.foundation.domain.approval_sla_catalog import APPROVAL_SLA_BY_CRM_ACTION
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.service.approval_sla_service import ApprovalSlaService

SLA_ACTIONS = frozenset({"provide_boq_attachment", "provide_sow_attachment"})
# Legacy defaults kept for unit tests / fallback when settings are disabled mid-flight.
RESPONSE_SLA = timedelta(hours=1)
ATTACH_SLA = timedelta(hours=6)

_LEVEL_RESPONSE_MISSED = 1
_LEVEL_ATTACH_MISSED = 2
_LEVEL_DUE_MISSED = 1


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def sla_deadlines(action: str | None, created_at: datetime | None = None) -> dict[str, datetime]:
    """Legacy helper (hardcoded BOQ/SOW windows). Prefer ApprovalSlaService.deadlines_for."""
    if action not in SLA_ACTIONS:
        return {}
    start = created_at or _utcnow()
    return {"response_due_at": start + RESPONSE_SLA, "due_at": start + ATTACH_SLA}


def _doc_label(task: CrmApprovalTask) -> str:
    if task.action == "provide_boq_attachment":
        return "BOQ"
    if task.action == "provide_sow_attachment":
        return "SOW"
    meta = APPROVAL_SLA_BY_CRM_ACTION.get(task.action or "")
    if meta is not None:
        return meta.label
    return (task.action or "approval").replace("_", " ")


def _href(task: CrmApprovalTask) -> str:
    action = (task.action or "").strip().lower()
    if action == "provide_freight":
        return "/procurement/my-jobs"
    base = "leads" if task.entity_type == "lead" else (
        "opportunities" if task.entity_type == "opportunity" else None
    )
    if base:
        return f"/crm/{base}/{task.entity_id}"
    if task.entity_type == "quote":
        return f"/crm/quotes/{task.entity_id}"
    if task.entity_type == "ovf":
        return f"/crm/ovfs/{task.entity_id}"
    return "/crm/my-jobs"


class BoqSowSlaService:
    def __init__(self, db: Session) -> None:
        self._db = db

    def _siblings(self, task: CrmApprovalTask) -> list[CrmApprovalTask]:
        stmt = select(CrmApprovalTask).where(
            CrmApprovalTask.tenant_id == task.tenant_id,
            CrmApprovalTask.entity_type == task.entity_type,
            CrmApprovalTask.entity_id == task.entity_id,
            CrmApprovalTask.action == task.action,
            CrmApprovalTask.status == "pending",
            CrmApprovalTask.is_deleted.is_(False),
        )
        return list(self._db.scalars(stmt).all())

    def respond(
        self,
        ctx: TenantContext,
        task: CrmApprovalTask,
        *,
        can_submit: bool,
        reason: str | None = None,
    ) -> CrmApprovalTask:
        if task.action not in SLA_ACTIONS:
            raise ConflictException("Only BOQ / SOW attachment tasks take a submit response")
        if task.status != "pending":
            raise ConflictException("This task is already closed")
        is_admin = CrmModuleAdminService(self._db).is_admin(ctx)
        if task.assigned_user_id != ctx.user_id and not is_admin:
            raise ForbiddenException("Only the assignee can respond to this task")
        text = (reason or "").strip()
        if not can_submit and not text:
            raise ConflictException(
                "Say why the document cannot be submitted (call not aligned, questions open...)"
            )
        if task.responded_at is not None:
            raise ConflictException("A response is already recorded for this request")

        now = _utcnow()
        response = "can_submit" if can_submit else "cannot_submit"
        for row in self._siblings(task):
            row.response = response
            row.response_reason = text or None
            row.responded_at = now
            row.updated_by = ctx.user_id
            row.updated_at = now
        self._db.flush()

        doc = _doc_label(task)
        late = task.response_due_at is not None and now > task.response_due_at
        if task.requested_by and task.requested_by != ctx.user_id:
            notify_crm_user(
                self._db,
                tenant_id=ctx.tenant_id,
                recipient_user_id=task.requested_by,
                event_type="crm.boq_sow.response",
                title=f"{doc} {'will be submitted' if can_submit else 'cannot be submitted'} - {task.title}",
                body=(
                    f"Pre-sales {'confirmed they can submit' if can_submit else 'cannot submit'} the {doc}"
                    f"{f': {text}' if text else '.'}"
                    + (" (response was past the SLA)" if late else "")
                ),
                entity_type=task.entity_type,
                entity_id=task.entity_id,
                href=_href(task),
                created_by=ctx.user_id,
            )
        if not can_submit:
            manager = resolve_user_manager_user_id(self._db, ctx.tenant_id, task.assigned_user_id)
            if manager is not None:
                notify_crm_user(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    recipient_user_id=manager,
                    event_type="crm.boq_sow.cannot_submit",
                    title=f"{doc} blocked - {task.title}",
                    body=f"Your team member cannot submit the {doc}: {text}. Review and route it back to Sales.",
                    entity_type=task.entity_type,
                    entity_id=task.entity_id,
                    href=_href(task),
                    created_by=ctx.user_id,
                )
        return task

    def escalate_breaches(self, *, now: datetime | None = None) -> dict[str, int]:
        now = now or _utcnow()
        stmt = select(CrmApprovalTask).where(
            CrmApprovalTask.is_deleted.is_(False),
            CrmApprovalTask.status == "pending",
            or_(
                CrmApprovalTask.due_at.is_not(None),
                CrmApprovalTask.response_due_at.is_not(None),
            ),
        )
        counts = {
            "response_escalations": 0,
            "attach_escalations": 0,
            "due_escalations": 0,
        }
        sla = ApprovalSlaService(self._db)
        for task in self._db.scalars(stmt).all():
            if task.assigned_role == "admin_copy":
                continue
            settings = sla.get_item_for_action(task.tenant_id, task.action)
            if settings is not None and not settings.get("enabled", True):
                continue
            alert_email = True if settings is None else bool(settings.get("alert_email", True))
            alert_in_app = True if settings is None else bool(settings.get("alert_in_app", True))

            if task.action in SLA_ACTIONS:
                attach_missed = task.due_at is not None and now > task.due_at
                response_missed = (
                    task.responded_at is None
                    and task.response_due_at is not None
                    and now > task.response_due_at
                )
                if attach_missed and task.escalation_level < _LEVEL_ATTACH_MISSED:
                    self._escalate(
                        task,
                        level=_LEVEL_ATTACH_MISSED,
                        now=now,
                        kind="attach",
                        alert_email=alert_email,
                        alert_in_app=alert_in_app,
                    )
                    counts["attach_escalations"] += 1
                elif response_missed and task.escalation_level < _LEVEL_RESPONSE_MISSED:
                    self._escalate(
                        task,
                        level=_LEVEL_RESPONSE_MISSED,
                        now=now,
                        kind="response",
                        alert_email=alert_email,
                        alert_in_app=alert_in_app,
                    )
                    counts["response_escalations"] += 1
                continue

            due_missed = task.due_at is not None and now > task.due_at
            if due_missed and task.escalation_level < _LEVEL_DUE_MISSED:
                self._escalate(
                    task,
                    level=_LEVEL_DUE_MISSED,
                    now=now,
                    kind="due",
                    alert_email=alert_email,
                    alert_in_app=alert_in_app,
                )
                counts["due_escalations"] += 1
        self._db.flush()
        return counts

    def _escalate(
        self,
        task: CrmApprovalTask,
        *,
        level: int,
        now: datetime,
        kind: str,
        alert_email: bool,
        alert_in_app: bool,
    ) -> None:
        label = _doc_label(task)
        due_txt = task.due_at.strftime("%d %b %Y %H:%M") if task.due_at else "—"
        resp_txt = (
            task.response_due_at.strftime("%d %b %Y %H:%M") if task.response_due_at else "—"
        )
        if kind == "attach":
            title = f"Time breach — {label} overdue - {task.title}"
            body = f"The {label} was due by {due_txt} and is still not completed. Please action it immediately."
        elif kind == "response":
            title = f"Time breach — no response on {label} - {task.title}"
            body = (
                f"Pre-sales has not confirmed whether they can submit within the response window "
                f"(due {resp_txt})."
            )
        else:
            title = f"Time breach — {label} - {task.title}"
            body = (
                f"This approval was due by {due_txt} and is still pending. "
                "You did not complete it within the configured SLA."
            )
        if task.response_reason:
            body += f" Last response: {task.response_reason}"

        recipients: set[UUID] = set()
        manager = resolve_user_manager_user_id(self._db, task.tenant_id, task.assigned_user_id)
        if manager is not None:
            recipients.add(manager)
        if task.requested_by is not None:
            recipients.add(task.requested_by)
        if task.assigned_user_id is not None:
            recipients.add(task.assigned_user_id)

        href = _href(task)
        if alert_in_app:
            for user_id in recipients:
                notify_crm_user(
                    self._db,
                    tenant_id=task.tenant_id,
                    recipient_user_id=user_id,
                    event_type="crm.approval.sla_breach",
                    title=title,
                    body=body,
                    entity_type=task.entity_type,
                    entity_id=task.entity_id,
                    href=href,
                    digest_key=f"{task.id}:sla:{level}",
                )

        if alert_email and recipients:
            from modules.crm.service.crm_email_notification_service import (
                CrmEmailNotificationService,
                entity_record_url,
            )

            mail = CrmEmailNotificationService(self._db)
            record_url = entity_record_url(task.entity_type, task.entity_id)
            for user_id in recipients:
                mail.notify_sla_breach(
                    tenant_id=task.tenant_id,
                    recipient_user_id=user_id,
                    approval_type=label,
                    record_title=task.title,
                    due_at_label=due_txt if kind != "response" else resp_txt,
                    remarks=body,
                    record_url=record_url,
                    created_by=None,
                    entity_type=task.entity_type,
                    entity_id=task.entity_id,
                )

        task.escalation_level = level
        task.escalated_at = now
        task.priority = "high"
