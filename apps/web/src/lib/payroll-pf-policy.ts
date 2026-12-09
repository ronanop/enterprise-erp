import { payrollTargetCompanyIds } from "@/lib/payroll-company";
import { resourceService } from "@/services/api-client";
import { isPfDeductionLabel } from "@/lib/payroll-cycle";
import {
  DEFAULT_SANDWICH_POLICY,
  type SandwichOffBecomes,
  type SandwichPolicy,
  type SandwichTrigger,
} from "@/lib/hr/sandwich-rules";

export type PayrollPfPolicy = {
  pf_mode: string;
  pf_employee_amount: number;
  pf_employer_amount: number;
  pf_employee_percent: number;
  pf_employer_percent: number;
  pf_wage_ceiling: number;
  pf_on_lop: string;
  net_pay_formula: string;
  sandwich_enabled: boolean;
  sandwich_triggers: SandwichTrigger;
  sandwich_off_becomes: SandwichOffBecomes;
};

export const DEFAULT_PAYROLL_PF_POLICY: PayrollPfPolicy = {
  pf_mode: "statutory_percent",
  pf_employee_amount: 1800,
  pf_employer_amount: 1900,
  pf_employee_percent: 0.12,
  pf_employer_percent: 0.13,
  pf_wage_ceiling: 25000,
  pf_on_lop: "percentage_of_pf_wage",
  net_pay_formula: "gross_minus_employee_pf_only",
  sandwich_enabled: DEFAULT_SANDWICH_POLICY.enabled,
  sandwich_triggers: DEFAULT_SANDWICH_POLICY.triggers,
  sandwich_off_becomes: DEFAULT_SANDWICH_POLICY.offBecomes,
};

const STORAGE_KEY = "erp.payroll.resolvedPolicy";

let memory: PayrollPfPolicy | null = null;

function asNum(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asRate(value: unknown, fallback: number): number {
  const n = asNum(value, fallback);
  return n > 1 ? n / 100 : n;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  return fallback;
}

function asSandwichTrigger(value: unknown): SandwichTrigger {
  const v = String(value ?? DEFAULT_SANDWICH_POLICY.triggers);
  if (v === "approved_leave" || v === "unauthorized_absence" || v === "both") return v;
  return DEFAULT_SANDWICH_POLICY.triggers;
}

function asSandwichOutcome(value: unknown): SandwichOffBecomes {
  const v = String(value ?? DEFAULT_SANDWICH_POLICY.offBecomes);
  return v === "leave" ? "leave" : "lop";
}

export function parsePayrollPfPolicy(row: Record<string, unknown> | null | undefined): PayrollPfPolicy {
  if (!row) return { ...DEFAULT_PAYROLL_PF_POLICY };
  const rawMode = String(row.pf_mode ?? DEFAULT_PAYROLL_PF_POLICY.pf_mode);
  const erAmt = asNum(row.pf_employer_amount, DEFAULT_PAYROLL_PF_POLICY.pf_employer_amount);
  // Heal stale fixed ₹1800/₹1900 packages to statutory percent.
  const staleFixed =
    (rawMode === "fixed_split" || rawMode === "fixed_total") &&
    (erAmt === 1800 || erAmt === 1900 || erAmt === 0);
  const base = {
    pf_mode: staleFixed ? "statutory_percent" : rawMode,
    pf_employee_amount: asNum(row.pf_employee_amount, DEFAULT_PAYROLL_PF_POLICY.pf_employee_amount),
    pf_employer_amount: erAmt,
    pf_employee_percent: asRate(row.pf_employee_percent, DEFAULT_PAYROLL_PF_POLICY.pf_employee_percent),
    pf_employer_percent: asRate(
      row.pf_employer_percent,
      staleFixed ? 0.13 : DEFAULT_PAYROLL_PF_POLICY.pf_employer_percent,
    ),
    pf_wage_ceiling: asNum(
      row.pf_wage_ceiling,
      staleFixed ? 25000 : DEFAULT_PAYROLL_PF_POLICY.pf_wage_ceiling,
    ),
    pf_on_lop: staleFixed
      ? "percentage_of_pf_wage"
      : String(row.pf_on_lop ?? DEFAULT_PAYROLL_PF_POLICY.pf_on_lop),
    net_pay_formula: String(row.net_pay_formula ?? DEFAULT_PAYROLL_PF_POLICY.net_pay_formula),
    sandwich_enabled: asBool(row.sandwich_enabled, DEFAULT_PAYROLL_PF_POLICY.sandwich_enabled),
    sandwich_triggers: asSandwichTrigger(row.sandwich_triggers),
    sandwich_off_becomes: asSandwichOutcome(row.sandwich_off_becomes),
  };
  if (staleFixed && base.net_pay_formula === "gross_minus_fixed_pf_total") {
    base.net_pay_formula = "gross_minus_employee_pf_only";
  }
  return base;
}

export function sandwichPolicyFromPayroll(policy: PayrollPfPolicy): SandwichPolicy {
  return {
    enabled: policy.sandwich_enabled,
    triggers: policy.sandwich_triggers,
    offBecomes: policy.sandwich_off_becomes,
  };
}

function readStored(): PayrollPfPolicy {
  if (typeof window === "undefined") return { ...DEFAULT_PAYROLL_PF_POLICY };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PAYROLL_PF_POLICY };
    return parsePayrollPfPolicy(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return { ...DEFAULT_PAYROLL_PF_POLICY };
  }
}

export function getCachedPayrollPfPolicy(): PayrollPfPolicy {
  if (memory) return memory;
  memory = readStored();
  return memory;
}

export async function loadResolvedPayrollPfPolicy(): Promise<PayrollPfPolicy> {
  try {
    const companyId = (await payrollTargetCompanyIds())[0];
    if (companyId) {
      await resourceService
        .create("/payroll/policies/ensure-default", { company_id: companyId })
        .catch(() => null);
    }
    const res = await resourceService.list<Record<string, unknown>>(
      "/payroll/policies/resolved",
      companyId ? { company_id: companyId } : undefined,
    );
    const row = (res.data ?? {}) as Record<string, unknown>;
    memory = parsePayrollPfPolicy(row);
  } catch {
    memory = getCachedPayrollPfPolicy();
  }
  if (typeof window !== "undefined") {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
  }
  return memory;
}

function percentPf(rate: number, monthlyBasic: number, cycleBasic: number, policy: PayrollPfPolicy): number {
  const base = policy.pf_on_lop === "fixed" ? monthlyBasic : cycleBasic;
  const ceiling = policy.pf_wage_ceiling > 0 ? policy.pf_wage_ceiling : base;
  const wage = Math.min(Math.max(0, base), ceiling);
  return Math.round(wage * rate);
}

function fixedPf(amount: number, factor: number, policy: PayrollPfPolicy): number {
  const n = Math.max(0, amount);
  if (policy.pf_on_lop === "prorated" || policy.pf_on_lop === "percentage_of_pf_wage") {
    return Math.round(n * Math.min(1, Math.max(0, factor)));
  }
  return Math.round(n);
}

export function employeePfAmount(
  policy: PayrollPfPolicy,
  ctx: { monthlyBasic: number; cycleBasic: number; factor: number },
): number {
  const mode = policy.pf_mode;
  if (mode === "percentage" || mode === "statutory_percent") {
    return percentPf(policy.pf_employee_percent, ctx.monthlyBasic, ctx.cycleBasic, policy);
  }
  return fixedPf(policy.pf_employee_amount, ctx.factor, policy);
}

export function employerPfAmount(
  policy: PayrollPfPolicy,
  ctx: { monthlyBasic: number; cycleBasic: number; factor: number },
): number {
  const mode = policy.pf_mode;
  if (mode === "percentage" || mode === "statutory_percent") {
    return percentPf(policy.pf_employer_percent, ctx.monthlyBasic, ctx.cycleBasic, policy);
  }
  return fixedPf(policy.pf_employer_amount, ctx.factor, policy);
}

export function pfDeductionRows(
  policy: PayrollPfPolicy,
  ctx: { monthlyBasic: number; cycleBasic: number; factor: number },
): { label: string; amount: number }[] {
  const rows: { label: string; amount: number }[] = [];
  const ee = employeePfAmount(policy, ctx);
  if (ee > 0) rows.push({ label: "Employee PF", amount: ee });
  if (policy.net_pay_formula === "gross_minus_fixed_pf_total") {
    const er = employerPfAmount(policy, ctx);
    if (er > 0) rows.push({ label: "Employer PF", amount: er });
  }
  return rows;
}

/**
 * Prefer salary-structure employee PF (`structure.pf`). Fall back to company
 * payroll policy only when the structure has no employee PF amount.
 * `pf_on_lop` from policy still controls whether that amount is prorated.
 */
export function structureOrPolicyPfRows(
  structureEmployeePf: number | null | undefined,
  policy: PayrollPfPolicy,
  ctx: { monthlyBasic: number; cycleBasic: number; factor: number },
): { label: string; amount: number }[] {
  const structurePf = Math.max(0, Math.round(Number(structureEmployeePf) || 0));
  if (structurePf <= 0) {
    return pfDeductionRows(policy, ctx);
  }
  const ee = fixedPf(structurePf, ctx.factor, policy);
  const rows: { label: string; amount: number }[] = [];
  if (ee > 0) rows.push({ label: "Employee PF", amount: ee });
  if (policy.net_pay_formula === "gross_minus_fixed_pf_total") {
    const er = employerPfAmount(policy, ctx);
    if (er > 0) rows.push({ label: "Employer PF", amount: er });
  }
  return rows;
}

export function replacePfDeductions(
  items: { label: string; amount: number }[],
  policy: PayrollPfPolicy,
  ctx: { monthlyBasic: number; cycleBasic: number; factor: number },
  structureEmployeePf?: number | null,
): { label: string; amount: number }[] {
  const rest = items.filter((d) => !isPfDeductionLabel(d.label));
  return [...structureOrPolicyPfRows(structureEmployeePf, policy, ctx), ...rest].filter(
    (d) => d.amount > 0,
  );
}
