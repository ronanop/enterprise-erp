"""TicketEscalationService."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.helpdesk.domain.enums import HdEntityType
from modules.helpdesk.models import HdTicketEscalation
from modules.helpdesk.repository.ticket_escalation_repository import TicketEscalationRepository
from modules.helpdesk.service.document_number_service import DocumentNumberService
from modules.helpdesk.service.engines import TicketEscalationEngine
from modules.helpdesk.service.helpdesk_scope_validator import HelpdeskScopeValidator
from modules.platform.compat.audit_facade import PlatformAuditFacade


class TicketEscalationService:
    def __init__(self, db: Session) -> None:
        self._repo = TicketEscalationRepository(db)
        self._scope = HelpdeskScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = TicketEscalationEngine()
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> HdTicketEscalation:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("TicketEscalationService not found")
        return row

    def create(
        self, ctx: TenantContext, *, branch_id: UUID, company_id: UUID | None = None, **fields
    ):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        doc = self._numbers.generate(
            HdEntityType.ESCALATION, cid, HdTicketEscalation, "document_number"
        )
        return self._repo.create(
            ctx, company_id=cid, branch_id=branch_id, document_number=doc, **fields
        )

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("TicketEscalationService not found")
        return row

    def escalate(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.escalate(row)
        return self._repo.update(ctx, row_id, status=row.status)
