/**
 * Ensure payslip / run-line money matches payable days when LOP reduced pay days
 * but earnings were left at full-month structure amounts.
 */

import { money2 } from "@/lib/salary-structure-excel";
import type { PayslipRecord } from "@/types/payroll-management";

export type StructureWageParts = {
  basic?: number;
  hra?: number;
  specialAllowance?: number;
  telephoneAllowance?: number;
};

export type ProrationParts = {
  periodDays: number;
  payableDays: number;
  lopDays: number;
  factor: number;
};

const ONE_TIME = /overtime|bonus|arrear|incentive|reimbursement|performance/i;

export function payslipProrationParts(
  slip: Pick<PayslipRecord, "periodDays" | "payableDays" | "lopDays">,
): ProrationParts {
  const periodDays = slip.periodDays && slip.periodDays > 0 ? Number(slip.periodDays) : 30;
  const lopDays = Math.max(0, Number(slip.lopDays ?? 0));
  const payableDays =
    slip.payableDays != null && Number.isFinite(slip.payableDays)
      ? Math.max(0, Number(slip.payableDays))
      : Math.max(0, Math.round((periodDays - lopDays) * 10) / 10);
  const factor =
    periodDays > 0 ? Math.min(1, Math.max(0, payableDays / periodDays)) : 1;
  return { periodDays, payableDays, lopDays, factor };
}

function near(a: number, b: number, tol = 1.5): boolean {
  return Math.abs(a - b) <= tol;
}

function amountForLabel(
  rows: { label: string; amount: number }[],
  match: (label: string) => boolean,
): number {
  return rows.find((row) => match(row.label.toLowerCase()))?.amount ?? 0;
}

function looksAlreadyProrated(
  earnings: { label: string; amount: number }[],
  structure: StructureWageParts | null | undefined,
  factor: number,
): boolean {
  if (factor >= 0.999) return true;
  if (!structure) return false;
  const basic = amountForLabel(earnings, (l) => l === "basic");
  const hra = amountForLabel(earnings, (l) => l.includes("hra"));
  const special = amountForLabel(earnings, (l) => l.includes("special"));
  const fullBasic = Number(structure.basic ?? 0);
  const fullHra = Number(structure.hra ?? 0);
  const fullSpecial = Number(structure.specialAllowance ?? 0);
  if (fullBasic > 0 && near(basic, Math.round(money2(fullBasic * factor)))) return true;
  if (fullHra > 0 && near(hra, Math.round(money2(fullHra * factor)))) return true;
  if (fullSpecial > 0 && near(special, Math.round(money2(fullSpecial * factor)))) return true;
  return false;
}

function looksFullMonthStructure(
  earnings: { label: string; amount: number }[],
  gross: number,
  structure: StructureWageParts | null | undefined,
  factor: number,
): boolean {
  if (factor >= 0.999) return false;
  if (structure) {
    const basic = amountForLabel(earnings, (l) => l === "basic");
    const hra = amountForLabel(earnings, (l) => l.includes("hra"));
    const special = amountForLabel(earnings, (l) => l.includes("special"));
    const fullBasic = Number(structure.basic ?? 0);
    const fullHra = Number(structure.hra ?? 0);
    const fullSpecial = Number(structure.specialAllowance ?? 0);
    const fullTel = Number(structure.telephoneAllowance ?? 0);
    const fullGross = fullBasic + fullHra + fullSpecial + fullTel;
    if (fullBasic > 0 && near(basic, fullBasic)) return true;
    if (fullGross > 0 && near(gross, fullGross)) return true;
    if (fullHra > 0 && near(hra, fullHra) && fullSpecial > 0 && near(special, fullSpecial)) {
      return true;
    }
  }
  // Without structure: full-month lines are usually round thousands; LOP-scaled are not.
  const basic = amountForLabel(earnings, (l) => l === "basic");
  if (basic >= 1000 && basic % 1000 === 0) return true;
  if (gross >= 1000 && gross % 1000 === 0) return true;
  return false;
}

function scaleRow(
  row: { label: string; amount: number },
  factor: number,
  structure: StructureWageParts | null | undefined,
): { label: string; amount: number } {
  if (ONE_TIME.test(row.label) || row.amount <= 0) return row;
  const lower = row.label.toLowerCase();
  let full = row.amount;
  if (structure) {
    if (lower === "basic" && Number(structure.basic ?? 0) > 0) full = Number(structure.basic);
    else if (lower.includes("hra") && Number(structure.hra ?? 0) > 0) full = Number(structure.hra);
    else if (lower.includes("special") && Number(structure.specialAllowance ?? 0) > 0) {
      full = Number(structure.specialAllowance);
    } else if (
      (lower.includes("telephone") || lower.includes("mobile")) &&
      Number(structure.telephoneAllowance ?? 0) > 0
    ) {
      full = Number(structure.telephoneAllowance);
    }
  }
  return { ...row, amount: Math.round(money2(full * factor)) };
}

function isEmployeePfLabel(label: string): boolean {
  const lower = label.toLowerCase();
  return /provident|\bpf\b/.test(lower) && !/employer|edli|admin/.test(lower);
}

function isEmployerish(label: string): boolean {
  const lower = label.toLowerCase();
  return lower.includes("employer") || /\bedli\b/.test(lower) || /pf admin|admin charges/.test(lower);
}

/**
 * When LOP reduced payable days but earnings still equal full-month structure,
 * scale earnings and rebuild gross/net. Statutory PF amounts are kept (ceiling-based).
 */
export function reconcilePayslipProration(
  slip: PayslipRecord,
  structure?: StructureWageParts | null,
): PayslipRecord {
  const { periodDays, payableDays, lopDays, factor } = payslipProrationParts(slip);
  if (factor >= 0.999 || (lopDays <= 0 && payableDays >= periodDays - 0.01)) {
    return {
      ...slip,
      periodDays,
      payableDays,
      lopDays,
    };
  }

  const earnings = slip.earnings ?? [];
  const gross = Math.round(Number(slip.gross ?? 0));
  // Structure match is required to decide full-month vs already-prorated.
  // Round-number heuristics are ambiguous (e.g. 94,000 could be full or 1,20,000 × 23.5/30).
  if (!structure) {
    return { ...slip, periodDays, payableDays, lopDays };
  }
  if (looksAlreadyProrated(earnings, structure, factor)) {
    return { ...slip, periodDays, payableDays, lopDays };
  }
  if (!looksFullMonthStructure(earnings, gross, structure, factor)) {
    return { ...slip, periodDays, payableDays, lopDays };
  }

  const scaledEarnings = earnings.map((row) => scaleRow(row, factor, structure));
  const nextGross = scaledEarnings.reduce((sum, row) => sum + row.amount, 0);

  // Keep EE PF / statutory as posted (already ceiling-aware). Scale only variable non-PF rows.
  const scaledDeductions = (slip.deductions ?? []).map((row) => {
    if (row.amount <= 0) return row;
    if (isEmployeePfLabel(row.label) || isEmployerish(row.label)) return row;
    if (/tds|income tax|professional tax/i.test(row.label)) return row;
    if (/leave without pay|\blop\b/i.test(row.label)) return row;
    return { ...row, amount: Math.round(money2(row.amount * factor)) };
  });
  const employeeDeductionTotal = scaledDeductions
    .filter((row) => !isEmployerish(row.label))
    .reduce((sum, row) => sum + row.amount, 0);
  const nextNet = Math.max(0, nextGross - employeeDeductionTotal);

  return {
    ...slip,
    periodDays,
    payableDays,
    lopDays,
    earnings: scaledEarnings,
    deductions: scaledDeductions,
    gross: nextGross,
    totalDeductions: employeeDeductionTotal,
    net: nextNet,
  };
}

export function reconcileRunLineProration<
  T extends {
    periodDays?: number;
    payableDays?: number;
    lopDays?: number;
    earnings: { label: string; amount: number }[];
    deductionItems: { label: string; amount: number }[];
    gross: number;
    deductionTotal: number;
    net: number;
    attendanceFactor?: number;
  },
>(line: T, structure?: StructureWageParts | null): T {
  const asSlip: PayslipRecord = {
    id: "tmp",
    payslipCode: "",
    runId: "",
    employeeId: "",
    employeeName: "",
    month: "",
    monthLabel: "",
    department: "",
    bankAccount: "",
    presentDays: 0,
    leaveDays: 0,
    periodDays: line.periodDays,
    payableDays: line.payableDays,
    lopDays: line.lopDays,
    earnings: line.earnings,
    deductions: line.deductionItems,
    gross: line.gross,
    totalDeductions: line.deductionTotal,
    net: line.net,
    taxRegime: "new",
    generatedAt: "",
  };
  const fixed = reconcilePayslipProration(asSlip, structure);
  const { factor } = payslipProrationParts(fixed);
  return {
    ...line,
    periodDays: fixed.periodDays,
    payableDays: fixed.payableDays,
    lopDays: fixed.lopDays,
    attendanceFactor: factor,
    earnings: fixed.earnings,
    deductionItems: fixed.deductions,
    gross: fixed.gross,
    deductionTotal: fixed.totalDeductions,
    net: fixed.net,
  };
}

/** Full-month recurring rate from a (possibly LOP-scaled) slip. */
export function fullMonthRecurringEarnings(
  earnings: { label: string; amount: number; recurring?: boolean }[],
  factor: number,
): number {
  const safeFactor = factor > 0 && factor < 0.999 ? factor : 1;
  return earnings
    .filter((row) => row.recurring !== false && !ONE_TIME.test(row.label))
    .reduce((sum, row) => sum + (safeFactor < 1 ? row.amount / safeFactor : row.amount), 0);
}
