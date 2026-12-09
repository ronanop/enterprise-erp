"""AttachmentService application service."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.document.models import DocDocumentAttachment
from modules.document.repository.document_attachment_repository import DocumentAttachmentRepository
from modules.document.service.document_scope_validator import DocumentScopeValidator
from modules.document.service.engines import DocumentAttachmentEngine
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade


class AttachmentService:
    def __init__(self, db: Session) -> None:
        self._repo = DocumentAttachmentRepository(db)
        self._scope = DocumentScopeValidator(db)
        self._engine = DocumentAttachmentEngine()
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> DocDocumentAttachment:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("AttachmentService not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)

        row = self._repo.create(ctx, company_id=cid, **fields)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="doc_document_attachment",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("AttachmentService not found")
        return row
