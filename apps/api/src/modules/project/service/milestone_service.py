"""MilestoneService application service."""

from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.project.domain.enums import PrjEntityType
from modules.project.models import PrjProjectMilestone
from modules.project.repository.project_milestone_repository import ProjectMilestoneRepository
from modules.project.service.document_number_service import DocumentNumberService
from modules.project.service.engines import ProjectMilestoneEngine
from modules.project.service.project_assignment_scope import ProjectAssignmentScope
from modules.project.service.project_scope_validator import ProjectScopeValidator


class MilestoneService:
    def __init__(self, db: Session) -> None:
        self._repo = ProjectMilestoneRepository(db)
        self._scope = ProjectScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = ProjectMilestoneEngine()
        self._audit = PlatformAuditFacade(db)
        self._assignment = ProjectAssignmentScope(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        rows = self._repo.list_rows(ctx, cid)
        return self._assignment.filter_project_child_rows(ctx, cid, rows)

    def get(self, ctx: TenantContext, row_id: UUID) -> PrjProjectMilestone:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("MilestoneService not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        if not fields.get("milestone_code"):
            fields["milestone_code"] = self._numbers.generate(
                PrjEntityType.PROJECT_MILESTONE, cid, PrjProjectMilestone, "milestone_code"
            )

        row = self._repo.create(ctx, company_id=cid, **fields)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="prj_project_milestone",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("MilestoneService not found")
        return row
