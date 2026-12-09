/**
 * Payroll CTC + statutory formulas (mapped from Payroll Calculator.xlsx, corrected).
 * Full FY 2026-27 EPF/ESI/tax live in `@/lib/payroll-statutory` — this file keeps
 * CTC split + thin wrappers used by existing payroll UI.
 */

import {
  calculateEsi,
  calculatePf,
  computeCodeWagesSec288,
} from "@/lib/payroll-statutory";

export type CtcSplitInput = {
  grossCtc: number;
  basicPercent: number;
  hraPercentOfBasic: number;
  telephoneAllowance: number;
  employerContribution: number;
};

export type CtcSplit = {
  monthlyCtc: number;
  basic: number;
  hra: number;
  specialAllowance: number;
  telephoneAllowance: number;
  employerContribution: number;
  /** Employee earnings at full month (excludes employer contribution). */
  employeeGross: number;
  ctc: number;
  difference: number;
  /** False when Special would be negative. */
  valid: boolean;
};

export type StatutoryInput = {
  pfPercent: number;
  /** PF wage ceiling (Excel used 25000; EPFO default often 15000). */
  pfWageCeiling: number;
  /** @deprecated Ignored — PF = MIN(wage, ceiling) × rate. Kept for API compat. */
  pfFixedCeiling?: number;
  edliAdminAmount: number;
  esiPercent: number;
  esiEmployerPercent?: number;
  esiMonthlyCeiling: number;
  totalDays: number;
  payableDays: number;
  advanceArrear: number;
  /** TDS already deducted this FY (Excel AF). */
  tdsAlreadyDeducted?: number;
  /** Remaining payroll months including current (default 12). */
  remainingMonths?: number;
};

export const EXCEL_DEFAULTS = {
  basicPercent: 0.6,
  hraPercentOfBasic: 0.5,
  telephoneAllowance: 0,
  employerContribution: 1800,
  pfPercent: 0.12,
  /** Employer PF + admin bundle (Excel audit: 13% of PF wage used). */
  employerPfPercent: 0.13,
  /** Matches sheet Y: IF(X<25000, X*12%, 3000) ≡ MIN(X,25000)*12%. */
  pfWageCeiling: 25000,
  pfWageCeilingOld: 15000,
  /** EPFO ceiling raised 15k → 25k (Excel: 17 Sep 2026). */
  pfCeilingChangeDate: "2026-09-17",
  pfFixedCeiling: 3000,
  edliAdminAmount: 0,
  esiPercent: 0.0075,
  esiEmployerPercent: 0.0325,
  esiMonthlyCeiling: 21000,
  totalDays: 30,
  payableDays: 30,
  advanceArrear: 0,
} as const;

export function rupee(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

/** Excel ROUND(x, 2) for earned salary. */
export function money2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/** Excel ROUND(x, -1) for yearly tax. */
export function roundTaxNearest10(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n / 10) * 10;
}

export function roundUpRupee(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.ceil(n));
}

/** Y = MIN(PF wage, ceiling) × rate */
export function employeePfFromWage(
  pfWage: number,
  percent: number = EXCEL_DEFAULTS.pfPercent,
  ceiling: number = EXCEL_DEFAULTS.pfWageCeiling,
): number {
  const base = Math.max(0, pfWage);
  const cap = ceiling > 0 ? Math.min(base, ceiling) : base;
  return rupee(cap * percent);
}

export function pfCeilingOn(isoDate?: string | null): number {
  if (!isoDate) return EXCEL_DEFAULTS.pfWageCeiling;
  const d = String(isoDate).slice(0, 10);
  return d >= EXCEL_DEFAULTS.pfCeilingChangeDate
    ? EXCEL_DEFAULTS.pfWageCeiling
    : EXCEL_DEFAULTS.pfWageCeilingOld;
}

/**
 * Month_Wise col F — PF salary limit used.
 * Normal: MIN(wage × paid/period, ceiling)
 * Spanning 17-Sep-2026: day-weighted 15k / 25k blend (Excel Sep row).
 */
export function pfWageLimitUsed(opts: {
  basicPlusSpecial: number;
  paidDays: number;
  periodDays: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}): number {
  const wage = Math.max(0, opts.basicPlusSpecial);
  const paid = Math.max(0, opts.paidDays);
  const period = opts.periodDays;
  if (!(period > 0) || paid <= 0 || wage <= 0) return 0;

  const start = opts.periodStart ? String(opts.periodStart).slice(0, 10) : "";
  const end = opts.periodEnd ? String(opts.periodEnd).slice(0, 10) : "";
  const change = EXCEL_DEFAULTS.pfCeilingChangeDate;

  if (start && end && start < change && change <= end) {
    const startMs = Date.parse(`${start}T00:00:00Z`);
    const changeMs = Date.parse(`${change}T00:00:00Z`);
    const daysBefore = Math.max(0, Math.round((changeMs - startMs) / 86400000));
    const daysAfter = Math.max(0, period - daysBefore);
    const paidBefore = (paid * daysBefore) / period;
    const paidAfter = paid - paidBefore;
    const part1 = Math.min(
      (wage * paidBefore) / period,
      (EXCEL_DEFAULTS.pfWageCeilingOld * paidBefore) / period,
    );
    const part2 = Math.min(
      (wage * paidAfter) / period,
      (EXCEL_DEFAULTS.pfWageCeiling * paidAfter) / period,
    );
    return money2(part1 + part2);
  }

  const ceiling = pfCeilingOn(end || start);
  return money2(Math.min((wage * paid) / period, ceiling));
}

export function excelEmployeePf(opts: {
  basicPlusSpecial: number;
  paidDays: number;
  periodDays: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}): number {
  if (opts.periodStart && opts.periodEnd) {
    return calculatePf(
      opts.basicPlusSpecial,
      String(opts.periodStart).slice(0, 10),
      String(opts.periodEnd).slice(0, 10),
      opts.paidDays,
    ).eePf;
  }
  return rupee(pfWageLimitUsed(opts) * EXCEL_DEFAULTS.pfPercent);
}

/** Company PF + admin = 13% of PF wage used (not deducted from net). */
export function excelEmployerPf(opts: {
  basicPlusSpecial: number;
  paidDays: number;
  periodDays: number;
  periodStart?: string | null;
  periodEnd?: string | null;
}): number {
  if (opts.periodStart && opts.periodEnd) {
    return calculatePf(
      opts.basicPlusSpecial,
      String(opts.periodStart).slice(0, 10),
      String(opts.periodEnd).slice(0, 10),
      opts.paidDays,
    ).erTotalExcel13Pct;
  }
  return rupee(pfWageLimitUsed(opts) * EXCEL_DEFAULTS.employerPfPercent);
}

export function earnedSalary(monthly: number, paidDays: number, periodDays: number): number {
  if (!(periodDays > 0)) return 0;
  return money2(monthly * paidDays / periodDays);
}

/** Excel H–N */
export function computeCtcSplit(input: CtcSplitInput): CtcSplit {
  const monthlyCtc = rupee(input.grossCtc);
  const basic = rupee(monthlyCtc * input.basicPercent);
  const hra = rupee(basic * input.hraPercentOfBasic);
  const telephoneAllowance = rupee(input.telephoneAllowance);
  const employerContribution = rupee(input.employerContribution);
  const specialRaw = monthlyCtc - basic - hra - employerContribution - telephoneAllowance;
  const specialAllowance = rupee(specialRaw);
  const employeeGross = rupee(basic + hra + specialAllowance + telephoneAllowance);
  const ctc = rupee(employeeGross + employerContribution);
  return {
    monthlyCtc,
    basic,
    hra,
    specialAllowance,
    telephoneAllowance,
    employerContribution,
    employeeGross,
    ctc,
    difference: rupee(ctc - monthlyCtc),
    valid: specialRaw >= -0.5,
  };
}

/** Excel AG2 — new regime (standard deduction ₹75,000 inside); ROUND to nearest ₹10. */
export function tdsForTheYear(annualSalary: number): number {
  const ni = Math.max(0, annualSalary - 75000);
  const baseTax =
    Math.max(0, ni - 400000) * 0.05 +
    Math.max(0, ni - 800000) * 0.05 +
    Math.max(0, ni - 1200000) * 0.05 +
    Math.max(0, ni - 1600000) * 0.05 +
    Math.max(0, ni - 2000000) * 0.05 +
    Math.max(0, ni - 2400000) * 0.05;
  const taxAfterRebate = ni <= 1200000 ? 0 : Math.min(baseTax, ni - 1200000);
  let totalBeforeCess = taxAfterRebate;
  if (ni > 10000000) {
    totalBeforeCess = Math.min(taxAfterRebate * 1.15, 2838000 + (ni - 10000000));
  } else if (ni > 5000000) {
    totalBeforeCess = Math.min(taxAfterRebate * 1.1, 1080000 + (ni - 5000000));
  }
  return roundTaxNearest10(totalBeforeCess * 1.04);
}

/** Excel AH — remaining tax / remaining months (falls back to ÷12). */
export function tdsForTheMonth(
  annualSalary: number,
  opts?: { alreadyDeducted?: number; remainingMonths?: number },
): number {
  const yearly = tdsForTheYear(annualSalary);
  const remaining = Math.max(0, yearly - (opts?.alreadyDeducted ?? 0));
  const months = Math.max(1, Math.floor(opts?.remainingMonths ?? 12));
  return roundUpRupee(remaining / months);
}

/** Old-regime tax on already-reduced taxable income (slabs + §87A + 4% cess). */
export function oldRegimeTaxOnTaxable(taxableIncome: number): number {
  const ti = Math.max(0, taxableIncome);
  let tax =
    Math.max(0, Math.min(ti, 500000) - 250000) * 0.05 +
    Math.max(0, Math.min(ti, 1000000) - 500000) * 0.2 +
    Math.max(0, ti - 1000000) * 0.3;
  if (ti <= 500000) tax = Math.max(0, tax - 12500);
  let totalBeforeCess = tax;
  if (ti > 10000000) {
    totalBeforeCess = Math.min(tax * 1.15, tax + (ti - 10000000) * 0.37);
  } else if (ti > 5000000) {
    totalBeforeCess = Math.min(tax * 1.1, tax + (ti - 5000000) * 0.37);
  }
  return rupee(totalBeforeCess * 1.04);
}

export type PayablePreview = {
  payableBasic: number;
  payableHra: number;
  payableSpecial: number;
  payableTelephone: number;
  gross: number;
  /** Sec 2(88) code wages (full month). */
  codeWages: number;
  /** Excel X — payable basic + special (uncapped). */
  pfWage: number;
  /** PF wage after statutory ceiling (used for 12%/13%). */
  pfWageUsed: number;
  pf: number;
  employerPf: number;
  employerEps: number;
  employerEpf: number;
  employerEdli: number;
  employerAdmin: number;
  /** @deprecated Prefer employerEdli + employerAdmin — kept for older callers. */
  edli: number;
  esi: number;
  employerEsi: number;
  tdsYear: number;
  tdsMonth: number;
  /** Employee deductions only (EE PF + EE ESI + TDS). */
  totalDed: number;
  net: number;
  /** Excel AE = N×12 (full CTC annual, matches sheet). */
  annualSalary: number;
  employerCost: number;
};

/**
 * Suggest employer CTC bucket (M) — matches Cache Excel:
 *   IF(PF Yes, MIN(3000, …) / 12% of PF wage used, 0)
 * = EPS 8.33% + EPF 3.67% (= EE PF amount when ceiling-restricted).
 * EDLI 0.5% + Admin 0.5% (₹250 at ₹25k) are NOT in CTC — slip info only.
 */
export function suggestEmployerContributionFromCtc(input: {
  grossCtc: number;
  basicPercent: number;
  hraPercentOfBasic: number;
  telephoneAllowance?: number;
  periodStart?: string;
  periodEnd?: string;
}): number {
  const telephoneAllowance = rupee(input.telephoneAllowance ?? 0);
  let employerContribution = 0;
  for (let i = 0; i < 4; i++) {
    const split = computeCtcSplit({
      grossCtc: input.grossCtc,
      basicPercent: input.basicPercent,
      hraPercentOfBasic: input.hraPercentOfBasic,
      telephoneAllowance,
      employerContribution,
    });
    const { codeWages } = computeCodeWagesSec288(
      split.basic,
      0,
      0,
      Math.max(0, split.specialAllowance),
      split.hra + split.telephoneAllowance,
    );
    const start = input.periodStart || "2026-11-01";
    const end = input.periodEnd || "2026-11-30";
    const days = Math.max(
      1,
      Math.round(
        (Date.parse(end) - Date.parse(start)) / 86_400_000,
      ) + 1,
    );
    const pf = calculatePf(codeWages, start, end, days);
    // 12% employer to PF a/c (EPS+EPF) — same as Excel MIN(3000, …) at ₹25k ceiling.
    const next = pf.erEps + pf.erEpf;
    if (next === employerContribution) break;
    employerContribution = next;
  }
  return employerContribution;
}

/** Excel O–AD sample month (does not post payroll) — statutory PF/ESI aligned. */
export function computePayablePreview(split: CtcSplit, statutory: StatutoryInput): PayablePreview {
  const o = statutory.totalDays || 30;
  const q = Math.max(0, statutory.payableDays);
  const factor = o > 0 ? q / o : 0;
  const payableBasic = rupee(split.basic * factor);
  const payableHra = rupee(split.hra * factor);
  const payableTelephone = rupee(split.telephoneAllowance * factor);
  // T = K × Q/O (corrected — do not subtract unprorated M from prorated N)
  const payableSpecial = rupee(Math.max(0, split.specialAllowance) * factor);
  const advance = rupee(statutory.advanceArrear);
  const gross = rupee(payableBasic + payableHra + payableSpecial + payableTelephone + advance);

  const { codeWages } = computeCodeWagesSec288(
    split.basic,
    0,
    0,
    Math.max(0, split.specialAllowance),
    split.hra + split.telephoneAllowance,
  );
  // Sample month dates — ceiling follows end date (post 17-Sep-2026 = 25k).
  const start = "2026-11-01";
  const end = "2026-11-30";
  const pfCalc = calculatePf(codeWages, start, end, q > 0 ? q : o);
  const earnedCode = o > 0 ? (codeWages * q) / o : codeWages;
  const esiCalc = calculateEsi(codeWages, earnedCode, q > 0 ? q : o);

  // Manual EDLI override still supported for legacy templates; else use statutory.
  const edliManual = rupee(statutory.edliAdminAmount);
  const edli =
    edliManual > 0 ? edliManual : pfCalc.erEdli + pfCalc.erAdmin;
  const pf = pfCalc.eePf;
  const esi = esiCalc.eeEsi;
  const employerEsi = esiCalc.erEsi;
  // CTC / Excel employer column = 12% (EPS+EPF). EDLI+Admin shown separately on slip.
  const employerPf = pfCalc.erEps + pfCalc.erEpf;

  // Excel AE = N×12; AH = ROUNDUP(AG/12) (or remaining tax ÷ remaining months when provided)
  const annualSalary = rupee(split.ctc * 12);
  const tdsYear = tdsForTheYear(annualSalary);
  const tdsMonth = tdsForTheMonth(annualSalary, {
    alreadyDeducted: statutory.tdsAlreadyDeducted,
    remainingMonths: statutory.remainingMonths ?? 12,
  });
  const totalDed = rupee(pf + esi + tdsMonth);
  const net = rupee(gross - totalDed);
  const employerCost = rupee(employerPf + employerEsi);
  return {
    payableBasic,
    payableHra,
    payableSpecial,
    payableTelephone,
    gross,
    codeWages: rupee(codeWages),
    pfWage: rupee(payableBasic + payableSpecial),
    pfWageUsed: rupee(pfCalc.pfWageUsed),
    pf,
    employerPf,
    employerEps: pfCalc.erEps,
    employerEpf: pfCalc.erEpf,
    employerEdli: pfCalc.erEdli,
    employerAdmin: pfCalc.erAdmin,
    edli,
    esi,
    employerEsi,
    tdsYear,
    tdsMonth,
    totalDed,
    net,
    annualSalary,
    employerCost,
  };
}

/** Zero payroll-run fields that are not part of the CTC template. */
export function blankRunComponents() {
  return {
    medicalAllowance: 0,
    travelAllowance: 0,
    foodAllowance: 0,
    internetAllowance: 0,
    bonus: 0,
    incentives: 0,
    overtime: 0,
    arrears: 0,
    reimbursement: 0,
    otherEarnings: 0,
    esi: 0,
    professionalTax: 0,
    tds: 0,
    loanRecovery: 0,
    advanceRecovery: 0,
    insurance: 0,
    otherDeductions: 0,
  };
}

export function amountsFromSplit(split: CtcSplit) {
  const { codeWages } = computeCodeWagesSec288(
    split.basic,
    0,
    0,
    Math.max(0, split.specialAllowance),
    split.hra + split.telephoneAllowance,
  );
  const pfCalc = calculatePf(codeWages, "2026-11-01", "2026-11-30", 30);
  const employeePf = pfCalc.eePf;
  return {
    grossCtc: split.monthlyCtc,
    telephoneAllowance: split.telephoneAllowance,
    employerContribution: split.employerContribution,
    ctcAmount: split.ctc,
    basic: split.basic,
    hra: split.hra,
    specialAllowance: Math.max(0, split.specialAllowance),
    /** Employee PF — never the employer contribution. */
    pf: employeePf,
    ...blankRunComponents(),
  };
}

/** Annual offer CTC → monthly Excel 60/50 split (same as Assign Salary). */
export function computeSplitFromAnnualCtc(
  annualCtc: number,
  employerContribution: number = EXCEL_DEFAULTS.employerContribution,
): CtcSplit {
  const monthly = rupee(Math.max(0, Number(annualCtc) || 0) / 12);
  return computeCtcSplit({
    grossCtc: monthly,
    basicPercent: EXCEL_DEFAULTS.basicPercent,
    hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
    telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
    employerContribution,
  });
}

export type SalaryBreakdownLine = { label: string; amount: number; hint?: string };

/** Rows for negotiation UI + offer letter PDF. */
export function salaryBreakdownLines(split: CtcSplit): SalaryBreakdownLine[] {
  return [
    { label: "Monthly CTC", amount: split.monthlyCtc, hint: "Annual ÷ 12" },
    { label: "Basic", amount: split.basic, hint: "60% of monthly CTC" },
    { label: "HRA", amount: split.hra, hint: "50% of Basic" },
    { label: "Special allowance", amount: Math.max(0, split.specialAllowance), hint: "Residual" },
    {
      label: "Employer contribution",
      amount: split.employerContribution,
      hint: "PF / statutory (employer)",
    },
    { label: "Employee gross", amount: split.employeeGross, hint: "Excludes employer" },
    { label: "Structure CTC", amount: split.ctc, hint: "Gross + employer" },
  ];
}

/** Plain-text block appended to offer letter body (legacy). Prefer compensation sheet. */
export function formatSalaryBreakdownText(annualCtc: number): string {
  return formatCompensationSheetText(annualCtc);
}

/** Marker inserted via offer-template merge field — replaced by drawn table in PDF. */
export const COMPENSATION_SHEET_TOKEN = "[Compensation Sheet]";

export type CompensationSheetRowKind =
  | "section"
  | "line"
  | "subtotal"
  | "total";

export type CompensationSheetRow = {
  kind: CompensationSheetRowKind;
  label: string;
  monthly?: number;
  yearly?: number;
};

export type CompensationSheet = {
  title: string;
  annualCtc: number;
  split: CtcSplit;
  employeePf: number;
  employerPf: number;
  fixedMonthly: number;
  statutoryMonthly: number;
  totalMonthly: number;
  rows: CompensationSheetRow[];
};

/**
 * Compensation Sheet matching offer annexure layout:
 * Fixed (Basic / HRA / Special) → Statutory (EE PF / ER PF) → Total (I − II).
 */
export function buildCompensationSheet(
  annualCtc: number,
  candidateName?: string,
): CompensationSheet | null {
  const annual = rupee(Math.max(0, Number(annualCtc) || 0));
  if (!(annual > 0)) return null;
  const split = computeSplitFromAnnualCtc(annual);
  if (!split.valid) return null;

  const basic = split.basic;
  const hra = split.hra;
  const special = Math.max(0, split.specialAllowance);
  const telephone = Math.max(0, split.telephoneAllowance);
  const fixedMonthly = rupee(basic + hra + special + telephone);
  const amounts = amountsFromSplit(split);
  const employeePf = amounts.pf;
  const employerPf = rupee(split.employerContribution);
  const statutoryMonthly = rupee(employeePf + employerPf);
  /** Same as sample annexure: Fixed − Statutory. */
  const totalMonthly = rupee(fixedMonthly - statutoryMonthly);

  const name = String(candidateName || "").trim();
  const title = name
    ? `Compensation Sheet for ${name}`
    : "Compensation Sheet";

  const rows: CompensationSheetRow[] = [
    { kind: "section", label: "Total Fixed Component" },
    { kind: "line", label: "a) Basic Salary", monthly: basic, yearly: basic * 12 },
    {
      kind: "line",
      label: "b) House Rent Allowance",
      monthly: hra,
      yearly: hra * 12,
    },
    {
      kind: "line",
      label: "c) Special Allowance",
      monthly: special,
      yearly: special * 12,
    },
  ];
  if (telephone > 0) {
    rows.push({
      kind: "line",
      label: "d) Telephone Allowance",
      monthly: telephone,
      yearly: telephone * 12,
    });
  }
  rows.push(
    {
      kind: "subtotal",
      label: `Sub Total (I) = (${telephone > 0 ? "a + b + c + d" : "a + b + c"})`,
      monthly: fixedMonthly,
      yearly: fixedMonthly * 12,
    },
    { kind: "section", label: "Statutory" },
    {
      kind: "line",
      label: "e) Employee Contribution to Provident Fund",
      monthly: employeePf,
      yearly: employeePf * 12,
    },
    {
      kind: "line",
      label: "f) Employer's Contribution to Provident Fund",
      monthly: employerPf,
      yearly: employerPf * 12,
    },
    {
      kind: "subtotal",
      label: "Sub Total (II)",
      monthly: statutoryMonthly,
      yearly: statutoryMonthly * 12,
    },
    {
      kind: "total",
      label: "TOTAL COMPENSATION (I − II)",
      monthly: totalMonthly,
      yearly: totalMonthly * 12,
    },
  );

  return {
    title,
    annualCtc: annual,
    split,
    employeePf,
    employerPf,
    fixedMonthly,
    statutoryMonthly,
    totalMonthly,
    rows,
  };
}

/** Plain-text Compensation Sheet (fallback / merge preview). */
export function formatCompensationSheetText(
  annualCtc: number,
  candidateName?: string,
): string {
  const sheet = buildCompensationSheet(annualCtc, candidateName);
  if (!sheet) return "";
  const fmt = (n: number) =>
    n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  const lines = ["", sheet.title, "Component\tMonthly\tYearly"];
  for (const row of sheet.rows) {
    if (row.kind === "section") {
      lines.push(row.label);
      continue;
    }
    lines.push(
      `${row.label}\t${fmt(row.monthly ?? 0)}\t${fmt(row.yearly ?? 0)}`,
    );
  }
  return lines.join("\n");
}

/** Strip prior salary / compensation appendix so PDF can re-draw the table. */
export function stripCompensationAppendix(body: string): string {
  return (body || "")
    .replace(/\n*Salary structure \(monthly[\s\S]*$/i, "")
    .replace(/\n*Compensation Sheet[^\n]*[\s\S]*$/i, "")
    .replace(new RegExp(COMPENSATION_SHEET_TOKEN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "")
    .trimEnd();
}
