"""Payslip application service."""

from __future__ import annotations

import re
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from core.exceptions import AppException, NotFoundException
from modules.foundation.domain.value_objects import TenantContext
from modules.platform.compat.audit_facade import PlatformAuditFacade
from modules.master_data.published import EmployeeRead
from modules.payroll.adapters.hr_port import PayrollHrAdapter
from modules.payroll.domain.enums import PayEntityType, PayrollRunStatus
from modules.payroll.domain.bank_export_builder import build_bank_export_csv
from modules.payroll.domain.payslip_document_builder import build_payslip_document, format_payslip_text
from modules.payroll.domain.payslip_projection_calculator import (
    ProjectionInput,
    compute_fy_summary,
    recurring_from_payslip_json,
    snapshot_from_payslip_payload,
)
from modules.payroll.models import PayPayrollPeriod, PayPayslip
from modules.payroll.repository.payroll_period_repository import PayrollPeriodRepository
from modules.payroll.repository.payroll_run_line_repository import PayrollRunLineRepository
from modules.payroll.repository.payroll_run_repository import PayrollRunRepository
from modules.payroll.repository.payslip_repository import PayslipRepository
from modules.payroll.schemas import PayslipResponse
from modules.payroll.service.document_number_service import DocumentNumberService
from modules.payroll.service.engines import PayslipEngine
from modules.payroll.service.payroll_scope_validator import PayrollScopeValidator


class PayslipService:
    def __init__(self, db: Session) -> None:
        self._db = db
        self._repo = PayslipRepository(db)
        self._run_repo = PayrollRunRepository(db)
        self._line_repo = PayrollRunLineRepository(db)
        self._period_repo = PayrollPeriodRepository(db)
        self._scope = PayrollScopeValidator(db)
        self._numbers = DocumentNumberService(db)
        self._engine = PayslipEngine()
        self._audit = PlatformAuditFacade(db)

    def _month_key_for_slip(self, row: PayPayslip) -> str:
        meta = row.payslip_json if isinstance(row.payslip_json, dict) else {}
        period_meta = meta.get("period") if isinstance(meta.get("period"), dict) else {}
        # Salary month = payroll anchor month (PAY-YYYY-MM), NOT the 21st-of-previous-month
        # start date — otherwise "September" (21 Aug–20 Sep) lands in August and every
        # FY / YTD / months-left calculation is off by one month.
        coded = re.match(r"^PAY-(\d{4})-(\d{2})$", str(period_meta.get("code") or ""))
        if coded:
            return f"{coded.group(1)}-{coded.group(2)}"
        period_row = self._db.scalar(
            select(PayPayrollPeriod).where(
                PayPayrollPeriod.id == row.payroll_period_id,
                PayPayrollPeriod.is_deleted.is_(False),
            )
        )
        if period_row is not None and period_row.payroll_year and period_row.payroll_month:
            return f"{period_row.payroll_year}-{int(period_row.payroll_month):02d}"
        # 21→20 cycles: pay month is period end (Aug cycle ends 20 Aug), not start (Jul).
        end = str(period_meta.get("end") or "")[:7]
        if len(end) == 7 and end[4] == "-":
            return end
        start = str(period_meta.get("start") or "")[:7]
        if len(start) == 7 and start[4] == "-":
            return start
        return ""

    def _month_tds_for_line(
        self,
        *,
        employee_id,
        company_id,
        month_key: str,
        gross,
        net,
        total_deductions,
        breakdown: dict,
        joining_date=None,
        tax_regime: str = "new",
    ):
        """Compute month TDS to persist on the payslip (DB source of truth)."""
        from decimal import Decimal as _Dec

        if not month_key or len(month_key) < 7:
            return _Dec("0")

        posted_rows = list(
            self._db.scalars(
                select(PayPayslip).where(
                    PayPayslip.is_deleted.is_(False),
                    PayPayslip.employee_id == employee_id,
                    PayPayslip.company_id == company_id,
                )
            ).all()
        )
        snapshots = []
        for slip in posted_rows:
            key = self._month_key_for_slip(slip)
            if not key or key == month_key[:7]:
                continue
            snapshots.append(
                snapshot_from_payslip_payload(
                    month_key=key,
                    status=str(slip.status or "generated"),
                    gross=slip.gross_salary,
                    net=slip.net_salary,
                    payslip_json=slip.payslip_json if isinstance(slip.payslip_json, dict) else {},
                    total_deductions=slip.total_deductions,
                )
            )

        # Provisional current month from run line (before TDS).
        provisional_json = {
            "earnings": [
                {"label": "Basic", "amount": float(breakdown.get("basic") or 0)},
                {"label": "HRA", "amount": float(breakdown.get("hra") or 0)},
                {"label": "Special Allowance", "amount": float(breakdown.get("special_allowance") or 0)},
            ],
            "deductions": [
                {
                    "code": "pf_employee",
                    "label": "Employee PF",
                    "amount": float(breakdown.get("pf_employee") or 0),
                }
            ],
            "attendance": {
                "period_days": float(breakdown.get("period_days") or 30),
                "payable_days": float(breakdown.get("paid_days") or breakdown.get("period_days") or 30),
            },
        }
        snapshots.append(
            snapshot_from_payslip_payload(
                month_key=month_key[:7],
                status="generated",
                gross=gross,
                net=net,
                payslip_json=provisional_json,
                total_deductions=total_deductions,
            )
        )

        recurring_earn = _Dec(str(gross or 0))
        recurring_ded = _Dec(str(breakdown.get("pf_employee") or 0))
        basic_y = _Dec(str(breakdown.get("basic") or 0)) * 12
        hra_y = _Dec(str(breakdown.get("hra") or 0)) * 12
        old = "old" in str(tax_regime or "").lower()
        try:
            summary = compute_fy_summary(
                ProjectionInput(
                    current_month=month_key[:7],
                    fiscal_start_month=4,
                    joining_date=joining_date,
                    tax_regime="old" if old else "new",
                    posted=tuple(snapshots),
                    recurring_earnings=recurring_earn,
                    recurring_deductions_ex_tds=recurring_ded,
                    one_time_earnings=_Dec("0"),
                    basic_yearly=basic_y,
                    hra_yearly=hra_y,
                    section_80c=(recurring_ded * 12) if old else _Dec("0"),
                )
            )
            return _Dec(str((summary.get("projection") or {}).get("month_tds") or 0))
        except Exception:
            return _Dec("0")

    def _build_fy_summary(self, row: PayPayslip, joining_date=None, tax_regime: str = "new") -> dict | None:
        current = self._month_key_for_slip(row)
        if not current:
            return None
        posted_rows = list(
            self._db.scalars(
                select(PayPayslip).where(
                    PayPayslip.is_deleted.is_(False),
                    PayPayslip.employee_id == row.employee_id,
                    PayPayslip.company_id == row.company_id,
                )
            ).all()
        )
        snapshots = []
        for slip in posted_rows:
            month_key = self._month_key_for_slip(slip)
            if not month_key:
                continue
            snapshots.append(
                snapshot_from_payslip_payload(
                    month_key=month_key,
                    status=str(slip.status or "generated"),
                    gross=slip.gross_salary,
                    net=slip.net_salary,
                    payslip_json=slip.payslip_json if isinstance(slip.payslip_json, dict) else {},
                    total_deductions=slip.total_deductions,
                )
            )
        meta = row.payslip_json if isinstance(row.payslip_json, dict) else {}
        regime = str(meta.get("tax_regime") or tax_regime or "new")
        recurring_earn, recurring_ded, basic_y, hra_y, one_time_earn = recurring_from_payslip_json(
            meta, row.gross_salary
        )
        from decimal import Decimal as _Dec

        old = "old" in regime.lower()
        return compute_fy_summary(
            ProjectionInput(
                current_month=current,
                fiscal_start_month=4,
                joining_date=joining_date,
                tax_regime="old" if old else "new",
                posted=tuple(snapshots),
                recurring_earnings=recurring_earn,
                recurring_deductions_ex_tds=recurring_ded,
                one_time_earnings=one_time_earn,
                basic_yearly=basic_y,
                hra_yearly=hra_y,
                section_80c=(recurring_ded * 12) if old else _Dec("0"),
            )
        )

    def _enrich(self, row: PayPayslip) -> PayslipResponse:
        payload = PayslipResponse.model_validate(row)
        meta = row.payslip_json if isinstance(row.payslip_json, dict) else {}
        if meta.get("employee_name"):
            payload.employee_name = str(meta["employee_name"])
        if meta.get("employee_code"):
            payload.employee_code = str(meta["employee_code"])
        emp_block = meta.get("employee") if isinstance(meta.get("employee"), dict) else {}
        if emp_block.get("name"):
            payload.employee_name = str(emp_block["name"])
        if emp_block.get("code"):
            payload.employee_code = str(emp_block["code"])
        emp = self._db.scalar(
            select(EmployeeRead).where(
                EmployeeRead.id == row.employee_id,
                EmployeeRead.is_deleted.is_(False),
            )
        )
        joining = None
        if emp is not None:
            payload.employee_code = payload.employee_code or emp.employee_code
            payload.employee_name = (
                payload.employee_name or f"{emp.first_name} {emp.last_name}".strip()
            )
            joining = getattr(emp, "date_of_joining", None)
        try:
            payload.fy_summary = self._build_fy_summary(row, joining_date=joining)
        except Exception:
            payload.fy_summary = None
        return payload

    def list(self, ctx: TenantContext, company_id: UUID | None = None):
        cid = self._scope.resolve_company_id(ctx, company_id)
        return [self._enrich(row) for row in self._repo.list_rows(ctx, cid)]

    def get(self, ctx: TenantContext, row_id: UUID) -> PayslipResponse:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payslip not found")
        return self._enrich(row)

    def export_text(self, ctx: TenantContext, row_id: UUID) -> str:
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payslip not found")
        meta = row.payslip_json if isinstance(row.payslip_json, dict) else {}
        if meta.get("export_text"):
            return str(meta["export_text"])
        return format_payslip_text(meta) if meta.get("version") else ""

    def create(self, ctx: TenantContext, *, branch_id: UUID, company_id: UUID | None = None, **fields):
        cid = self._scope.resolve_company_id(ctx, company_id)
        self._scope.validate_branch_access(ctx, branch_id)
        doc = self._numbers.generate(PayEntityType.PAYSLIP, cid, PayPayslip, "document_number")
        row = self._repo.create(ctx, company_id=cid, branch_id=branch_id, document_number=doc, **fields)
        return self._enrich(row)

    def update(self, ctx: TenantContext, row_id: UUID, **fields):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payslip not found")
        updated = self._repo.update(ctx, row_id, **fields)
        return self._enrich(updated) if updated else self._enrich(row)

    def issue(self, ctx: TenantContext, row_id: UUID):
        row = self._repo.get(ctx, row_id)
        if row is None:
            raise NotFoundException("Payslip not found")
        self._engine.issue(row)
        updated = self._repo.update(ctx, row_id, status=row.status)
        return self._enrich(updated) if updated else self._enrich(row)

    def generate_for_run(
        self,
        ctx: TenantContext,
        payroll_run_id: UUID,
        *,
        issue: bool = False,
    ) -> list[PayslipResponse]:
        run = self._run_repo.get(ctx, payroll_run_id)
        if run is None:
            raise NotFoundException("Payroll run not found")
        if run.status in {PayrollRunStatus.DRAFT.value, PayrollRunStatus.CANCELLED.value}:
            raise AppException("Calculate payroll run before generating payslips")

        period = self._period_repo.get(ctx, run.payroll_period_id)
        if period is None:
            raise NotFoundException("Payroll period not found")

        lines = [
            line
            for line in self._line_repo.list_rows(ctx, run.company_id)
            if line.payroll_run_id == run.id and not getattr(line, "is_deleted", False)
        ]
        if not lines:
            raise AppException("No payroll run lines to generate payslips")

        out: list[PayslipResponse] = []
        month_key = ""
        # Anchor (salary) month first — see _month_key_for_slip.
        if getattr(period, "payroll_year", None) and getattr(period, "payroll_month", None):
            month_key = f"{period.payroll_year}-{int(period.payroll_month):02d}"
        elif period.start_date is not None:
            month_key = f"{period.start_date.year}-{int(period.start_date.month):02d}"

        for line in lines:
            emp = self._db.scalar(
                select(EmployeeRead).where(
                    EmployeeRead.id == line.employee_id,
                    EmployeeRead.is_deleted.is_(False),
                )
            )
            breakdown = line.component_breakdown_json if isinstance(line.component_breakdown_json, dict) else {}
            day_summary = line.day_summary_json or breakdown.get("day_summary")

            # India single source of truth: fold month TDS into Deduction (B) + Net Payable
            # on the persisted slip (run line stays formula-only; PDF must not invent a
            # Tax row that is omitted from Net). Persist TDS in payslip_json.deductions.
            month_tds = self._month_tds_for_line(
                employee_id=line.employee_id,
                company_id=run.company_id,
                month_key=month_key,
                gross=line.gross_earnings,
                net=line.net_pay,
                total_deductions=line.total_deductions,
                breakdown=breakdown,
                joining_date=getattr(emp, "date_of_joining", None) if emp else None,
            )
            total_deductions = float(line.total_deductions or 0) + float(month_tds or 0)
            net_pay = max(0.0, float(line.net_pay or 0) - float(month_tds or 0))

            doc = build_payslip_document(
                period_code=period.period_code,
                period_name=period.period_name,
                period_start=period.start_date,
                period_end=period.end_date,
                employee_id=str(line.employee_id),
                employee_code=emp.employee_code if emp else None,
                employee_name=f"{emp.first_name} {emp.last_name}".strip() if emp else None,
                payroll_run_id=str(run.id),
                payroll_run_line_id=str(line.id),
                paid_days=line.paid_days,
                period_days=line.period_days,
                lop_days=line.lop_days,
                leave_days=line.leave_days,
                gross_earnings=line.gross_earnings,
                total_deductions=total_deductions,
                net_pay=net_pay,
                employer_contribution=line.employer_contribution,
                component_breakdown=breakdown,
                day_summary=day_summary if isinstance(day_summary, dict) else None,
                tds_amount=month_tds,
            )
            doc["employee_name"] = doc["employee"].get("name")
            doc["employee_code"] = doc["employee"].get("code")

            # Audit: link to soft-deleted prior slip for same employee + period (regen mapping).
            prior_voided = self._db.scalars(
                select(PayPayslip)
                .where(
                    PayPayslip.company_id == run.company_id,
                    PayPayslip.employee_id == line.employee_id,
                    PayPayslip.payroll_period_id == run.payroll_period_id,
                    PayPayslip.is_deleted.is_(True),
                )
                .order_by(PayPayslip.created_at.desc())
            ).first()
            if prior_voided is not None and prior_voided.document_number:
                doc["supersedes_document_number"] = prior_voided.document_number

            existing = self._repo.get_by_run_line(ctx, line.id)
            if existing is not None:
                updated = self._repo.update(
                    ctx,
                    existing.id,
                    gross_salary=line.gross_earnings,
                    total_deductions=total_deductions,
                    net_salary=net_pay,
                    payslip_json=doc,
                    status="generated",
                )
                slip = updated or existing
            else:
                doc_no = self._numbers.generate(
                    PayEntityType.PAYSLIP, run.company_id, PayPayslip, "document_number",
                    tenant_id=ctx.tenant_id,
                )
                if prior_voided is not None and prior_voided.document_number:
                    # Stamp the voided slip with the new number for bidirectional audit.
                    prior_json = (
                        dict(prior_voided.payslip_json)
                        if isinstance(prior_voided.payslip_json, dict)
                        else {}
                    )
                    prior_json["superseded_by_document_number"] = doc_no
                    self._repo.update(ctx, prior_voided.id, payslip_json=prior_json)
                slip = self._repo.create(
                    ctx,
                    company_id=run.company_id,
                    branch_id=line.branch_id,
                    document_number=doc_no,
                    payroll_run_id=run.id,
                    payroll_run_line_id=line.id,
                    employee_id=line.employee_id,
                    payroll_period_id=run.payroll_period_id,
                    gross_salary=line.gross_earnings,
                    total_deductions=total_deductions,
                    net_salary=net_pay,
                    payslip_json=doc,
                    status="generated",
                )
                self._audit.log_entity_change(
                    tenant_id=ctx.tenant_id,
                    entity_name="pay_payslip",
                    entity_id=slip.id,
                    operation="generate_from_run",
                    performed_by=ctx.user_id,
                )

            if issue and slip.status == "generated":
                self._engine.issue(slip)
                slip = self._repo.update(ctx, slip.id, status=slip.status) or slip

            out.append(self._enrich(slip))

        return out

    def generate_bank_export_for_run(self, ctx: TenantContext, payroll_run_id: UUID) -> str:
        run = self._run_repo.get(ctx, payroll_run_id)
        if run is None:
            raise NotFoundException("Payroll run not found")
        if run.status in {PayrollRunStatus.DRAFT.value, PayrollRunStatus.CANCELLED.value}:
            raise AppException("Payroll run must be calculated before bank export")

        lines = [
            line
            for line in self._line_repo.list_rows(ctx, run.company_id)
            if line.payroll_run_id == run.id and not getattr(line, "is_deleted", False)
        ]
        if not lines:
            raise AppException("No payroll run lines for bank export")

        rows: list[dict] = []
        for line in lines:
            emp = self._db.scalar(
                select(EmployeeRead).where(
                    EmployeeRead.id == line.employee_id,
                    EmployeeRead.is_deleted.is_(False),
                )
            )
            bank = PayrollHrAdapter(self._db).bank_details(line.employee_id)
            slip = self._db.scalar(
                select(PayPayslip).where(
                    PayPayslip.payroll_run_line_id == line.id,
                    PayPayslip.is_deleted.is_(False),
                )
            )
            net = line.net_pay if line.net_pay is not None else (slip.net_salary if slip else 0)
            rows.append(
                {
                    "employee_code": emp.employee_code if emp else "",
                    "employee_name": (
                        f"{emp.first_name} {emp.last_name}".strip() if emp else ""
                    ),
                    "account_number": bank["account_number"],
                    "ifsc": bank["ifsc"],
                    "bank_name": bank["bank_name"],
                    "account_holder": bank["account_holder"],
                    "net_pay": net,
                    "payroll_run_line_id": str(line.id),
                }
            )
        return build_bank_export_csv(rows)
