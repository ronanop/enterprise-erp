"""Payroll policy application service (Phase 0)."""

from __future__ import annotations

from datetime import date
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import NotFoundException, ValidationException
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.payroll.domain.payroll_policy_spec import default_company_payroll_policy_fields
from modules.payroll.models.payroll_policy import PayPayrollPolicy
from modules.payroll.repository.payroll_policy_repository import PayrollPolicyRepository
from modules.payroll.service.engines.payroll_policy_engine import PayrollPolicyEngine
from modules.payroll.service.payroll_scope_validator import PayrollScopeValidator


class PayrollPolicyService:
    def __init__(self, db: Session) -> None:
        self._repo = PayrollPolicyRepository(db)
        self._scope = PayrollScopeValidator(db)
        self._engine = PayrollPolicyEngine()
        self._audit = PlatformAuditFacade(db)

    @staticmethod
    def default_template() -> dict:
        """In-memory defaults (no DB)."""
        fields = default_company_payroll_policy_fields()
        fields.pop("status", None)
        return fields

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> PayPayrollPolicy:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payroll policy not found")
        return row

    def get_active(self, ctx: TenantContext, company_id: UUID | None = None) -> PayPayrollPolicy | None:
        cid = self._scope.resolve_company_id(ctx, company_id)
        if cid is None:
            return None
        return self._repo.get_active(ctx, cid)

    @staticmethod
    def _normalize_statutory_fields(policy: dict) -> dict:
        """Heal stale fixed-30 / fixed ₹1800–1900 policies to FY 2026-27 statutory."""
        from decimal import Decimal

        out = dict(policy)
        er_amt = out.get("pf_employer_amount")
        try:
            er_n = Decimal(str(er_amt or 0))
        except Exception:
            er_n = Decimal("0")
        stale_fixed = er_n in {Decimal("1800"), Decimal("1900"), Decimal("0")} and str(
            out.get("pf_mode") or ""
        ) in {"fixed_split", "fixed_total", ""}
        if stale_fixed or str(out.get("period_day_denominator") or "") == "fixed_30":
            out["salary_proration_mode"] = "per_day_x_over_n"
            out["period_day_denominator"] = "all_calendar_days_in_period"
            out["pf_mode"] = "statutory_percent"
            out["pf_employee_percent"] = Decimal("0.1200")
            out["pf_employer_percent"] = Decimal("0.1300")
            out["pf_wage_ceiling"] = Decimal("25000")
            out["pf_on_lop"] = "percentage_of_pf_wage"
            if str(out.get("net_pay_formula") or "") == "gross_minus_fixed_pf_total":
                out["net_pay_formula"] = "gross_minus_employee_pf_only"
        return out

    def get_active_or_defaults(self, ctx: TenantContext, company_id: UUID | None = None) -> dict:
        """Resolved policy for calculators: DB active row merged over code defaults."""
        base = self.default_template()
        row = self.get_active(ctx, company_id)
        if row is None:
            return {"source": "defaults", **base}
        raw = {
            "source": "database",
            "id": row.id,
            "company_id": row.company_id,
            "policy_code": row.policy_code,
            "policy_name": row.policy_name,
            "effective_from": row.effective_from,
            "effective_to": row.effective_to,
            "status": row.status,
            "payroll_cycle_type": row.payroll_cycle_type,
            "payroll_cycle_start_day": row.payroll_cycle_start_day,
            "leave_cycle_type": row.leave_cycle_type,
            "leave_balance_credit_timing": row.leave_balance_credit_timing,
            "salary_proration_mode": row.salary_proration_mode,
            "period_day_denominator": row.period_day_denominator,
            "lop_source": row.lop_source,
            "basic_percent": row.basic_percent,
            "hra_percent_of_basic": row.hra_percent_of_basic,
            "pf_mode": row.pf_mode,
            "pf_employee_amount": row.pf_employee_amount,
            "pf_employer_amount": row.pf_employer_amount,
            "pf_total_amount": row.pf_total_amount,
            "pf_employee_percent": row.pf_employee_percent,
            "pf_employer_percent": row.pf_employer_percent,
            "pf_wage_ceiling": row.pf_wage_ceiling,
            "pf_on_lop": getattr(row, "pf_on_lop", None) or "percentage_of_pf_wage",
            "sandwich_enabled": bool(getattr(row, "sandwich_enabled", True)),
            "sandwich_off_becomes": getattr(row, "sandwich_off_becomes", None) or "lop",
            "sandwich_triggers": getattr(row, "sandwich_triggers", None) or "both",
            "net_pay_formula": row.net_pay_formula,
            "attendance_rules_json": row.attendance_rules_json,
            "notes": row.notes,
        }
        return self._normalize_statutory_fields(raw)

    def ensure_default_active(
        self,
        ctx: TenantContext,
        company_id: UUID | None = None,
        *,
        effective_from: date | None = None,
    ) -> PayPayrollPolicy:
        """Create DEFAULT active policy for company if none exists; heal stale statutory fields."""
        cid = self._scope.resolve_company_id(ctx, company_id)
        if cid is None:
            raise ValidationException(
                "Select a company in the header before saving salary configuration."
            )
        existing = self._repo.get_active(ctx, cid)
        fields = default_company_payroll_policy_fields()
        if existing is not None:
            # Persist heal for stale fixed PF / fixed-30 so UI + API stay aligned.
            patch: dict = {}
            if str(existing.period_day_denominator or "") == "fixed_30":
                patch["period_day_denominator"] = fields["period_day_denominator"]
                patch["salary_proration_mode"] = fields["salary_proration_mode"]
            if str(existing.pf_mode or "") in {"fixed_split", "fixed_total"} and float(
                existing.pf_employer_amount or 0
            ) in {0, 1800, 1900}:
                patch["pf_mode"] = fields["pf_mode"]
                patch["pf_employee_percent"] = fields["pf_employee_percent"]
                patch["pf_employer_percent"] = fields["pf_employer_percent"]
                patch["pf_wage_ceiling"] = fields["pf_wage_ceiling"]
                patch["pf_on_lop"] = fields["pf_on_lop"]
                patch["net_pay_formula"] = fields["net_pay_formula"]
            if patch:
                for k, v in patch.items():
                    setattr(existing, k, v)
                self._db.flush()
                self._audit.log_entity_change(
                    tenant_id=ctx.tenant_id,
                    entity_name="pay_payroll_policy",
                    entity_id=existing.id,
                    operation="heal_statutory_defaults",
                    performed_by=ctx.user_id,
                )
            return existing
        row = self._repo.create(
            ctx,
            company_id=cid,
            effective_from=effective_from or date.today(),
            **fields,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payroll_policy",
            entity_id=row.id,
            operation="ensure_default_active",
            performed_by=ctx.user_id,
        )
        return row

    def create(self, ctx: TenantContext, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        row = self._repo.create(ctx, company_id=cid, **fields)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payroll_policy",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        self.get(ctx, row_id)
        row = self._repo.update(ctx, row_id, **fields)
        if row is None:
            raise NotFoundException("Payroll policy not found")
        return row

    def activate(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.activate(row)
        self._repo.archive_other_active(ctx, row.company_id, row.id)
        updated = self._repo.update(ctx, row_id, status=row.status)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payroll_policy",
            entity_id=row_id,
            operation="activate",
            performed_by=ctx.user_id,
        )
        return updated

    def archive(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.archive(row)
        return self._repo.update(ctx, row_id, status=row.status)
