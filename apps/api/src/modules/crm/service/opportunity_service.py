"""Opportunity and pipeline services."""

from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import ConflictException, NotFoundException
from modules.crm.domain.enums import CrmEntityType, OpportunityStatus
from modules.crm.models import CrmOpportunity, CrmPipeline
from modules.crm.repository.opportunity_repository import OpportunityRepository
from modules.crm.repository.opportunity_stage_repository import OpportunityStageRepository
from modules.crm.repository.pipeline_repository import PipelineRepository
from modules.crm.service.cloud_flow import compute_profitability_percent
from modules.crm.service.crm_module_admin import CrmModuleAdminService
from modules.crm.service.crm_record_visibility import CrmRecordVisibility
from modules.crm.service.crm_scope_validator import CrmScopeValidator
from modules.crm.service.document_number_service import DocumentNumberService
from modules.crm.service.engines import OpportunityEngine, OpportunityStageEngine, PipelineEngine
from modules.crm.service.integration_service import CRMIntegrationService
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade


class PipelineService:
    def __init__(self, db: Session) -> None:
        self._repo = PipelineRepository(db)
        self._scope = CrmScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = PipelineEngine()

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_pipelines(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Pipeline not found")
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        if "pipeline_code" not in fields:
            fields["pipeline_code"] = self._numbers.generate(
                CrmEntityType.PIPELINE, cid, CrmPipeline, "pipeline_code"
            )
        return self._repo.create(ctx, company_id=cid, **fields)

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("Pipeline not found")
        return row


class OpportunityService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = OpportunityRepository(db)
        self._stages = OpportunityStageRepository(db)
        self._scope = CrmScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = OpportunityEngine()
        self._stage_engine = OpportunityStageEngine()
        self._integration = CRMIntegrationService(db)
        self._audit = PlatformAuditFacade(db)
        self._crm_admin = CrmModuleAdminService(db)
        self._visibility = CrmRecordVisibility(db)

    def list(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        company_account_id: UUID | None = None,
        q: str | None = None,
        filters: list | None = None,
        offset: int | None = None,
        limit: int | None = None,
    ):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        # Inside an accessible sales account: full account data (owner / grant / CSR parity).
        if company_account_id is not None and not self._visibility.is_admin(ctx):
            if not self._visibility.can_access_company_account_id(ctx, company_account_id):
                return []
            return self._repo.list_opportunities(
                ctx,
                cid,
                company_account_id=company_account_id,
                q=q,
                filters=filters,
                offset=offset,
                limit=limit,
            )
        allowed_ids = self._visibility.filter_opportunity_ids_for_user(ctx, cid)
        return self._repo.list_opportunities(
            ctx,
            cid,
            opportunity_ids=allowed_ids,
            company_account_id=company_account_id,
            q=q,
            filters=filters,
            offset=offset,
            limit=limit,
        )

    def get(self, ctx: TenantContext, opportunity_id: UUID) -> CrmOpportunity:
        row = self._repo.get(ctx, opportunity_id)
        if row is None:
            raise NotFoundException("Opportunity not found")
        self._visibility.ensure_opportunity_access(ctx, row)
        return row
    def create(self, ctx: TenantContext, *, branch_id: UUID, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        code = fields.pop("opportunity_code", None) or self._numbers.generate(
            CrmEntityType.OPPORTUNITY, cid, CrmOpportunity, "opportunity_code"
        )
        fields.setdefault("document_date", date.today())
        fields.setdefault("status", OpportunityStatus.OPEN.value)
        fields.setdefault("current_stage", "qualification")
        if "custom_fields" in fields:
            from modules.crm.service.crm_settings_service import CrmSettingsService

            effective = CrmSettingsService(self._db).get_effective(ctx, require_erp_admin=False)
            fields["custom_fields"] = CrmSettingsService.sanitize_custom_fields(
                effective, "opportunity", fields.get("custom_fields")
            )
        revenue = Decimal(str(fields.get("expected_revenue", 0)))
        prob = Decimal(str(fields.get("probability_percent", 0)))
        fields["forecast_amount"] = (revenue * prob / Decimal("100")).quantize(Decimal("0.0001"))
        row = self._repo.create(
            ctx, company_id=cid, branch_id=branch_id, opportunity_code=code, **fields
        )
        self._stages.create(
            ctx,
            company_id=cid,
            branch_id=branch_id,
            opportunity_id=row.id,
            sequence_no=1,
            stage_code=row.current_stage,
            stage_name=row.current_stage.title(),
            entered_at=datetime.now(timezone.utc),
            probability_percent=prob,
            changed_by_employee_id=row.owner_employee_id,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="crm_opportunity",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, opportunity_id: UUID, **fields):
        opp = self.get(ctx, opportunity_id)
        if "custom_fields" in fields:
            from modules.crm.service.crm_settings_service import CrmSettingsService

            effective = CrmSettingsService(self._db).get_effective(ctx, require_erp_admin=False)
            fields["custom_fields"] = CrmSettingsService.sanitize_custom_fields(
                effective, "opportunity", fields.get("custom_fields")
            )
        # Keep project_title aligned when the display name is edited.
        if "opportunity_name" in fields and fields["opportunity_name"] is not None:
            name = str(fields["opportunity_name"]).strip()
            if name:
                fields["opportunity_name"] = name[:255]
                fields.setdefault("project_title", name[:255])
        if opp.distributor_discount_locked and "distributor_discount_percent" in fields:
            fields.pop("distributor_discount_percent", None)
        if (
            "customer_discount_percent" in fields
            or "distributor_discount_percent" in fields
            or "customer_mrr" in fields
            or "customer_arr" in fields
        ):
            dist = Decimal(
                str(fields.get("distributor_discount_percent", opp.distributor_discount_percent or 0))
            )
            cust = fields.get("customer_discount_percent", opp.customer_discount_percent)
            if cust is not None:
                fields["profitability_percent"] = compute_profitability_percent(dist, Decimal(str(cust)))
        if "current_stage" in fields and fields["current_stage"] != opp.current_stage:
            self._stage_engine.validate_transition(opp.current_stage, fields["current_stage"])
            seq = len([s for s in self._stages.list_stages(ctx, opp.company_id) if s.opportunity_id == opportunity_id]) + 1
            self._stages.create(
                ctx,
                company_id=opp.company_id,
                branch_id=opp.branch_id,
                opportunity_id=opportunity_id,
                sequence_no=seq,
                stage_code=fields["current_stage"],
                stage_name=str(fields["current_stage"]).title(),
                entered_at=datetime.now(timezone.utc),
                probability_percent=fields.get("probability_percent", opp.probability_percent),
                changed_by_employee_id=opp.owner_employee_id,
            )
        if "expected_revenue" in fields or "probability_percent" in fields:
            revenue = Decimal(str(fields.get("expected_revenue", opp.expected_revenue)))
            prob = Decimal(str(fields.get("probability_percent", opp.probability_percent)))
            fields["forecast_amount"] = (revenue * prob / Decimal("100")).quantize(Decimal("0.0001"))
        purchase_model = fields.get("purchase_model", opp.purchase_model)
        lease_keys = (
            "lease_type",
            "lease_partner",
            "lease_interest_rate_pct",
            "lease_tenure_months",
            "lease_monthly_rental",
        )
        if purchase_model != "opex" and any(fields.get(k) is not None for k in lease_keys):
            raise ConflictException("Lease details apply only to OpEx (lease) opportunities")
        row = self._repo.update(ctx, opportunity_id, **fields)
        if row is None:
            raise NotFoundException("Opportunity not found")
        # Mirror name onto the source lead so Edit opportunity / lead form stay aligned.
        if "opportunity_name" in fields and row.lead_id is not None:
            title = (row.opportunity_name or "").strip()
            if title:
                from modules.crm.repository.lead_repository import LeadRepository

                LeadRepository(self._db).update(ctx, row.lead_id, project_title=title[:255])
        return row

    def delete(self, ctx: TenantContext, opportunity_id: UUID) -> None:
        # Soft-delete → recycle bin. Any user with record access may delete;
        # restore / permanent purge remain CRM-admin only.
        opp = self.get(ctx, opportunity_id)
        if opp.locked:
            raise ConflictException("Opportunity is locked pending approval")
        if not self._repo.soft_delete(ctx, opportunity_id):
            raise NotFoundException("Opportunity not found")
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="crm_opportunity",
            entity_id=opportunity_id,
            operation="delete",
            performed_by=ctx.user_id,
        )

    def close_won(self, ctx: TenantContext, opportunity_id: UUID, *, create_quotation: bool = True, currency_code: str = "USD"):
        opp = self.get(ctx, opportunity_id)
        if opp.blueprint_state and opp.blueprint_state not in {"won", "lost"}:
            raise ConflictException(
                "This opportunity is on the sales blueprint. Deal outcome is driven by "
                "quote accept / OVF → Share to SCM - do not use legacy close-won."
            )
        self._engine.apply_win(opp)
        now = datetime.now(timezone.utc)
        self._repo.update(
            ctx,
            opportunity_id,
            status=OpportunityStatus.WON.value,
            current_stage="won",
            probability_percent=100,
            forecast_amount=opp.expected_revenue,
            won_at=now,
        )
        quotation = None
        if create_quotation and opp.customer_id is not None:
            quotation = self._integration.create_quotation_on_win(
                ctx, opportunity_id, currency_code=currency_code
            )
        return self.get(ctx, opportunity_id), quotation

    def close_lost(self, ctx: TenantContext, opportunity_id: UUID, *, lost_reason: str | None = None):
        opp = self.get(ctx, opportunity_id)
        if opp.blueprint_state and opp.blueprint_state not in {"won", "lost"}:
            raise ConflictException(
                "This opportunity is on the sales blueprint. Use Mark Lost from the "
                "blueprint actions instead of legacy close-lost."
            )
        self._engine.apply_loss(opp)
        return self._repo.update(
            ctx,
            opportunity_id,
            status=OpportunityStatus.LOST.value,
            current_stage="lost",
            probability_percent=0,
            forecast_amount=0,
            lost_at=datetime.now(timezone.utc),
            lost_reason=lost_reason,
        )


class OpportunityStageService:
    def __init__(self, db: Session) -> None:
        self._repo = OpportunityStageRepository(db)
        self._scope = CrmScopeValidator(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_list_company_id(ctx, company_id)
        return self._repo.list_stages(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Opportunity stage not found")
        return row
