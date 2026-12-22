"""Payroll Pydantic schemas."""

from decimal import Decimal
from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class OrmModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class PayrollPeriodCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    period_code: str
    period_name: str
    payroll_year: int
    payroll_month: int
    start_date: date
    end_date: date
    payment_date: date | None = None
    status: str | None = "open"

class PayrollPeriodGenerateRequest(BaseModel):
    company_id: UUID | None = None
    payroll_year: int
    payroll_month: int
    count: int = 1
    cycle_start_day: int | None = None
    skip_existing: bool = True

class PayrollPeriodUpdate(BaseModel):
    period_name: str | None = None
    payment_date: date | None = None
    status: str | None = None
    version: int | None = None

class PayrollPeriodResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    period_code: str
    period_name: str
    payroll_year: int
    payroll_month: int
    start_date: date
    end_date: date
    payment_date: date | None
    status: str
    company_id: UUID
    version: int

class SalaryStructureCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    structure_code: str | None = None
    structure_name: str
    effective_from: date
    effective_to: date | None = None
    currency_code: str = "INR"
    status: str | None = "draft"
    gross_ctc: Decimal = Decimal("0")
    basic_percent: Decimal = Decimal("0.6000")
    hra_percent_of_basic: Decimal = Decimal("0.5000")
    telephone_allowance: Decimal = Decimal("0")
    employer_contribution: Decimal = Decimal("1800")
    pf_percent: Decimal = Decimal("0.1200")
    pf_wage_ceiling: Decimal = Decimal("25000")
    pf_fixed_ceiling: Decimal = Decimal("3000")
    edli_admin_amount: Decimal = Decimal("0")
    esi_percent: Decimal = Decimal("0.0075")
    esi_monthly_ceiling: Decimal = Decimal("21000")

class SalaryStructureUpdate(BaseModel):
    structure_name: str | None = None
    effective_from: date | None = None
    effective_to: date | None = None
    currency_code: str | None = None
    status: str | None = None
    version: int | None = None
    gross_ctc: Decimal | None = None
    basic_percent: Decimal | None = None
    hra_percent_of_basic: Decimal | None = None
    telephone_allowance: Decimal | None = None
    employer_contribution: Decimal | None = None
    pf_percent: Decimal | None = None
    pf_wage_ceiling: Decimal | None = None
    pf_fixed_ceiling: Decimal | None = None
    edli_admin_amount: Decimal | None = None
    esi_percent: Decimal | None = None
    esi_monthly_ceiling: Decimal | None = None

class SalaryStructureResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    structure_code: str
    structure_name: str
    effective_from: date
    effective_to: date | None
    currency_code: str
    status: str
    company_id: UUID
    version: int
    gross_ctc: Decimal = Decimal("0")
    basic_percent: Decimal = Decimal("0.6000")
    hra_percent_of_basic: Decimal = Decimal("0.5000")
    telephone_allowance: Decimal = Decimal("0")
    employer_contribution: Decimal = Decimal("1800")
    basic_amount: Decimal = Decimal("0")
    hra_amount: Decimal = Decimal("0")
    special_allowance: Decimal = Decimal("0")
    ctc_amount: Decimal = Decimal("0")
    pf_percent: Decimal = Decimal("0.1200")
    pf_wage_ceiling: Decimal = Decimal("25000")
    pf_fixed_ceiling: Decimal = Decimal("3000")
    edli_admin_amount: Decimal = Decimal("0")
    esi_percent: Decimal = Decimal("0.0075")
    esi_monthly_ceiling: Decimal = Decimal("21000")

class SalaryComponentCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class SalaryComponentUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class SalaryComponentResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    component_code: str
    component_name: str
    component_class: str
    earning_type_id: UUID | None
    deduction_type_id: UUID | None
    calculation_method: str
    percentage_base_component_id: UUID | None
    is_taxable: bool
    is_statutory: bool
    gl_expense_account_id: UUID | None
    gl_liability_account_id: UUID | None
    status: str
    company_id: UUID
    version: int

class SalaryStructureLineCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class SalaryStructureLineUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class SalaryStructureLineResponse(OrmModel):
    id: UUID
    salary_structure_id: UUID
    salary_component_id: UUID
    sequence_no: int
    default_amount: Decimal | None
    default_percent: Decimal | None
    is_mandatory: bool
    status: str
    company_id: UUID
    version: int

class EmployeeSalaryCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_id: UUID
    salary_structure_id: UUID
    employment_id: UUID
    department_id: UUID | None = None
    effective_from: date
    effective_to: date | None = None
    ctc_amount: Decimal
    gross_amount: Decimal
    currency_code: str = "INR"
    status: str | None = "active"
    document_number: str | None = None

class EmployeeSalaryUpdate(BaseModel):
    salary_structure_id: UUID | None = None
    effective_from: date | None = None
    effective_to: date | None = None
    ctc_amount: Decimal | None = None
    gross_amount: Decimal | None = None
    currency_code: str | None = None
    status: str | None = None
    version: int | None = None

class EmployeeSalaryResponse(OrmModel):
    id: UUID
    document_number: str | None
    employee_id: UUID
    salary_structure_id: UUID
    employment_id: UUID
    department_id: UUID | None
    effective_from: date
    effective_to: date | None
    ctc_amount: Decimal
    gross_amount: Decimal
    currency_code: str
    status: str
    company_id: UUID
    branch_id: UUID
    version: int
    employee_name: str | None = None
    employee_code: str | None = None


class EmployeeSalaryComponentCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_salary_id: UUID
    employee_id: UUID
    salary_component_id: UUID
    amount: Decimal | None = None
    percent: Decimal | None = None
    override_flag: bool = False
    status: str | None = None


class EmployeeSalaryComponentUpdate(BaseModel):
    amount: Decimal | None = None
    percent: Decimal | None = None
    override_flag: bool | None = None
    status: str | None = None
    version: int | None = None


class EmployeeSalaryComponentResponse(OrmModel):
    id: UUID
    employee_salary_id: UUID
    employee_id: UUID
    salary_component_id: UUID
    amount: Decimal | None
    percent: Decimal | None
    override_flag: bool
    status: str
    company_id: UUID
    branch_id: UUID
    version: int


class PayrollPostingPostRequest(BaseModel):
    debit_account_id: UUID
    credit_account_id: UUID


class EarningTypeCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class EarningTypeUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class EarningTypeResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    earning_type_code: str
    earning_type_name: str
    is_recurring: bool
    status: str
    company_id: UUID
    version: int

class DeductionTypeCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class DeductionTypeUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class DeductionTypeResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    deduction_type_code: str
    deduction_type_name: str
    is_statutory: bool
    status: str
    company_id: UUID
    version: int

class TaxConfigurationCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class TaxConfigurationUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class TaxConfigurationResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    tax_config_code: str
    tax_config_name: str
    tax_type: str
    effective_from: date
    effective_to: date | None
    slabs_json: dict | list | None
    status: str
    company_id: UUID
    version: int

class StatutoryContributionCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class StatutoryContributionUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class StatutoryContributionResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    contribution_code: str
    contribution_name: str
    employee_rate_percent: Decimal
    employer_rate_percent: Decimal
    wage_ceiling_amount: Decimal | None
    effective_from: date
    effective_to: date | None
    salary_component_id: UUID | None
    status: str
    company_id: UUID
    version: int

class PayrollRunCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    payroll_period_id: UUID | None = None
    run_date: date | None = None
    run_type: str | None = None
    currency_code: str | None = None
    target_employee_id: UUID | None = None
    status: str | None = None

class PayrollRunUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class PayrollRunResponse(OrmModel):
    id: UUID
    document_number: str
    payroll_period_id: UUID
    run_date: date
    run_type: str
    employee_count: int
    total_gross: Decimal
    total_deduction: Decimal
    total_net: Decimal
    total_employer_cost: Decimal
    currency_code: str
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int

class PayrollRunLineCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    status: str | None = None

class PayrollRunLineUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class PayrollRunLineResponse(OrmModel):
    id: UUID
    payroll_run_id: UUID
    employee_id: UUID
    employee_salary_id: UUID | None
    department_id: UUID | None
    employment_id: UUID
    paid_days: Decimal
    lop_days: Decimal
    leave_days: Decimal
    period_days: Decimal
    primary_shift_id: UUID | None = None
    day_summary_json: dict | None = None
    gross_earnings: Decimal
    total_deductions: Decimal
    net_pay: Decimal
    employer_contribution: Decimal
    component_breakdown_json: dict | None
    status: str
    company_id: UUID
    branch_id: UUID
    version: int

class PayslipCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    payroll_run_id: UUID
    payroll_run_line_id: UUID
    employee_id: UUID
    payroll_period_id: UUID
    gross_salary: Decimal
    total_deductions: Decimal
    net_salary: Decimal
    payslip_json: dict | None = None
    delivery_status: str | None = "pending"
    payment_status: str | None = "unpaid"
    status: str | None = "generated"

class PayslipUpdate(BaseModel):
    status: str | None = None
    delivery_status: str | None = None
    payment_status: str | None = None
    payslip_json: dict | None = None
    version: int | None = None

class GeneratePayslipsRequest(BaseModel):
    issue: bool = False

class PayslipSendRequest(BaseModel):
    month: str
    company_id: UUID | None = None
    resend: bool = False

class PayslipSendRetryRequest(BaseModel):
    month: str
    company_id: UUID | None = None

class PayslipResponse(OrmModel):
    id: UUID
    document_number: str
    payroll_run_id: UUID
    payroll_run_line_id: UUID
    employee_id: UUID
    employee_code: str | None = None
    employee_name: str | None = None
    payroll_period_id: UUID
    gross_salary: Decimal
    total_deductions: Decimal
    net_salary: Decimal
    payslip_json: dict | None
    issued_at: datetime | None
    delivery_status: str
    payment_status: str
    bank_export_uri: str | None
    status: str
    company_id: UUID
    branch_id: UUID
    version: int
    # Computed FY YTD / annual projection / tax summary (not persisted).
    fy_summary: dict | None = None

class BonusCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_id: UUID
    payroll_period_id: UUID | None = None
    bonus_type: str = "other"
    amount: Decimal
    status: str | None = "draft"

class BonusUpdate(BaseModel):
    status: str | None = None
    amount: Decimal | None = None
    bonus_type: str | None = None
    payroll_period_id: UUID | None = None
    version: int | None = None

class BonusResponse(OrmModel):
    id: UUID
    document_number: str
    employee_id: UUID
    payroll_period_id: UUID | None
    bonus_type: str
    amount: Decimal
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int

class ReimbursementCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_id: UUID
    reimbursement_type: str
    claim_amount: Decimal
    payroll_period_id: UUID | None = None
    status: str | None = None

class ReimbursementUpdate(BaseModel):
    status: str | None = None
    approved_amount: Decimal | None = None
    version: int | None = None

class ReimbursementResponse(OrmModel):
    id: UUID
    document_number: str
    employee_id: UUID
    payroll_period_id: UUID | None
    reimbursement_type: str
    claim_amount: Decimal
    approved_amount: Decimal | None
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int

class LoanCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_id: UUID
    loan_type: str = "personal"
    principal_amount: Decimal
    emi_amount: Decimal
    interest_rate: Decimal = Decimal("0")
    installment_count: int
    start_date: date
    end_date: date | None = None
    outstanding_amount: Decimal | None = None
    status: str | None = None

class LoanUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class LoanResponse(OrmModel):
    id: UUID
    document_number: str
    employee_id: UUID
    loan_type: str
    principal_amount: Decimal
    emi_amount: Decimal
    interest_rate: Decimal
    installment_count: int
    start_date: date
    end_date: date | None
    outstanding_amount: Decimal
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    company_id: UUID
    branch_id: UUID
    version: int

class LoanInstallmentCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    status: str | None = None

class LoanInstallmentUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class LoanInstallmentResponse(OrmModel):
    id: UUID
    loan_id: UUID
    employee_id: UUID
    installment_no: int
    due_date: date
    payroll_period_id: UUID | None
    due_amount: Decimal
    paid_amount: Decimal
    payroll_run_line_id: UUID | None
    status: str
    company_id: UUID
    branch_id: UUID
    version: int

class PayrollAdjustmentCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    employee_id: UUID
    payroll_period_id: UUID
    salary_component_id: UUID | None = None
    adjustment_type: str = "earning"
    amount: Decimal
    reason: str | None = None
    status: str | None = "draft"

class PayrollAdjustmentUpdate(BaseModel):
    status: str | None = None
    amount: Decimal | None = None
    reason: str | None = None
    adjustment_type: str | None = None
    version: int | None = None

class PayrollAdjustmentResponse(OrmModel):
    id: UUID
    document_number: str
    employee_id: UUID
    payroll_period_id: UUID
    salary_component_id: UUID | None
    adjustment_type: str
    amount: Decimal
    reason: str | None
    status: str
    company_id: UUID
    branch_id: UUID
    version: int

class PayrollPostingCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID
    status: str | None = None

class PayrollPostingUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class PayrollPostingResponse(OrmModel):
    id: UUID
    document_number: str
    payroll_run_id: UUID
    payroll_period_id: UUID
    fiscal_year_id: UUID | None
    period_id: UUID | None
    posting_type: str
    debit_total: Decimal
    credit_total: Decimal
    finance_journal_id: UUID | None
    idempotency_key: str
    status: str
    workflow_status: str | None
    workflow_instance_id: UUID | None
    error_message: str | None
    company_id: UUID
    branch_id: UUID
    version: int

class PayrollSummaryCreate(BaseModel):
    company_id: UUID | None = None
    status: str | None = None

class PayrollSummaryUpdate(BaseModel):
    status: str | None = None
    version: int | None = None

class PayrollSummaryResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    payroll_run_id: UUID
    payroll_period_id: UUID
    department_id: UUID | None
    employee_count: int
    total_gross: Decimal
    total_deduction: Decimal
    total_net: Decimal
    total_employer_cost: Decimal
    summary_json: dict | None
    status: str
    company_id: UUID
    version: int


class PayrollPolicyEnsureRequest(BaseModel):
    company_id: UUID | None = None


class PayrollPolicyCreate(BaseModel):
    company_id: UUID | None = None
    branch_id: UUID | None = None
    policy_code: str = "DEFAULT"
    policy_name: str = "Standard monthly payroll (20th-20th)"
    effective_from: date
    effective_to: date | None = None
    status: str = "draft"
    payroll_cycle_type: str = "day_20_to_20"
    payroll_cycle_start_day: int = 21
    leave_cycle_type: str = "calendar_month"
    leave_balance_credit_timing: str = "after_calendar_month_end"
    salary_proration_mode: str = "per_day_x_over_n"
    period_day_denominator: str = "fixed_30"
    lop_source: str = "attendance"
    basic_percent: Decimal = Decimal("0.6000")
    hra_percent_of_basic: Decimal = Decimal("0.5000")
    pf_mode: str = "statutory_percent"
    pf_employee_amount: Decimal | None = Decimal("1800")
    pf_employer_amount: Decimal | None = Decimal("1900")
    pf_total_amount: Decimal | None = Decimal("3700")
    pf_employee_percent: Decimal | None = Decimal("0.1200")
    pf_employer_percent: Decimal | None = Decimal("0.1300")
    pf_wage_ceiling: Decimal | None = Decimal("25000")
    pf_on_lop: str = "percentage_of_pf_wage"
    sandwich_enabled: bool = True
    sandwich_off_becomes: str = "lop"
    sandwich_triggers: str = "both"
    net_pay_formula: str = "gross_minus_employee_pf_only"
    attendance_rules_json: dict | None = None
    notes: str | None = None


class PayrollPolicyUpdate(BaseModel):
    policy_name: str | None = None
    effective_from: date | None = None
    effective_to: date | None = None
    status: str | None = None
    payroll_cycle_type: str | None = None
    payroll_cycle_start_day: int | None = None
    leave_cycle_type: str | None = None
    leave_balance_credit_timing: str | None = None
    salary_proration_mode: str | None = None
    period_day_denominator: str | None = None
    lop_source: str | None = None
    basic_percent: Decimal | None = None
    hra_percent_of_basic: Decimal | None = None
    pf_mode: str | None = None
    pf_employee_amount: Decimal | None = None
    pf_employer_amount: Decimal | None = None
    pf_total_amount: Decimal | None = None
    pf_employee_percent: Decimal | None = None
    pf_employer_percent: Decimal | None = None
    pf_wage_ceiling: Decimal | None = None
    pf_on_lop: str | None = None
    sandwich_enabled: bool | None = None
    sandwich_off_becomes: str | None = None
    sandwich_triggers: str | None = None
    net_pay_formula: str | None = None
    attendance_rules_json: dict | None = None
    notes: str | None = None
    version: int | None = None


class PayrollPolicyResponse(OrmModel):
    id: UUID
    branch_id: UUID | None
    policy_code: str
    policy_name: str
    effective_from: date
    effective_to: date | None
    status: str
    payroll_cycle_type: str
    payroll_cycle_start_day: int
    leave_cycle_type: str
    leave_balance_credit_timing: str
    salary_proration_mode: str
    period_day_denominator: str
    lop_source: str
    basic_percent: Decimal
    hra_percent_of_basic: Decimal
    pf_mode: str
    pf_employee_amount: Decimal | None
    pf_employer_amount: Decimal | None
    pf_total_amount: Decimal | None
    pf_employee_percent: Decimal | None = None
    pf_employer_percent: Decimal | None = None
    pf_wage_ceiling: Decimal | None = None
    pf_on_lop: str = "percentage_of_pf_wage"
    sandwich_enabled: bool = True
    sandwich_off_becomes: str = "lop"
    sandwich_triggers: str = "both"
    net_pay_formula: str
    attendance_rules_json: dict | None
    notes: str | None
    company_id: UUID
    version: int
