"""PayrollRun lifecycle engine."""

from decimal import Decimal, ROUND_HALF_UP

from modules.payroll.domain.enums import PayrollRunStatus, PfOnLopMode, SalaryProrationMode
from modules.payroll.domain.exceptions import InvalidPayrollRunState
from modules.payroll.domain.payroll_day_ledger import FIXED_SALARY_DAYS
from modules.payroll.domain.payroll_salary_calculator import (
    compute_net_and_deductions,
    compute_pf,
    resolve_policy,
    split_earnings,
)

_Q = Decimal("0.0001")
_STANDARD_DAYS = Decimal("30")
_LEGACY_BASIC_RATE = Decimal("0.40")
_LEGACY_HRA_RATE = Decimal("0.20")


def _money(value: Decimal) -> Decimal:
    return value.quantize(_Q, rounding=ROUND_HALF_UP)


class PayrollRunEngine:
    def compute_salary_breakdown(
        self,
        gross_amount,
        *,
        paid_days: Decimal | None = None,
        period_days: Decimal | None = None,
        period_start=None,
        period_end=None,
        prorate: bool = False,
        overtime_minutes: int | Decimal | None = None,
        bonus_amount: Decimal | int | float | None = None,
        earning_adjustments: Decimal | int | float | None = None,
        deduction_adjustments: Decimal | int | float | None = None,
        adjustment_labels: dict | None = None,
        policy: dict | None = None,
        structure_components: dict | None = None,
    ) -> dict:
        """Build earnings, deductions, and net from gross and company policy.

        When ``structure_components`` is provided (basic/hra/special/telephone/
        employer_contribution from pay_salary_structure), those amounts are used
        instead of re-splitting CTC as employee gross.
        """
        resolved = resolve_policy(policy)
        use_legacy = policy is None
        struct = structure_components or {}
        structure_employer_raw = Decimal(str(struct.get("employer_contribution") or 0)) if struct else Decimal("0")
        structure_employer = _money(structure_employer_raw) if structure_employer_raw > 0 else None
        monthly_basic = _money(Decimal(str(struct.get("basic") or 0))) if struct else Decimal("0")
        monthly_hra = _money(Decimal(str(struct.get("hra") or 0))) if struct else Decimal("0")
        monthly_special = _money(Decimal(str(struct.get("special") or 0))) if struct else Decimal("0")
        monthly_telephone = _money(Decimal(str(struct.get("telephone") or 0))) if struct else Decimal("0")
        structure_line_total = monthly_basic + monthly_hra + monthly_special + monthly_telephone
        structure_employee_gross = _money(
            Decimal(str(struct.get("employee_gross") or 0)) if struct else Decimal("0")
        )
        has_structure_lines = structure_line_total > 0
        has_structure = bool(struct) and (
            has_structure_lines or structure_employee_gross > 0 or structure_employer is not None
        )

        denom = Decimal(str(period_days if period_days is not None else _STANDARD_DAYS))
        # Excel default: calendar period days. Only force 30 when policy explicitly says so.
        if str(resolved.get("salary_proration_mode") or "") == SalaryProrationMode.FIXED_30_DAY_FACTOR.value:
            denom = FIXED_SALARY_DAYS
        if str(resolved.get("period_day_denominator") or "") == "fixed_30":
            denom = FIXED_SALARY_DAYS
        if denom <= 0:
            denom = _STANDARD_DAYS

        if has_structure_lines:
            monthly_gross = _money(structure_line_total)
        elif has_structure and structure_employee_gross > 0:
            monthly_gross = structure_employee_gross
        else:
            monthly_gross = Decimal(str(gross_amount or 0))
            monthly_basic = monthly_hra = monthly_special = monthly_telephone = Decimal("0")

        factor = Decimal("1")
        if prorate and paid_days is not None:
            factor = Decimal(str(paid_days)) / denom
        gross = _money(monthly_gross * factor)

        if has_structure_lines:
            basic = _money(monthly_basic * factor)
            hra = _money(monthly_hra * factor)
            special_allowance = _money(monthly_special * factor)
            telephone_pay = _money(monthly_telephone * factor)
        elif use_legacy:
            basic = _money(gross * _LEGACY_BASIC_RATE)
            hra = _money(gross * _LEGACY_HRA_RATE)
            special_allowance = _money(gross - basic - hra)
            telephone_pay = Decimal("0")
        else:
            basic, hra, special_allowance = split_earnings(gross, resolved)
            telephone_pay = Decimal("0")
            monthly_basic, monthly_hra, monthly_special = split_earnings(monthly_gross, resolved)
            monthly_telephone = Decimal("0")

        ot_minutes = Decimal(str(overtime_minutes or 0))
        overtime_pay = Decimal("0")
        if ot_minutes > 0:
            hourly_basic = (monthly_basic if has_structure_lines else basic) / denom / Decimal("8")
            overtime_pay = _money(hourly_basic * Decimal("1.5") * (ot_minutes / Decimal("60")))

        bonus = _money(Decimal(str(bonus_amount or 0)))
        earn_adj = _money(Decimal(str(earning_adjustments or 0)))
        ded_adj = _money(Decimal(str(deduction_adjustments or 0)))

        add_ons = overtime_pay + bonus + earn_adj
        if add_ons:
            gross = _money(gross + add_ons)
            # Structure lines stay as assigned; only policy/legacy re-split when no structure lines.
            if not has_structure_lines:
                if use_legacy:
                    basic = _money(gross * _LEGACY_BASIC_RATE)
                    hra = _money(gross * _LEGACY_HRA_RATE)
                    special_allowance = _money(gross - basic - hra)
                else:
                    basic, hra, special_allowance = split_earnings(gross, resolved)

        if use_legacy and not has_structure:
            from modules.payroll.service.engines.statutory_contribution_engine import (
                StatutoryContributionEngine,
            )

            statutory = StatutoryContributionEngine().compute_pf_esi_pt(
                gross, basic, pf_wage=basic + special_allowance
            )
            total_deductions = _money(
                statutory["pf_employee"]
                + statutory["esi_employee"]
                + statutory["professional_tax"]
                + ded_adj
            )
            employer_contribution = _money(
                statutory["pf_employer"] + statutory["esi_employer"]
            )
            net_pay = _money(gross - total_deductions)
        else:
            pf_on_lop = str(resolved.get("pf_on_lop") or PfOnLopMode.PERCENTAGE_OF_PF_WAGE.value)
            if not has_structure_lines:
                monthly_basic, monthly_hra, monthly_special = split_earnings(monthly_gross, resolved)
                monthly_telephone = Decimal("0")
            paid_for_pf = (
                denom
                if pf_on_lop == PfOnLopMode.FIXED.value
                else (paid_days if paid_days is not None else denom)
            )
            statutory = compute_pf(
                resolved,
                gross=gross,
                basic=monthly_basic,
                special=monthly_special,
                hra=monthly_hra,
                telephone=monthly_telephone,
                paid_days=paid_for_pf,
                period_days=denom,
                period_start=period_start,
                period_end=period_end,
                overtime_wages=overtime_pay,
            )
            total_deductions, net_pay, employer_contribution = compute_net_and_deductions(
                gross, statutory, resolved, deduction_adjustments=ded_adj
            )
            # Prefer structure employer M so CTC matches the assigned structure.
            if structure_employer is not None and structure_employer > 0:
                employer_contribution = structure_employer

        labels = adjustment_labels or {}
        breakdown = {
            "basic": float(basic),
            "hra": float(hra),
            "special_allowance": float(special_allowance),
            "telephone_allowance": float(telephone_pay if has_structure_lines else 0),
            "overtime_pay": float(overtime_pay),
            "overtime_minutes": float(ot_minutes),
            "bonus": float(bonus),
            "earning_adjustments": float(earn_adj),
            "deduction_adjustments": float(ded_adj),
            "arrears": float(labels.get("arrears", 0)),
            "incentives": float(labels.get("incentives", 0)),
            "pf_employee": float(statutory["pf_employee"]),
            "pf_employer": float(statutory["pf_employer"]),
            "pf_total": float(statutory.get("pf_total", statutory["pf_employee"] + statutory["pf_employer"])),
            "pf_wage": float(statutory.get("pf_wage", 0) or 0),
            "epf_wage": float(statutory.get("epf_wage", 0) or 0),
            "eps_wage": float(statutory.get("eps_wage", 0) or 0),
            "edli_wage": float(statutory.get("edli_wage", 0) or 0),
            "vpf": float(statutory.get("vpf", 0) or 0),
            "pf_employer_eps": float(statutory.get("pf_employer_eps", 0) or 0),
            "pf_employer_epf": float(statutory.get("pf_employer_epf", 0) or 0),
            "pf_employer_edli": float(statutory.get("pf_employer_edli", 0) or 0),
            "pf_employer_admin": float(statutory.get("pf_employer_admin", 0) or 0),
            "esi_employee": float(statutory.get("esi_employee", 0)),
            "professional_tax": float(statutory.get("professional_tax", 0)),
            "esi_employer": float(statutory.get("esi_employer", 0)),
            "esi_applies": bool(statutory.get("esi_applies", False)),
            "gross": float(gross),
            "monthly_ctc": float(struct.get("monthly_ctc") or 0) if has_structure else None,
            "structure_employer_contribution": float(structure_employer or 0) if has_structure else None,
            "paid_days": float(paid_days if paid_days is not None else denom),
            "period_days": float(denom),
            "prorated": prorate,
            "net_pay_formula": resolved.get("net_pay_formula"),
            "pf_mode": resolved.get("pf_mode"),
            "policy_source": policy.get("source") if policy else "legacy",
            "structure_wired": has_structure,
        }

        return {
            "gross_earnings": gross,
            "basic": basic,
            "hra": hra,
            "special_allowance": special_allowance,
            "overtime_pay": overtime_pay,
            "bonus": bonus,
            "total_deductions": total_deductions,
            "net_pay": net_pay,
            "employer_contribution": employer_contribution,
            "component_breakdown_json": breakdown,
            **statutory,
        }

    def calculate(self, row) -> None:
        if row.status not in {PayrollRunStatus.DRAFT.value}:
            raise InvalidPayrollRunState("Only draft runs can be calculated")
        row.status = PayrollRunStatus.CALCULATED.value

    def submit(self, row) -> None:
        if row.status != PayrollRunStatus.CALCULATED.value:
            raise InvalidPayrollRunState("Only calculated runs can be submitted")
        row.status = PayrollRunStatus.SUBMITTED.value

    def approve(self, row) -> None:
        if row.status != PayrollRunStatus.SUBMITTED.value:
            raise InvalidPayrollRunState("Only submitted runs can be approved")
        row.status = PayrollRunStatus.APPROVED.value

    def mark_posted(self, row) -> None:
        if row.status != PayrollRunStatus.APPROVED.value:
            raise InvalidPayrollRunState("Only approved runs can be posted")
        row.status = PayrollRunStatus.POSTED.value

    def mark_paid(self, row) -> None:
        if row.status != PayrollRunStatus.POSTED.value:
            raise InvalidPayrollRunState("Only posted runs can be marked paid")
        row.status = PayrollRunStatus.PAID.value
