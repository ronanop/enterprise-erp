"""Incident ticket repository."""

from datetime import datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from modules.foundation.domain.value_objects import TenantContext
from modules.incident_tickets.models import IncIncidentTicket
from modules.incident_tickets.repository.base import IncScopedRepository, utcnow


class IncidentTicketRepository(IncScopedRepository):
    def __init__(self, db: Session) -> None:
        super().__init__(db)

    def get(self, ctx: TenantContext, row_id: UUID) -> IncIncidentTicket | None:
        stmt = select(IncIncidentTicket).where(
            IncIncidentTicket.id == row_id,
            IncIncidentTicket.is_deleted.is_(False),
        )
        stmt = self.apply_inc_filter(stmt, IncIncidentTicket, ctx)
        return self.db.scalar(stmt)

    def list_rows(
        self,
        ctx: TenantContext,
        company_id: UUID,
        *,
        status: str | None = None,
        priority: str | None = None,
        category: str | None = None,
        q: str | None = None,
        mine: bool = False,
        assigned_to_me: bool = False,
    ) -> list[IncIncidentTicket]:
        stmt = select(IncIncidentTicket).where(
            IncIncidentTicket.company_id == company_id,
            IncIncidentTicket.is_deleted.is_(False),
        )
        stmt = self.apply_inc_filter(stmt, IncIncidentTicket, ctx)
        if status:
            stmt = stmt.where(IncIncidentTicket.status == status)
        if priority:
            stmt = stmt.where(IncIncidentTicket.priority == priority)
        if category:
            stmt = stmt.where(IncIncidentTicket.category == category)
        if mine:
            stmt = stmt.where(IncIncidentTicket.reporter_user_id == ctx.user_id)
        if assigned_to_me:
            stmt = stmt.where(IncIncidentTicket.assigned_user_id == ctx.user_id)
        if q:
            like = f"%{q.strip()}%"
            stmt = stmt.where(
                or_(
                    IncIncidentTicket.subject.ilike(like),
                    IncIncidentTicket.ticket_number.ilike(like),
                    IncIncidentTicket.description.ilike(like),
                    IncIncidentTicket.module_name.ilike(like),
                    IncIncidentTicket.source_id.ilike(like),
                    IncIncidentTicket.contact_name.ilike(like),
                    IncIncidentTicket.contact_email.ilike(like),
                    IncIncidentTicket.department_module.ilike(like),
                    IncIncidentTicket.feedback.ilike(like),
                    IncIncidentTicket.assigned_user_name.ilike(like),
                )
            )
        stmt = stmt.order_by(IncIncidentTicket.created_at.desc())
        return list(self.db.scalars(stmt).all())

    def next_ticket_number(self, company_id: UUID) -> str:
        today = datetime.now(timezone.utc).strftime("%Y%m%d")
        prefix = f"INC-{today}-"
        stmt = (
            select(func.count())
            .select_from(IncIncidentTicket)
            .where(
                IncIncidentTicket.company_id == company_id,
                IncIncidentTicket.ticket_number.like(f"{prefix}%"),
            )
        )
        count = int(self.db.scalar(stmt) or 0)
        return f"{prefix}{count + 1:04d}"

    def create(self, ctx: TenantContext, **fields) -> IncIncidentTicket:
        row = IncIncidentTicket(
            id=uuid4(),
            tenant_id=ctx.tenant_id,
            created_by=ctx.user_id,
            updated_by=ctx.user_id,
            **fields,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields) -> IncIncidentTicket | None:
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

    def soft_delete(self, ctx: TenantContext, row_id: UUID) -> IncIncidentTicket | None:
        row = self.get(ctx, row_id)
        if row is None:
            return None
        row.is_deleted = True
        row.deleted_at = utcnow()
        row.deleted_by = ctx.user_id
        row.updated_at = utcnow()
        row.updated_by = ctx.user_id
        row.version = int(row.version or 1) + 1
        self.db.flush()
        return row
