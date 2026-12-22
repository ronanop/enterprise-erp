/** Enterprise Payroll Management - types */

export type PayrollRunStatus =
  | "draft"
  | "processing"
  | "pending_hr"
  | "pending_finance"
  | "approved"
  | "paid"
  | "locked"
  | "cancelled";

export type LockStatus = "locked" | "unlocked";
export type RevisionReason = "promotion" | "increment" | "correction";
export type TaxRegime = "old" | "new";
export type SalaryStatus = "active" | "hold" | "inactive";
export type BonusType = "festival" | "performance" | "retention" | "referral";
export type ReimbType = "travel" | "fuel" | "internet" | "food" | "medical" | "other";
export type ReimbStatus = "pending" | "approved" | "rejected" | "paid";

export type SalaryStructure = {
  id: string;
  name: string;
  code?: string;
  status?: string;
  /** Excel G — Gross CTC (monthly). */
  grossCtc?: number;
  /** Excel I: fraction of monthly CTC (default 0.60). */
  basicPercent?: number;
  /** Excel J: fraction of Basic (default 0.50). */
  hraPercentOfBasic?: number;
  telephoneAllowance?: number;
  employerContribution?: number;
  ctcAmount?: number;
  pfPercent?: number;
  pfWageCeiling?: number;
  pfFixedCeiling?: number;
  edliAdminAmount?: number;
  esiPercent?: number;
  esiMonthlyCeiling?: number;
  effectiveFrom?: string;
  version?: number;
  basic: number;
  hra: number;
  specialAllowance: number;
  medicalAllowance: number;
  travelAllowance: number;
  foodAllowance: number;
  internetAllowance: number;
  bonus: number;
  incentives: number;
  overtime: number;
  arrears: number;
  reimbursement: number;
  otherEarnings: number;
  pf: number;
  esi: number;
  professionalTax: number;
  tds: number;
  loanRecovery: number;
  advanceRecovery: number;
  insurance: number;
  otherDeductions: number;
  createdAt: string;
};

/** Cache Digitech monthly CTC templates (amounts in INR). */
export type SalaryStructureTemplate = Omit<SalaryStructure, "id" | "createdAt">;

export const CACHE_DIGITECH_STRUCTURES: SalaryStructureTemplate[] = [
  {
    code: "SS-INTERN",
    name: "Intern Structure",
    basic: 10000,
    hra: 4000,
    specialAllowance: 2500,
    medicalAllowance: 500,
    travelAllowance: 1000,
    foodAllowance: 0,
    internetAllowance: 500,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1200,
    esi: 0,
    professionalTax: 0,
    tds: 0,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 0,
    otherDeductions: 0,
  },
  {
    code: "SS-JUNIOR",
    name: "Junior Structure",
    basic: 18000,
    hra: 7200,
    specialAllowance: 4500,
    medicalAllowance: 1250,
    travelAllowance: 1600,
    foodAllowance: 0,
    internetAllowance: 500,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 500,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 200,
    otherDeductions: 0,
  },
  {
    code: "SS-ENG",
    name: "Engineer Structure",
    basic: 35000,
    hra: 14000,
    specialAllowance: 10000,
    medicalAllowance: 1250,
    travelAllowance: 2400,
    foodAllowance: 0,
    internetAllowance: 1000,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 3500,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 300,
    otherDeductions: 0,
  },
  {
    code: "SS-SENIOR",
    name: "Senior Engineer Structure",
    basic: 55000,
    hra: 22000,
    specialAllowance: 18000,
    medicalAllowance: 2500,
    travelAllowance: 3200,
    foodAllowance: 0,
    internetAllowance: 1500,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 8000,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 500,
    otherDeductions: 0,
  },
  {
    code: "SS-LEAD",
    name: "Lead Structure",
    basic: 75000,
    hra: 30000,
    specialAllowance: 28000,
    medicalAllowance: 3000,
    travelAllowance: 4000,
    foodAllowance: 0,
    internetAllowance: 2000,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 14000,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 800,
    otherDeductions: 0,
  },
  {
    code: "SS-MGR",
    name: "Manager Structure",
    basic: 100000,
    hra: 40000,
    specialAllowance: 40000,
    medicalAllowance: 4000,
    travelAllowance: 5000,
    foodAllowance: 0,
    internetAllowance: 2500,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 22000,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 1000,
    otherDeductions: 0,
  },
  {
    code: "SS-DIR",
    name: "Director Structure",
    basic: 150000,
    hra: 60000,
    specialAllowance: 70000,
    medicalAllowance: 5000,
    travelAllowance: 8000,
    foodAllowance: 0,
    internetAllowance: 3000,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 40000,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 1500,
    otherDeductions: 0,
  },
  {
    code: "SS-EXEC",
    name: "Executive Structure",
    basic: 220000,
    hra: 88000,
    specialAllowance: 120000,
    medicalAllowance: 8000,
    travelAllowance: 12000,
    foodAllowance: 0,
    internetAllowance: 5000,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    pf: 1800,
    esi: 0,
    professionalTax: 200,
    tds: 70000,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 2500,
    otherDeductions: 0,
  },
];

export type EmployeeSalary = {
  id: string;
  employeeId: string;
  /** Emp code (CT…) when known — prefer over UUID in Generate preview. */
  employeeCode?: string;
  employeeName: string;
  structureId: string;
  structureName: string;
  effectiveDate: string;
  monthlyCtc: number;
  annualCtc: number;
  payrollGroup: string;
  bankAccount: string;
  bankName?: string;
  taxRegime: TaxRegime;
  salaryStatus: SalaryStatus;
  department: string;
};

/** Office = biometric attendance locked; Client = Present/Leave/WO/LOP editable. */
export type PayrollWorkforceCategory = "office" | "client";

export type PayrollAttendanceOverride = {
  employeeId: string;
  presentDays?: number;
  leaveDays?: number;
  weeklyOff?: number;
  lopDays?: number;
};

export type PayrollRun = {
  id: string;
  runCode: string;
  month: string; // YYYY-MM anchor for pay cycle
  monthLabel: string;
  cycleStart: string;
  cycleEnd: string;
  cycleCutoverDay: number;
  cycleLabel: string;
  /** Which workforce this run covers (office_staff vs client_side). */
  workforceCategory?: PayrollWorkforceCategory;
  employeeCount: number;
  grossTotal: number;
  deductionTotal: number;
  netTotal: number;
  status: PayrollRunStatus;
  attendanceSynced: boolean;
  leaveSynced: boolean;
  otSynced: boolean;
  createdAt: string;
  updatedAt: string;
  approvedBy?: string;
};

export type PayrollEmployeeAttendance = {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  presentDays: number;
  leaveDays: number;
  absentDays: number;
  halfDays: number;
  holidays: number;
  weeklyOff: number;
  lopDays?: number;
  payableDays: number;
  workingDaysInCycle: number;
  periodDays?: number;
  attendanceFactor: number;
};

export type PayrollPayItem = { label: string; amount: number };

export type PayrollRunEmployeeLine = {
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  department: string;
  bankAccount: string;
  bankName?: string;
  presentDays: number;
  leaveDays: number;
  absentDays: number;
  halfDays?: number;
  unpaidLeaveDays?: number;
  holidays?: number;
  weeklyOff?: number;
  lopDays?: number;
  sandwichLopDays?: number;
  lateCount?: number;
  payableDays: number;
  workingDaysInCycle: number;
  periodDays?: number;
  attendanceFactor: number;
  monthlyCtc: number;
  employerContribution?: number;
  earnings: PayrollPayItem[];
  deductionItems: PayrollPayItem[];
  gross: number;
  deductionTotal: number;
  net: number;
};

export type MonthLock = {
  id: string;
  month: string;
  monthLabel: string;
  reason: string;
  approvedBy: string;
  lockedAt: string;
  status: LockStatus;
  unlockReason?: string;
  unlockedAt?: string;
  unlockedBy?: string;
};

export type SalaryRevision = {
  id: string;
  employeeId: string;
  employeeName: string;
  oldSalary: number;
  newSalary: number;
  effectiveDate: string;
  reason: RevisionReason;
  createdAt: string;
};

export type BonusRecord = {
  id: string;
  employeeId?: string;
  employeeName: string;
  bonusType: BonusType;
  amount: number;
  month: string;
  createdAt: string;
};

export type PayrollAdjustmentRecord = {
  id: string;
  employeeId: string;
  employeeName: string;
  kind: "arrears" | "incentive" | "other";
  amount: number;
  month: string;
  status: "draft" | "applied" | "cancelled";
  createdAt: string;
};

export type ReimbursementRecord = {
  id: string;
  employeeName: string;
  reimbType: ReimbType;
  amount: number;
  status: ReimbStatus;
  createdAt: string;
};

export type LoanRecord = {
  id: string;
  employeeName: string;
  loanAmount: number;
  installments: number;
  remainingBalance: number;
  recoveryPerMonth: number;
  createdAt: string;
};

/** Backend-computed FY YTD / projection / tax summary attached to payslip API responses. */
export type PayslipFySummary = {
  fiscal_start_month?: number;
  tax_regime?: TaxRegime | string;
  year_label?: string;
  ytd_label?: string;
  projection_label?: string;
  ytd?: {
    earnings?: number | null;
    deductions?: number | null;
    net?: number | null;
    tds?: number | null;
    /** Reconstructed TDS when Deduction (B) had no Tax line — not cash deposited. */
    tds_estimated?: number | null;
    tds_includes_estimated?: boolean;
    pf_employee?: number | null;
    professional_tax?: number | null;
    lop?: number | null;
    months?: number;
  };
  projection?: {
    earnings?: number;
    deductions?: number;
    net?: number;
    tds_year?: number;
    month_tds?: number;
    balance_months?: number;
    remaining_tds_total?: number;
    remaining_net_total?: number | null;
    next_months?: string[];
    next_month_tds?: number;
    start_month?: string;
    months?: number;
    missing_months?: number;
  };
  tax?: {
    regime?: TaxRegime | string;
    annual_gross?: number;
    standard_deduction?: number;
    hra_exemption?: number;
    section_80c?: number;
    section_80d?: number;
    taxable_income?: number;
    estimated_annual_tax?: number;
    ytd_tds?: number;
    /** Reconstructed portion of YTD TDS (projection/audit only). */
    ytd_tds_estimated?: number;
    ytd_tds_includes_estimated?: boolean;
    balance_tds?: number;
  };
};

export type PayslipRecord = {
  id: string;
  payslipCode: string;
  runId: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  companyId?: string;
  deliveryStatus?: string;
  month: string;
  monthLabel: string;
  department: string;
  bankAccount: string;
  presentDays: number;
  leaveDays: number;
  /** Paid-leave days. `leaveDays` is the same figure for older slips. */
  unpaidLeaveDays?: number;
  /** Marked absent days from attendance. */
  absentDays?: number;
  /** Half-day attendance count. */
  halfDays?: number;
  /** Scheduled working days, excluding weekly offs and holidays. */
  scheduledWorkingDays?: number;
  /** Late marks from attendance. */
  lateCount?: number;
  payableDays?: number;
  periodDays?: number;
  /** Payroll cycle start (ISO date) from payslip_json.period.start — used for split-month PF. */
  periodStart?: string;
  /** Payroll cycle end (ISO date) from payslip_json.period.end — used for split-month PF. */
  periodEnd?: string;
  /** Optional paid days before PF ceiling change (Sep 17 2026) when cycle spans the boundary. */
  preChangePaidDays?: number;
  /** Optional paid days on/after PF ceiling change. */
  postChangePaidDays?: number;
  lopDays?: number;
  /** Sandwich LOP days (offs converted to LOP). */
  sandwichLopDays?: number;
  weeklyOff?: number;
  holidays?: number;
  paymentStatus?: string;
  /** Payslip lifecycle: generated | issued | void (draft/cancelled excluded from YTD). */
  status?: string;
  employerContribution?: number;
  earnings: { label: string; amount: number }[];
  deductions: { label: string; amount: number }[];
  gross: number;
  totalDeductions: number;
  net: number;
  taxRegime: TaxRegime;
  generatedAt: string;
  /** Set when loaded from API payslip_json.export_text */
  exportText?: string;
  /** Backend FY summary — preferred over client recalculation when present. */
  fySummary?: PayslipFySummary | null;
};

export type PayrollAudit = {
  id: string;
  action: string;
  detail: string;
  actor: string;
  at: string;
};

export type PayrollFilters = {
  query: string;
  status: string;
  month: string;
  customMonth: string;
  dateFrom: string;
  dateTo: string;
};

export function emptyPayrollFilters(): PayrollFilters {
  return { query: "", status: "all", month: "all", customMonth: "", dateFrom: "", dateTo: "" };
}

export const RUN_STATUS_LABELS: Record<PayrollRunStatus, string> = {
  draft: "Draft",
  processing: "Processing",
  /** Legacy — approvals disabled; normalized to approved on load. */
  pending_hr: "Approved",
  /** Legacy — approvals disabled; normalized to approved on load. */
  pending_finance: "Approved",
  approved: "Approved",
  paid: "Paid",
  locked: "Locked",
  cancelled: "Cancelled",
};

export function monthLabel(ym: string): string {
  if (!ym || ym.length < 7) return ym;
  const [y, m] = ym.split("-").map(Number);
  const names = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${names[(m || 1) - 1]} ${y}`;
}

export function roundInr(n: number): number {
  return Math.max(0, Math.round(Number.isFinite(n) ? n : 0));
}

/** CTC split from Gross CTC. Basic 50%, HRA 50% of Basic, PF 12% capped, Special = remainder. */
export const SALARY_SPLIT = {
  basicPctOfCtc: 0.6,
  hraPctOfBasic: 0.5,
  pfPctOfBasic: 0.12,
  pfMonthlyCeiling: 1800,
} as const;

export type SalarySplitOverrides = Partial<{
  basic: number;
  hra: number;
  medical: number;
  travel: number;
  pf: number;
}>;

export function splitSalaryFromGrossCtc(grossCtc: number, overrides?: SalarySplitOverrides) {
  const ctc = roundInr(grossCtc);
  const basic = overrides?.basic ?? roundInr(ctc * SALARY_SPLIT.basicPctOfCtc);
  const hra = overrides?.hra ?? roundInr(basic * SALARY_SPLIT.hraPctOfBasic);
  const medical = overrides?.medical ?? 0;
  const travel = overrides?.travel ?? 0;
  const pf = overrides?.pf ?? SALARY_SPLIT.pfMonthlyCeiling;
  const specialAllowance = roundInr(ctc - basic - hra - medical - travel - pf);
  return { basic, hra, medical, travel, pf, specialAllowance };
}

export function structureGross(s: SalaryStructure): number {
  if ((s.grossCtc ?? 0) > 0) return roundInr(s.grossCtc ?? 0);
  return (
    s.basic +
    s.hra +
    s.specialAllowance +
    s.medicalAllowance +
    s.travelAllowance +
    s.foodAllowance +
    s.internetAllowance +
    s.bonus +
    s.incentives +
    s.overtime +
    s.arrears +
    s.reimbursement +
    s.otherEarnings
  );
}

/** Excel N — CTC = SUM(I:M). Falls back to earnings + employer PF. */
export function structureCtc(s: SalaryStructure): number {
  if ((s.ctcAmount ?? 0) > 0) return roundInr(s.ctcAmount ?? 0);
  if ((s.grossCtc ?? 0) > 0) return roundInr(s.grossCtc ?? 0);
  return structureGross(s) + s.pf;
}

export function structureDeductions(s: SalaryStructure): number {
  return (
    s.pf +
    s.esi +
    s.professionalTax +
    s.tds +
    s.loanRecovery +
    s.advanceRecovery +
    s.insurance +
    s.otherDeductions
  );
}
