"""IncidentTicketService — Excel import, assign/send, solve/reply-back."""

from __future__ import annotations

import base64
import html
import re
from datetime import datetime
from io import BytesIO
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.config import settings
from core.exceptions import (
    AppException,
    ConflictException,
    ForbiddenException,
    NotFoundException,
    ValidationException,
)
from modules.foundation.domain.erp_modules import ADMIN_USER_TYPES, MODULE_ROLE_MEMBER
from modules.foundation.domain.value_objects import TenantContext
from modules.foundation.models.security import SecUser
from modules.foundation.repository.user_module_repository import UserModuleRepository
from modules.foundation.service.audit_service import AuditService
from modules.incident_tickets.models import IncIncidentTicket
from modules.incident_tickets.repository.base import IncScopedRepository, utcnow
from modules.incident_tickets.repository.incident_ticket_repository import IncidentTicketRepository

MODULE_KEY = "incident-tickets"
ALLOWED_PRIORITIES = frozenset({"low", "medium", "high", "urgent"})
ALLOWED_STATUSES = frozenset({"open", "in_progress", "resolved", "closed"})
ALLOWED_CATEGORIES = frozenset({"login", "system", "data", "ui", "module", "other"})

# Incident Tickets assign dropdown — fixed ops team (not full HRMS roster).
INCIDENT_ASSIGNEE_EMAILS = frozenset(
    {
        "akshay@vyuha.ai",
        "rishabh.gaur@vyuha.ai",
        "shreya@vyuha.ai",
        "anuja@vyuha.ai",
        "kapil.budhlakoti@vyuha.ai",
        "anil2@vyuha.ai",
        "moksh@vyuha.ai",
        "jaideep@vyuha.ai",
        "vanshdeep@vyuha.ai",
    }
)

# Fixed Excel headers (aliases accepted after normalize)
_HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "source_id": ("id", "source id", "ticket id", "feedback id"),
    "start_time": ("start time", "start", "started at", "start_time"),
    "completion_time": (
        "completion time",
        "complete time",
        "completed time",
        "end time",
        "completion_time",
    ),
    "contact_email": ("email", "e mail", "mail", "contact email", "user email"),
    "contact_name": ("name", "contact name", "user name", "full name"),
    "department_module": (
        "department and module",
        "department & module",
        "department module",
        "department",
        "module",
        "department_module",
    ),
    "feedback": ("feedback", "comments", "comment", "remarks", "description", "issue"),
    "feedback_attachment": (
        "feedback attachment",
        "attachment",
        "attachments",
        "feedback_attachment",
        "file",
    ),
    "name_one": ("name one", "name 1", "name1", "secondary name", "name_one"),
    # legacy optional columns still accepted
    "subject": ("subject", "title", "problem", "summary", "ticket subject"),
    "category": ("category", "type", "issue type", "ticket category"),
    "priority": ("priority", "severity", "urgency"),
}

_MAX_IMPORT_ROWS = 500
_FIXED_TEMPLATE_HEADERS = [
    "ID",
    "Start Time",
    "Completion Time",
    "Email",
    "Name",
    "Department and Module",
    "Feedback",
    "Name One",
]


def _norm_header(value: Any) -> str:
    text = str(value or "").strip().lower()
    text = re.sub(r"[\s_\-]+", " ", text)
    return text.strip()


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.isoformat(sep=" ", timespec="seconds")
    return str(value).strip()


def _map_headers(header_row: list[Any]) -> dict[str, int]:
    normalized = [_norm_header(h) for h in header_row]
    mapping: dict[str, int] = {}
    for field, aliases in _HEADER_ALIASES.items():
        for idx, header in enumerate(normalized):
            if header in aliases and field not in mapping:
                mapping[field] = idx
                break
    return mapping


def _pick(cells: list[Any], mapping: dict[str, int], field: str) -> str:
    if field not in mapping:
        return ""
    idx = mapping[field]
    if idx >= len(cells):
        return ""
    return _cell_text(cells[idx])


def _escape(value: str | None) -> str:
    return html.escape(value or "—")


class IncidentTicketService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = IncidentTicketRepository(db)
        self._audit = AuditService(db)
        self._modules = UserModuleRepository(db)

    def _notification_service(self):
        # Lazy import avoids circular foundation ↔ platform notify wiring.
        from modules.foundation.service.notification_service import NotificationService

        return NotificationService(self._db)

    def is_erp_admin(self, ctx: TenantContext) -> bool:
        return ctx.user_type in ADMIN_USER_TYPES

    def has_module_access(self, ctx: TenantContext) -> bool:
        if self.is_erp_admin(ctx):
            return True
        return (
            self._modules.get_assignment(ctx.tenant_id, ctx.user_id, MODULE_KEY) is not None
        )

    def is_module_admin(self, ctx: TenantContext) -> bool:
        if self.is_erp_admin(ctx):
            return True
        return self._modules.is_module_admin(ctx.tenant_id, ctx.user_id, MODULE_KEY)

    def require_module_access(self, ctx: TenantContext) -> None:
        if not self.has_module_access(ctx):
            raise ForbiddenException(
                "Incident Tickets module is not assigned to you. Ask an admin to grant access."
            )

    def require_module_admin(self, ctx: TenantContext) -> None:
        if not self.is_module_admin(ctx):
            raise ForbiddenException(
                "Only Incident Tickets module admins can perform this action"
            )

    def _ensure_module_membership(self, ctx: TenantContext, user: SecUser) -> None:
        """Grant Incident Tickets module membership so assignee can open the sidebar."""
        if user.user_type in ADMIN_USER_TYPES:
            return
        existing = self._modules.get_assignment(ctx.tenant_id, user.id, MODULE_KEY)
        if existing is not None:
            return
        self._modules.add_member(
            tenant_id=ctx.tenant_id,
            user_id=user.id,
            module_key=MODULE_KEY,
            assigned_by=ctx.user_id,
            role=MODULE_ROLE_MEMBER,
        )

    def list(
        self,
        ctx: TenantContext,
        *,
        company_id: UUID | None = None,
        status: str | None = None,
        priority: str | None = None,
        category: str | None = None,
        q: str | None = None,
        mine: bool = False,
        assigned_to_me: bool = False,
    ) -> list[IncIncidentTicket]:
        self.require_module_access(ctx)
        cid = IncScopedRepository.resolve_company_id(ctx, company_id)
        # Module members (assignees) only see tickets assigned to them.
        if not self.is_module_admin(ctx):
            assigned_to_me = True
            mine = False
        return self._repo.list_rows(
            ctx,
            cid,
            status=status,
            priority=priority,
            category=category,
            q=q,
            mine=mine,
            assigned_to_me=assigned_to_me,
        )

    def get(self, ctx: TenantContext, row_id: UUID) -> IncIncidentTicket:
        self.require_module_access(ctx)
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Incident ticket not found")
        if not self.is_module_admin(ctx) and row.assigned_user_id != ctx.user_id:
            raise ForbiddenException("You can only view tickets assigned to you")
        return row

    @staticmethod
    def _is_incident_assignee_email(email: str | None) -> bool:
        return (email or "").strip().lower() in INCIDENT_ASSIGNEE_EMAILS

    def _filter_incident_assignees(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = [row for row in rows if self._is_incident_assignee_email(str(row.get("email") or ""))]
        out.sort(key=lambda item: str(item.get("display_name") or "").lower())
        return out

    def list_assignees(self, ctx: TenantContext) -> list[dict[str, Any]]:
        """Only the fixed Incident Tickets ops team — HRMS API first, synced ERP logins as fallback."""
        self.require_module_access(ctx)

        remote = self._assignees_from_remote_hrms(ctx)
        filtered = self._filter_incident_assignees(remote)
        if filtered:
            return filtered
        return self._assignees_from_synced_users(ctx)

    def _assignees_from_synced_users(self, ctx: TenantContext) -> list[dict[str, Any]]:
        """Allowlisted ops users already synced into ERP (no live HRMS round-trip)."""
        from sqlalchemy import func

        from modules.master_data.published import EmployeeRead

        stmt = (
            select(SecUser, EmployeeRead.employee_code)
            .outerjoin(
                EmployeeRead,
                (EmployeeRead.user_id == SecUser.id)
                & (EmployeeRead.tenant_id == ctx.tenant_id)
                & (EmployeeRead.is_deleted.is_(False)),
            )
            .where(
                SecUser.tenant_id == ctx.tenant_id,
                SecUser.is_deleted.is_(False),
                SecUser.status != "inactive",
                func.lower(SecUser.email).in_(tuple(INCIDENT_ASSIGNEE_EMAILS)),
            )
            .order_by(SecUser.display_name.asc())
        )
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for user, code in self._db.execute(stmt).all():
            email = (user.email or "").strip().lower()
            if not email or email in seen:
                continue
            seen.add(email)
            out.append(
                {
                    "id": user.id,
                    "display_name": (user.display_name or "").strip() or email,
                    "email": (user.email or email).strip(),
                    "employee_code": (code or "").strip() or None,
                }
            )
        return out

    def _assignees_from_remote_hrms(self, ctx: TenantContext) -> list[dict[str, Any]]:
        """Fetch employees from configured HRMS API and ensure ERP logins exist."""
        import secrets

        from sqlalchemy import func

        from core.exceptions import ConflictException
        from modules.foundation.service.hrms_integration_settings_service import (
            HrmsIntegrationSettingsService,
        )
        from modules.foundation.service.hrms_user_directory import is_placeholder_email
        from modules.foundation.service.user_service import UserService

        hrms = HrmsIntegrationSettingsService(self._db)
        view = hrms.get(ctx.tenant_id)
        if not view.has_api_key:
            return []

        try:
            # Full roster for the assign dropdown (ignore sync watermark).
            first, total, _ = hrms._fetch_page(ctx.tenant_id, page=1, updated_since=None)
            page_size = view.page_size
            remote_rows = list(first)
            pages = max(1, (total + page_size - 1) // page_size)
            for page in range(2, pages + 1):
                rows, _, _ = hrms._fetch_page(
                    ctx.tenant_id, page=page, updated_since=None
                )
                remote_rows.extend(rows)
        except Exception:
            return []

        users_svc = UserService(self._db)
        onboarded = frozenset({"active", "probation", "on_leave", "notice_period"})
        out: list[dict[str, Any]] = []
        seen: set[str] = set()

        for row in remote_rows:
            data = row.get("data") if isinstance(row, dict) else None
            if not isinstance(data, dict):
                continue
            email = str(data.get("email") or "").strip().lower()
            if not email or is_placeholder_email(email) or email in seen:
                continue
            status = str(data.get("status") or "active").strip().lower()
            if status and status not in onboarded:
                continue
            code = str(data.get("employee_code") or "").strip() or None
            name = (
                str(data.get("name") or "").strip()
                or f"{data.get('first_name') or ''} {data.get('last_name') or ''}".strip()
                or email
            )

            user = self._db.scalar(
                select(SecUser)
                .where(
                    SecUser.tenant_id == ctx.tenant_id,
                    func.lower(SecUser.email) == email,
                )
                .order_by(SecUser.is_deleted.asc(), SecUser.created_at.asc())
                .limit(1)
            )
            if user is None:
                try:
                    created = users_svc.create_user(
                        tenant_id=ctx.tenant_id,
                        email=email,
                        password=f"Hr0!{secrets.token_urlsafe(24)}",
                        display_name=name[:255],
                        user_type="employee",
                        created_by=ctx.user_id,
                    )
                    user = self._db.get(SecUser, created.id)
                except ConflictException:
                    user = self._db.scalar(
                        select(SecUser).where(
                            SecUser.tenant_id == ctx.tenant_id,
                            func.lower(SecUser.email) == email,
                        )
                    )
            if user is None:
                continue

            changed = False
            if user.is_deleted:
                user.is_deleted = False
                user.deleted_at = None
                user.deleted_by = None
                changed = True
            if user.status == "inactive":
                user.status = "active"
                changed = True
            if name and user.display_name != name:
                user.display_name = name[:255]
                changed = True
            if changed:
                self._db.flush()

            seen.add(email)
            out.append(
                {
                    "id": user.id,
                    "display_name": (user.display_name or "").strip() or email,
                    "email": (user.email or email).strip(),
                    "employee_code": code,
                }
            )

        out.sort(key=lambda item: str(item["display_name"]).lower())
        return out

    def create(
        self,
        ctx: TenantContext,
        *,
        subject: str,
        description: str,
        company_id: UUID | None = None,
        category: str | None = None,
        priority: str | None = None,
        module_name: str | None = None,
        reporter_name: str | None = None,
        status: str | None = None,
        source_id: str | None = None,
        start_time: str | None = None,
        completion_time: str | None = None,
        contact_email: str | None = None,
        contact_name: str | None = None,
        department_module: str | None = None,
        feedback: str | None = None,
        name_one: str | None = None,
    ) -> IncIncidentTicket:
        self.require_module_admin(ctx)
        cid = IncScopedRepository.resolve_company_id(ctx, company_id)
        subject_clean = (subject or "").strip()
        description_clean = (description or "").strip()
        if not subject_clean:
            raise AppException("Subject is required")
        if not description_clean:
            raise AppException("Description is required")

        cat = (category or "other").strip().lower()
        pri = (priority or "medium").strip().lower()
        st = (status or "open").strip().lower()
        if cat not in ALLOWED_CATEGORIES:
            raise AppException(f"Invalid category: {cat}")
        if pri not in ALLOWED_PRIORITIES:
            raise AppException(f"Invalid priority: {pri}")
        if st not in ALLOWED_STATUSES:
            raise AppException(f"Invalid status: {st}")

        dept = (department_module or "").strip()[:255] or None
        ticket_number = self._repo.next_ticket_number(cid)
        row = self._repo.create(
            ctx,
            company_id=cid,
            ticket_number=ticket_number,
            subject=subject_clean[:255],
            description=description_clean,
            category=cat,
            priority=pri,
            status=st,
            module_name=(module_name or dept or "").strip()[:100] or None,
            reporter_user_id=ctx.user_id,
            reporter_name=(reporter_name or "").strip()[:200] or None,
            source_id=(source_id or "").strip()[:100] or None,
            start_time=(start_time or "").strip()[:100] or None,
            completion_time=(completion_time or "").strip()[:100] or None,
            contact_email=(contact_email or "").strip()[:255] or None,
            contact_name=(contact_name or "").strip()[:200] or None,
            department_module=dept,
            feedback=(feedback or "").strip() or None,
            feedback_attachment=None,
            name_one=(name_one or "").strip()[:200] or None,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="inc_incident_ticket",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> IncIncidentTicket:
        self.require_module_admin(ctx)
        existing = self.get(ctx, row_id)
        is_closed = existing.status in {"resolved", "closed"} or existing.solved_at is not None
        if is_closed:
            raise ConflictException("Closed tickets cannot be edited")
        # After assign, ticket fields are locked — only status (e.g. close) may change.
        if existing.assigned_user_id is not None:
            locked_keys = {
                k
                for k in fields
                if k
                not in {
                    "status",
                    "solved_at",
                    "solved_by",
                    "resolution_notes",
                    "reply_message",
                }
            }
            if locked_keys:
                raise ConflictException(
                    "Assigned tickets cannot be edited — reassign or update status only"
                )
        # Never accept / refresh feedback attachment via API.
        fields.pop("feedback_attachment", None)
        if "category" in fields and fields["category"] is not None:
            cat = str(fields["category"]).strip().lower()
            if cat not in ALLOWED_CATEGORIES:
                raise AppException(f"Invalid category: {cat}")
            fields["category"] = cat
        if "priority" in fields and fields["priority"] is not None:
            pri = str(fields["priority"]).strip().lower()
            if pri not in ALLOWED_PRIORITIES:
                raise AppException(f"Invalid priority: {pri}")
            fields["priority"] = pri
        if "status" in fields and fields["status"] is not None:
            st = str(fields["status"]).strip().lower()
            if st not in ALLOWED_STATUSES:
                raise AppException(f"Invalid status: {st}")
            fields["status"] = st
            # Closing/resolving via admin edit stamps close time once.
            if st in {"resolved", "closed"} and existing.solved_at is None:
                fields.setdefault("solved_at", utcnow())
                fields.setdefault("solved_by", ctx.user_id)
        if "subject" in fields and fields["subject"] is not None:
            subject = str(fields["subject"]).strip()
            if not subject:
                raise AppException("Subject is required")
            fields["subject"] = subject[:255]
        if "description" in fields and fields["description"] is not None:
            description = str(fields["description"]).strip()
            if not description:
                raise AppException("Description is required")
            fields["description"] = description
        if "module_name" in fields and fields["module_name"] is not None:
            module_name = str(fields["module_name"]).strip()
            fields["module_name"] = module_name[:100] or None
        if "resolution_notes" in fields and fields["resolution_notes"] is not None:
            notes = str(fields["resolution_notes"]).strip()
            fields["resolution_notes"] = notes or None
        for key, limit in (
            ("source_id", 100),
            ("start_time", 100),
            ("completion_time", 100),
            ("contact_email", 255),
            ("contact_name", 200),
            ("department_module", 255),
            ("name_one", 200),
        ):
            if key in fields and fields[key] is not None:
                text = str(fields[key]).strip()
                fields[key] = text[:limit] or None
        if "feedback" in fields and fields["feedback"] is not None:
            text = str(fields["feedback"]).strip()
            fields["feedback"] = text or None

        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("Incident ticket not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="inc_incident_ticket",
            entity_id=row.id,
            operation="update",
            performed_by=ctx.user_id,
        )
        return row

    def delete(self, ctx: TenantContext, row_id: UUID) -> IncIncidentTicket:
        self.require_module_admin(ctx)
        self.get(ctx, row_id)
        deleted = self._repo.soft_delete(ctx, row_id)
        if deleted is None:
            raise NotFoundException("Incident ticket not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="inc_incident_ticket",
            entity_id=deleted.id,
            operation="delete",
            performed_by=ctx.user_id,
        )
        return deleted

    def assign_and_send(
        self,
        ctx: TenantContext,
        row_id: UUID,
        *,
        assignee_user_id: UUID,
        note: str | None = None,
    ) -> IncIncidentTicket:
        self.require_module_admin(ctx)
        row = self.get(ctx, row_id)
        if row.status in {"resolved", "closed"} or row.solved_at is not None:
            raise ConflictException("Closed tickets cannot be reassigned")
        user = self._db.scalar(
            select(SecUser).where(
                SecUser.id == assignee_user_id,
                SecUser.tenant_id == ctx.tenant_id,
                SecUser.is_deleted.is_(False),
            )
        )
        if user is None:
            raise NotFoundException("Assignee user not found")
        email = (user.email or "").strip()
        if not email:
            raise ValidationException("Selected user has no email address")
        if not self._is_incident_assignee_email(email):
            raise ValidationException(
                "Assignee must be one of the Incident Tickets ops team members"
            )

        # Ensure assignee can open Incident Tickets in ERP after mail is sent.
        self._ensure_module_membership(ctx, user)

        display = (user.display_name or "").strip() or email
        now = utcnow()
        note_clean = (note or "").strip() or None
        row = self._repo.update(
            ctx,
            row_id,
            assigned_user_id=user.id,
            assigned_user_name=display[:200],
            assigned_user_email=email[:255],
            assigned_at=now,
            assigned_by=ctx.user_id,
            status="in_progress" if row.status == "open" else row.status,
            resolution_notes=note_clean if note_clean else row.resolution_notes,
        )
        if row is None:
            raise NotFoundException("Incident ticket not found")

        from shared.email_utils import email_app_url

        ticket_url = email_app_url(f"/incident-tickets/{row.id}")
        body = self._build_assign_email_html(
            row,
            note=note_clean,
            assigned_by_name=None,
            ticket_url=ticket_url,
        )
        try:
            self._notification_service().send_email(
                tenant_id=ctx.tenant_id,
                to_address=email,
                subject=f"[Incident] {row.ticket_number} assigned to you",
                body_html=body,
                event_type="incident_ticket.assigned",
                payload_json={
                    "ticket_id": str(row.id),
                    "ticket_number": row.ticket_number,
                    "assignee_user_id": str(user.id),
                },
                created_by=ctx.user_id,
            )
        except Exception as exc:  # noqa: BLE001
            raise AppException(f"Ticket assigned but email failed: {exc}") from exc

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="inc_incident_ticket",
            entity_id=row.id,
            operation="assign",
            performed_by=ctx.user_id,
        )
        return row

    def solve_and_reply(
        self,
        ctx: TenantContext,
        row_id: UUID,
        *,
        reply_message: str,
        mark_solved: bool = True,
    ) -> IncIncidentTicket:
        self.require_module_access(ctx)
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Incident ticket not found")
        if row.assigned_user_id != ctx.user_id and not self.is_module_admin(ctx):
            raise ForbiddenException("Only the assigned user can Revert Back on this ticket")

        reply = (reply_message or "").strip()
        if not reply:
            raise ValidationException("Write what you did in the mail description before sending")

        contact = (row.contact_email or "").strip()
        if not contact:
            raise ValidationException(
                "This ticket has no contact Email from Excel — cannot send Revert Back mail"
            )

        now = utcnow()
        fields: dict[str, Any] = {
            "reply_message": reply,
            "resolution_notes": reply,
            # Close time = first Revert Back mail (or mark-solved / status close).
            "solved_at": row.solved_at or now,
            "solved_by": row.solved_by or ctx.user_id,
        }
        if mark_solved:
            fields["status"] = "resolved"

        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("Incident ticket not found")

        subject_prefix = "Resolved" if mark_solved else "Update"
        body = self._build_reply_email_html(row, reply=reply, mark_solved=mark_solved)
        try:
            self._notification_service().send_email(
                tenant_id=ctx.tenant_id,
                to_address=contact,
                subject=f"[Incident {subject_prefix}] {row.ticket_number}",
                body_html=body,
                event_type="incident_ticket.reply",
                payload_json={
                    "ticket_id": str(row.id),
                    "ticket_number": row.ticket_number,
                    "contact_email": contact,
                    "mark_solved": mark_solved,
                },
                created_by=ctx.user_id,
            )
        except Exception as exc:  # noqa: BLE001
            raise AppException(f"Revert Back saved but email failed: {exc}") from exc

        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="inc_incident_ticket",
            entity_id=row.id,
            operation="solve" if mark_solved else "reply",
            performed_by=ctx.user_id,
        )
        return row

    def build_import_template_xlsx(self) -> bytes:
        from openpyxl import Workbook

        wb = Workbook()
        ws = wb.active
        ws.title = "Incident Tickets"
        ws.append(_FIXED_TEMPLATE_HEADERS)
        ws.append(
            [
                "FB-1001",
                "2026-03-01 09:00",
                "2026-03-01 09:15",
                "user@example.com",
                "Riya Sharma",
                "Finance / AR",
                "Unable to export customer statement PDF.",
                "Support Desk",
            ]
        )
        ws.append(
            [
                "FB-1002",
                "2026-03-02 11:20",
                "2026-03-02 11:45",
                "ops@example.com",
                "Amit Verma",
                "HR / Leave",
                "Leave balance shows wrong days after approval.",
                "",
            ]
        )
        buf = BytesIO()
        wb.save(buf)
        return buf.getvalue()

    def import_from_excel(
        self,
        ctx: TenantContext,
        *,
        content: bytes | None = None,
        content_base64: str | None = None,
        company_id: UUID | None = None,
        reporter_name: str | None = None,
    ) -> dict[str, Any]:
        self.require_module_admin(ctx)
        raw = content
        if raw is None and content_base64:
            try:
                raw = base64.b64decode(content_base64, validate=False)
            except Exception as exc:  # noqa: BLE001
                raise AppException("Invalid Excel content encoding") from exc
        if not raw:
            raise AppException("Excel file is required")

        try:
            from openpyxl import load_workbook
        except ImportError as exc:  # pragma: no cover
            raise AppException("Excel support is not installed on the server") from exc

        try:
            wb = load_workbook(BytesIO(raw), data_only=True, read_only=True)
        except Exception as exc:  # noqa: BLE001
            raise AppException("Could not read Excel file. Upload a valid .xlsx file.") from exc

        ws = wb.worksheets[0]
        rows_iter = ws.iter_rows(values_only=True)
        try:
            header_row = next(rows_iter)
        except StopIteration as exc:
            raise AppException("Excel sheet is empty") from exc

        mapping = _map_headers(list(header_row or []))
        has_fixed = any(
            key in mapping
            for key in (
                "source_id",
                "contact_email",
                "contact_name",
                "feedback",
                "department_module",
            )
        )
        if not has_fixed and "subject" not in mapping:
            raise AppException(
                "Excel must include fixed headers: ID, Start Time, Completion Time, Email, "
                "Name, Department and Module, Feedback, Name One"
            )

        default_reporter = (reporter_name or "").strip() or None
        created: list[IncIncidentTicket] = []
        errors: list[dict[str, Any]] = []
        scanned = 0

        for excel_row_number, values in enumerate(rows_iter, start=2):
            cells = list(values or [])
            if not any(_cell_text(c) for c in cells):
                continue
            scanned += 1
            if scanned > _MAX_IMPORT_ROWS:
                errors.append(
                    {
                        "row": excel_row_number,
                        "error": f"Import limit is {_MAX_IMPORT_ROWS} data rows per file",
                    }
                )
                break

            source_id = _pick(cells, mapping, "source_id")
            start_time = _pick(cells, mapping, "start_time")
            completion_time = _pick(cells, mapping, "completion_time")
            contact_email = _pick(cells, mapping, "contact_email")
            contact_name = _pick(cells, mapping, "contact_name")
            department_module = _pick(cells, mapping, "department_module")
            feedback = _pick(cells, mapping, "feedback")
            name_one = _pick(cells, mapping, "name_one")
            legacy_subject = _pick(cells, mapping, "subject")
            category = _pick(cells, mapping, "category") or "other"
            priority = _pick(cells, mapping, "priority") or "medium"

            subject = legacy_subject
            if not subject:
                if contact_name and source_id:
                    subject = f"{contact_name} — {source_id}"
                elif source_id:
                    subject = f"Feedback {source_id}"
                elif contact_name:
                    subject = f"Feedback from {contact_name}"
                elif feedback:
                    subject = feedback[:80]
                else:
                    subject = f"Excel row {excel_row_number}"

            description_parts = []
            if feedback:
                description_parts.append(feedback)
            else:
                description_parts.append("Imported from Excel (no Feedback text).")
            meta_lines = [
                f"ID: {source_id or '—'}",
                f"Start Time: {start_time or '—'}",
                f"Completion Time: {completion_time or '—'}",
                f"Email: {contact_email or '—'}",
                f"Name: {contact_name or '—'}",
                f"Department and Module: {department_module or '—'}",
                f"Name One: {name_one or '—'}",
            ]
            description = "\n\n".join(
                [
                    "\n".join(description_parts),
                    "— Excel fields —",
                    "\n".join(meta_lines),
                ]
            )

            try:
                ticket = self.create(
                    ctx,
                    company_id=company_id,
                    subject=subject,
                    description=description,
                    category=category,
                    priority=priority,
                    module_name=department_module or None,
                    reporter_name=contact_name or default_reporter,
                    source_id=source_id or None,
                    start_time=start_time or None,
                    completion_time=completion_time or None,
                    contact_email=contact_email or None,
                    contact_name=contact_name or None,
                    department_module=department_module or None,
                    feedback=feedback or None,
                    name_one=name_one or None,
                )
                created.append(ticket)
            except AppException as exc:
                errors.append({"row": excel_row_number, "error": str(exc.message)})
            except Exception as exc:  # noqa: BLE001
                errors.append({"row": excel_row_number, "error": str(exc)})

        return {
            "created_count": len(created),
            "error_count": len(errors),
            "created": created,
            "errors": errors,
        }

    def _build_assign_email_html(
        self,
        row: IncIncidentTicket,
        *,
        note: str | None,
        assigned_by_name: str | None,
        ticket_url: str | None = None,
    ) -> str:
        _ = assigned_by_name
        note_block = (
            f"<p><strong>Note:</strong> {_escape(note)}</p>" if note else ""
        )
        link_block = (
            f'<p><a href="{_escape(ticket_url)}">Open this ticket in ERP → Incident Tickets</a></p>'
            if ticket_url
            else ""
        )
        return f"""
        <div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#111">
          <p>A ticket has been assigned to you.</p>
          <p><strong>Ticket:</strong> {_escape(row.ticket_number)} — {_escape(row.subject)}</p>
          <table cellpadding="6" cellspacing="0" style="border-collapse:collapse">
            <tr><td><strong>ID</strong></td><td>{_escape(row.source_id)}</td></tr>
            <tr><td><strong>Start Time</strong></td><td>{_escape(row.start_time)}</td></tr>
            <tr><td><strong>Completion Time</strong></td><td>{_escape(row.completion_time)}</td></tr>
            <tr><td><strong>Email</strong></td><td>{_escape(row.contact_email)}</td></tr>
            <tr><td><strong>Name</strong></td><td>{_escape(row.contact_name)}</td></tr>
            <tr><td><strong>Department and Module</strong></td><td>{_escape(row.department_module)}</td></tr>
            <tr><td><strong>Feedback</strong></td><td>{_escape(row.feedback)}</td></tr>
            <tr><td><strong>Name One</strong></td><td>{_escape(row.name_one)}</td></tr>
          </table>
          {note_block}
          {link_block}
          <p>In ERP → Incident Tickets you can open this ticket and use <strong>Revert Back</strong>
             to email what you did.</p>
        </div>
        """

    def _build_reply_email_html(
        self,
        row: IncIncidentTicket,
        *,
        reply: str,
        mark_solved: bool,
    ) -> str:
        status_line = (
            "This ticket has been marked as solved."
            if mark_solved
            else "Here is an update on your ticket."
        )
        return f"""
        <div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#111">
          <p>Hello {_escape(row.contact_name)},</p>
          <p>{status_line}</p>
          <p><strong>Ticket:</strong> {_escape(row.ticket_number)}
             (ID: {_escape(row.source_id)})</p>
          <p><strong>Your feedback:</strong><br/>{_escape(row.feedback)}</p>
          <p><strong>Update from
             ({_escape(row.assigned_user_name)}):</strong><br/>{_escape(reply)}</p>
        </div>
        """
