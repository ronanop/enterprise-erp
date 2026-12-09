"""TicketStatusHistoryService application service."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.helpdesk.models import HdTicketStatusHistory
from modules.helpdesk.repository.ticket_status_history_repository import (
    TicketStatusHistoryRepository,
)
from modules.helpdesk.service.engines import TicketStatusHistoryEngine
from modules.helpdesk.service.helpdesk_scope_validator import HelpdeskScopeValidator
from modules.platform.compat.audit_facade import PlatformAuditFacade


class TicketStatusHistoryService:
    def __init__(self, db: Session) -> None:
        self._repo = TicketStatusHistoryRepository(db)
        self._scope = HelpdeskScopeValidator(db)
        self._engine = TicketStatusHistoryEngine()
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> HdTicketStatusHistory:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("TicketStatusHistoryService not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)

        row = self._repo.create(ctx, company_id=cid, **fields)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="hd_ticket_status_history",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("TicketStatusHistoryService not found")
        return row
