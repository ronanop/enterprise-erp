"""KnowledgeArticleService."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.helpdesk.domain.enums import HdEntityType
from modules.helpdesk.models import HdKnowledgeArticle
from modules.helpdesk.repository.knowledge_article_repository import KnowledgeArticleRepository
from modules.helpdesk.service.document_number_service import DocumentNumberService
from modules.helpdesk.service.engines import KnowledgeArticleEngine
from modules.helpdesk.service.helpdesk_scope_validator import HelpdeskScopeValidator
from modules.platform.compat.audit_facade import PlatformAuditFacade


class KnowledgeArticleService:
    def __init__(self, db: Session) -> None:
        self._repo = KnowledgeArticleRepository(db)
        self._scope = HelpdeskScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = KnowledgeArticleEngine()
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> HdKnowledgeArticle:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("KnowledgeArticleService not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        doc = self._numbers.generate(
            HdEntityType.ARTICLE, cid, HdKnowledgeArticle, "document_number"
        )
        return self._repo.create(ctx, company_id=cid, document_number=doc, **fields)

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("KnowledgeArticleService not found")
        return row

    def submit(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.submit(row)
        return self._repo.update(ctx, row_id, status=row.status)

    def approve(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.approve(row)
        return self._repo.update(ctx, row_id, status=row.status)

    def publish(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.publish(row)
        return self._repo.update(ctx, row_id, status=row.status)
