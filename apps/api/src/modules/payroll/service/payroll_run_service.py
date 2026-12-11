"""Payroll run application service."""

from __future__ import annotations

from decimal import Decimal
from uuid import UUID

from sqlalchemy.orm import Session

from core.exceptions import AppException, NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.payroll.adapters.hr_port import PayrollHrAdapter
from modules.payroll.domain.enums import EmployeeSalaryStatus, PayEntityType, RunLineStatus
from modules.payroll.models import PayPayrollRun
from modules.payroll.repository.base import utcnow
from modules.payroll.repository.employee_salary_repository import EmployeeSalaryRepository
from modules.payroll.repository.payroll_period_repository import PayrollPeriodRepository
from modules.payroll.repository.payroll_run_line_repository import PayrollRunLineRepository
from modules.payroll.repository.payroll_run_repository import PayrollRunRepository
from modules.payroll.repository.bonus_repository import BonusRepository
from modules.payroll.repository.payroll_adjustment_repository import PayrollAdjustmentRepository
from modules.payroll.repository.salary_structure_repository import SalaryStructureRepository
from modules.payroll.service.document_number_service import DocumentNumberService
from modules.payroll.service.engines import PayrollRunEngine
from modules.payroll.service.payroll_period_day_service import PayrollPeriodDayService
from modules.payroll.service.payroll_policy_service import PayrollPolicyService
from modules.payroll.service.payroll_scope_validator import PayrollScopeValidator


class PayrollRunService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = PayrollRunRepository(db)
        self._line_repo = PayrollRunLineRepository(db)
        self._salary_repo = EmployeeSalaryRepository(db)
        self._structure_repo = SalaryStructureRepository(db)
        self._period_repo = PayrollPeriodRepository(db)
        self._bonus_repo = BonusRepository(db)
        self._adj_repo = PayrollAdjustmentRepository(db)
        self._scope = PayrollScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = PayrollRunEngine()
        self._hr = PayrollHrAdapter(db)
        self._audit = PlatformAuditFacade(db)

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return self._repo.list_rows(ctx, cid)

    def get(self, ctx: TenantContext, row_id: UUID) -> PayPayrollRun:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payroll run not found")
        return row

    def create(self, ctx: TenantContext, *, branch_id: UUID, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        doc = self._numbers.generate(PayEntityType.PAYROLL_RUN, cid, PayPayrollRun, "document_number")
        row = self._repo.create(ctx, company_id=cid, branch_id=branch_id, document_number=doc, **fields)
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payroll_run",
            entity_id=row.id,
            operation="create",
            performed_by=ctx.user_id,
        )
        return row

    def calculate(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)

        employment_facts = self._hr.employment_facts(ctx, row.company_id)
        leave_facts = self._hr.leave_facts(ctx, row.company_id)

        period = self._period_repo.get(ctx, row.payroll_period_id)
        if period is None:
            raise NotFoundException("Payroll period not found for this run")
        if period.start_date is None or period.end_date is None:
            raise AppException("Payroll period must have start_date and end_date (generate 20-20 period first)")
        period_start = period.start_date
        period_end = period.end_date
        # Pad window for sandwich LOP (±10 days) so punches near period edges are available.
        from datetime import timedelta

        attendance_facts = self._hr.attendance_facts(
            ctx,
            row.company_id,
            date_from=period_start - timedelta(days=10),
            date_to=period_end + timedelta(days=10),
        )

        day_svc = PayrollPeriodDayService(self._db)
        day_cache = day_svc.build_cache(ctx, row.company_id, period_start, period_end)
        pay_policy = PayrollPolicyService(self._db).get_active_or_defaults(ctx, row.company_id)

        employment_by_employee = {
            fact["employee_id"]: fact for fact in employment_facts
        }

        bonus_by_employee, earn_adj_by_employee, ded_adj_by_employee, adj_labels_by_employee = (
            self._period_add_ons(ctx, row.company_id, row.payroll_period_id)
        )

        salaries = [
            s
            for s in self._salary_repo.list_rows(ctx, row.company_id)
            if s.status == EmployeeSalaryStatus.ACTIVE.value
        ]
        structures_by_id = {
            s.id: s for s in self._structure_repo.list_rows(ctx, row.company_id)
        }
        target_id = getattr(row, "target_employee_id", None)
        if target_id is not None:
            salaries = [s for s in salaries if s.employee_id == target_id]
            # FNF may still need a line when salary was already ended - fall back to employment CTC
            if not salaries and employment_by_employee.get(target_id):
                emp_fact = employment_by_employee[target_id]
                gross_input = emp_fact.get("ctc_amount")
                if gross_input:
                    pay = day_svc.resolve_employee_pay_days(
                        day_cache, target_id, attendance_facts, leave_facts
                    )
                    amounts = self._engine.compute_salary_breakdown(
                        gross_input,
                        paid_days=pay.paid_days,
                        period_days=pay.period_days,
                        period_start=period_start,
                        period_end=period_end,
                        prorate=True,
                        overtime_minutes=pay.overtime_minutes,
                        bonus_amount=bonus_by_employee.get(target_id, Decimal("0")),
                        earning_adjustments=earn_adj_by_employee.get(target_id, Decimal("0")),
                        deduction_adjustments=ded_adj_by_employee.get(target_id, Decimal("0")),
                        adjustment_labels=adj_labels_by_employee.get(target_id),
                        policy=pay_policy,
                    )
                    breakdown = amounts["component_breakdown_json"] or {}
                    breakdown["day_summary"] = pay.day_summary_json
                    amounts["component_breakdown_json"] = breakdown
                    self._line_repo.create(
                        ctx,
                        company_id=row.company_id,
                        branch_id=row.branch_id,
                        payroll_run_id=row.id,
                        employee_id=target_id,
                        employee_salary_id=None,
                        department_id=emp_fact.get("department_id"),
                        employment_id=emp_fact.get("employment_id"),
                        paid_days=pay.paid_days,
                        lop_days=pay.lop_days,
                        leave_days=pay.leave_days,
                        period_days=pay.period_days,
                        primary_shift_id=pay.primary_shift_id,
                        day_summary_json=pay.day_summary_json,
                        gross_earnings=amounts["gross_earnings"],
                        total_deductions=amounts["total_deductions"],
                        net_pay=amounts["net_pay"],
                        employer_contribution=amounts["employer_contribution"],
                        component_breakdown_json=amounts["component_breakdown_json"],
                        status=RunLineStatus.CALCULATED.value,
                    )
                    self._engine.calculate(row)
                    return self._repo.update(
                        ctx,
                        row_id,
                        status=row.status,
                        employee_count=1,
                        total_gross=amounts["gross_earnings"],
                        total_deduction=amounts["total_deductions"],
                        total_net=amounts["net_pay"],
                        total_employer_cost=amounts["employer_contribution"],
                    )

        existing_lines = [
            line
            for line in self._line_repo.list_rows(ctx, row.company_id)
            if line.payroll_run_id == row.id
        ]
        for line in existing_lines:
            self._line_repo.update(
                ctx,
                line.id,
                is_deleted=True,
                deleted_at=utcnow(),
                deleted_by=ctx.user_id,
            )

        total_gross = Decimal("0.0000")
        total_deduction = Decimal("0.0000")
        total_net = Decimal("0.0000")
        total_employer_cost = Decimal("0.0000")
        employee_count = 0

        for salary in salaries:
            emp_fact = employment_by_employee.get(salary.employee_id)
            pay = day_svc.resolve_employee_pay_days(
                day_cache, salary.employee_id, attendance_facts, leave_facts
            )

            structure = structures_by_id.get(salary.salary_structure_id)
            structure_components = None
            if structure is not None:
                basic = Decimal(str(structure.basic_amount or 0))
                hra = Decimal(str(structure.hra_amount or 0))
                special = Decimal(str(structure.special_allowance or 0))
                telephone = Decimal(str(structure.telephone_allowance or 0))
                employer = Decimal(str(structure.employer_contribution or 0))
                employee_gross = basic + hra + special + telephone
                monthly_ctc = Decimal(str(structure.gross_ctc or structure.ctc_amount or 0))
                if employee_gross <= 0 and monthly_ctc > employer:
                    employee_gross = monthly_ctc - employer
                if basic > 0 or special > 0 or employee_gross > 0:
                    structure_components = {
                        "basic": basic,
                        "hra": hra,
                        "special": special,
                        "telephone": telephone,
                        "employer_contribution": employer,
                        "monthly_ctc": monthly_ctc if monthly_ctc > 0 else employee_gross + employer,
                        "employee_gross": employee_gross,
                    }

            # Employee gross only — never full monthly CTC (that double-counts employer M).
            if structure_components and structure_components["employee_gross"] > 0:
                gross_input = structure_components["employee_gross"]
            else:
                gross_input = salary.gross_amount or salary.ctc_amount
                if not gross_input and emp_fact and emp_fact.get("ctc_amount") is not None:
                    gross_input = emp_fact["ctc_amount"]
            if not gross_input:
                continue

            amounts = self._engine.compute_salary_breakdown(
                gross_input,
                paid_days=pay.paid_days,
                period_days=pay.period_days,
                period_start=period_start,
                period_end=period_end,
                # Always apply paid_days/period_days (no attendance ⇒ paid = period).
                prorate=True,
                overtime_minutes=pay.overtime_minutes,
                bonus_amount=bonus_by_employee.get(salary.employee_id, Decimal("0")),
                earning_adjustments=earn_adj_by_employee.get(salary.employee_id, Decimal("0")),
                deduction_adjustments=ded_adj_by_employee.get(salary.employee_id, Decimal("0")),
                adjustment_labels=adj_labels_by_employee.get(salary.employee_id),
                policy=pay_policy,
                structure_components=structure_components,
            )
            breakdown = amounts["component_breakdown_json"] or {}
            breakdown["day_summary"] = pay.day_summary_json
            amounts["component_breakdown_json"] = breakdown

            employment_id = salary.employment_id
            if emp_fact and emp_fact.get("employment_id"):
                employment_id = emp_fact["employment_id"]

            self._line_repo.create(
                ctx,
                company_id=row.company_id,
                branch_id=row.branch_id,
                payroll_run_id=row.id,
                employee_id=salary.employee_id,
                employee_salary_id=salary.id,
                department_id=salary.department_id,
                employment_id=employment_id,
                paid_days=pay.paid_days,
                lop_days=pay.lop_days,
                leave_days=pay.leave_days,
                period_days=pay.period_days,
                primary_shift_id=pay.primary_shift_id,
                day_summary_json=pay.day_summary_json,
                gross_earnings=amounts["gross_earnings"],
                total_deductions=amounts["total_deductions"],
                net_pay=amounts["net_pay"],
                employer_contribution=amounts["employer_contribution"],
                component_breakdown_json=amounts["component_breakdown_json"],
                status=RunLineStatus.CALCULATED.value,
            )

            employee_count += 1
            total_gross += amounts["gross_earnings"]
            total_deduction += amounts["total_deductions"]
            total_net += amounts["net_pay"]
            total_employer_cost += amounts["employer_contribution"]

        self._engine.calculate(row)
        updated = self._repo.update(
            ctx,
            row_id,
            status=row.status,
            employee_count=employee_count,
            total_gross=total_gross,
            total_deduction=total_deduction,
            total_net=total_net,
            total_employer_cost=total_employer_cost,
        )
        self._audit.log_entity_change(
            tenant_id=ctx.tenant_id,
            entity_name="pay_payroll_run",
            entity_id=row.id,
            operation="calculate",
            performed_by=ctx.user_id,
        )
        return updated

    def submit(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.submit(row)
        return self._repo.update(ctx, row_id, status=row.status)

    def approve(self, ctx: TenantContext, row_id: UUID):
        row = self.get(ctx, row_id)
        self._engine.approve(row)
        updated = self._repo.update(ctx, row_id, status=row.status)
        try:
            from modules.hr.service.hr_notify import notify_employee
            from modules.payroll.repository.payroll_run_line_repository import (
                PayrollRunLineRepository,
            )

            lines = [
                line
                for line in PayrollRunLineRepository(self._db).list_rows(ctx, updated.company_id)
                if line.payroll_run_id == updated.id and not getattr(line, "is_deleted", False)
            ]
            for line in lines:
                notify_employee(
                    self._db,
                    tenant_id=ctx.tenant_id,
                    employee_id=line.employee_id,
                    template_code="hr.payroll_approved",
                    template_name="Payroll Approved",
                    event_type="hr.payroll_approved",
                    title="Payroll run approved",
                    body=f"Payroll {updated.document_number} was approved. Net: {line.net_pay}",
                    kind="payroll",
                    extra={"payroll_run_id": str(updated.id)},
                )
        except Exception:
            pass
        return updated

    def _period_add_ons(
        self,
        ctx: TenantContext,
        company_id: UUID,
        payroll_period_id: UUID,
    ) -> tuple[
        dict[UUID, Decimal],
        dict[UUID, Decimal],
        dict[UUID, Decimal],
        dict[UUID, dict[str, float]],
    ]:
        """Approved bonuses + applied adjustments for this payroll period."""
        bonus_by: dict[UUID, Decimal] = {}
        for b in self._bonus_repo.list_rows(ctx, company_id):
            if b.status not in {"approved", "paid"}:
                continue
            if b.payroll_period_id != payroll_period_id:
                continue
            bonus_by[b.employee_id] = bonus_by.get(b.employee_id, Decimal("0")) + Decimal(
                str(b.amount or 0)
            )

        earn_by: dict[UUID, Decimal] = {}
        ded_by: dict[UUID, Decimal] = {}
        labels: dict[UUID, dict[str, float]] = {}
        for adj in self._adj_repo.list_rows(ctx, company_id):
            if adj.status != "applied":
                continue
            if adj.payroll_period_id != payroll_period_id:
                continue
            amount = Decimal(str(adj.amount or 0))
            eid = adj.employee_id
            reason = str(adj.reason or "").lower()
            bucket = labels.setdefault(eid, {"arrears": 0.0, "incentives": 0.0})
            if adj.adjustment_type == "deduction":
                ded_by[eid] = ded_by.get(eid, Decimal("0")) + amount
            else:
                earn_by[eid] = earn_by.get(eid, Decimal("0")) + amount
                if "arrear" in reason:
                    bucket["arrears"] += float(amount)
                elif "incentive" in reason:
                    bucket["incentives"] += float(amount)
        return bonus_by, earn_by, ded_by, labels
