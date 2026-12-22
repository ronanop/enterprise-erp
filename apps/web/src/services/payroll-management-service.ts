/**
 * Enterprise Payroll Management service - local rich store + payroll API merge.
 */

import { newUuid } from "@/lib/uuid";
import { devWarn } from "@/lib/dev-log";
import { getStoredOrgContext } from "@/lib/org-context-storage";
import { payrollTargetCompanyIds } from "@/lib/payroll-company";
import { formatInr, listAllPayrollRows, loadPayrollOverview } from "@/services/payroll-service";
import { apiClient, resourceService } from "@/services/api-client";
import type {
  BonusRecord,
  EmployeeSalary,
  LoanRecord,
  MonthLock,
  PayrollAdjustmentRecord,
  PayrollAttendanceOverride,
  PayrollAudit,
  PayrollFilters,
  PayrollRun,
  PayrollRunEmployeeLine,
  PayrollRunStatus,
  PayrollWorkforceCategory,
  PayslipRecord,
  ReimbursementRecord,
  SalaryRevision,
  SalaryStructure,
} from "@/types/payroll-management";
import {
  monthLabel,
  structureDeductions,
  structureGross,
  type PayrollEmployeeAttendance,
} from "@/types/payroll-management";
import {
  EXCEL_DEFAULTS,
  amountsFromSplit,
  computeCtcSplit,
  employeePfFromWage,
  money2,
  suggestEmployerContributionFromCtc,
} from "@/lib/salary-structure-excel";
import {
  calculateEsi,
  calculatePf,
  computeCodeWagesSec288,
  computeCtcSplit as computeStatutoryCtcSplit,
} from "@/lib/payroll-statutory";
import type { NormalizedSalaryAssignRow } from "@/lib/salary-assign-import";
import {
  reconcilePayslipProration,
  repairPayslipNet,
  payslipDisplayNet,
  reconcileRunLineProration,
  type StructureWageParts,
} from "@/utils/payslip-proration";
import {
  buildPayrollCycle,
  isPfDeductionLabel,
  isStatutoryEmployeeDeductionLabel,
  readPayrollCutoverDay,
  resolvePayrollCutoverForWorkforce,
  SALARY_DAY_BASIS,
  type PayrollCycle,
} from "@/lib/payroll-cycle";
import {
  splitPresentAndHalf,
  summarizePayrollAttendance,
  type PayrollAttendanceCalendar,
} from "@/lib/payroll-attendance-cycle";
import {
  getCachedPayrollPfPolicy,
  loadResolvedPayrollPfPolicy,
  sandwichPolicyFromPayroll,
  type PayrollPfPolicy,
} from "@/lib/payroll-pf-policy";
import { loadHrMasterDirectory, type HrMasterOption } from "@/services/hr-master-connector";
import { type WeeklyOffRuleCode } from "@/lib/hr/weekly-off-rules";

const PAY_CTX_KEY = "erp_pay_api_context_v1";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLACEHOLDER_NAME_RE = /^employee\s*\d+$/i;
const PLACEHOLDER_ID_RE = /^(emp-\d+|demo|emp-000001)$/i;

function asNum(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function resolveEmployerContribution(
  input: Pick<SalaryStructure, "employerContribution"> & { pf?: number },
  fallback = EXCEL_DEFAULTS.employerContribution,
): number {
  // Never treat `pf` as employer contribution — after amountsFromSplit, `pf` is employee PF.
  if (input.employerContribution != null && Number.isFinite(Number(input.employerContribution))) {
    return Math.round(Number(input.employerContribution));
  }
  return fallback;
}

/** Employee PF from structure wage (basic + special), never employer contribution. */
function employeePfFromStructure(st: SalaryStructure | undefined | null): number | undefined {
  if (!st) return undefined;
  return employeePfFromWage(
    (st.basic ?? 0) + (st.specialAllowance ?? 0),
    st.pfPercent ?? EXCEL_DEFAULTS.pfPercent,
    st.pfWageCeiling ?? EXCEL_DEFAULTS.pfWageCeiling,
  );
}

function excelSplitFromInput(input: Omit<SalaryStructure, "id" | "createdAt">) {
  return computeCtcSplit({
    grossCtc: asNum(
      input.grossCtc ??
        input.ctcAmount ??
        input.basic + input.hra + input.specialAllowance + resolveEmployerContribution(input, 0),
    ),
    basicPercent: asNum(input.basicPercent, EXCEL_DEFAULTS.basicPercent),
    hraPercentOfBasic: asNum(input.hraPercentOfBasic, EXCEL_DEFAULTS.hraPercentOfBasic),
    telephoneAllowance: asNum(input.telephoneAllowance, 0),
    employerContribution: resolveEmployerContribution(input),
  });
}

function withExcelAmounts(
  input: Omit<SalaryStructure, "id" | "createdAt">,
): Omit<SalaryStructure, "id" | "createdAt"> {
  const split = excelSplitFromInput(input);
  return {
    ...input,
    ...amountsFromSplit(split),
    basicPercent: asNum(input.basicPercent, EXCEL_DEFAULTS.basicPercent),
    hraPercentOfBasic: asNum(input.hraPercentOfBasic, EXCEL_DEFAULTS.hraPercentOfBasic),
    pfPercent: asNum(input.pfPercent, EXCEL_DEFAULTS.pfPercent),
    pfWageCeiling: asNum(input.pfWageCeiling, EXCEL_DEFAULTS.pfWageCeiling),
    pfFixedCeiling: asNum(input.pfFixedCeiling, EXCEL_DEFAULTS.pfFixedCeiling),
    edliAdminAmount: asNum(input.edliAdminAmount, EXCEL_DEFAULTS.edliAdminAmount),
    esiPercent: asNum(input.esiPercent, EXCEL_DEFAULTS.esiPercent),
    esiMonthlyCeiling: asNum(input.esiMonthlyCeiling, EXCEL_DEFAULTS.esiMonthlyCeiling),
    status: input.status ?? "draft",
  };
}

function structureApiPayload(
  input: Omit<SalaryStructure, "id" | "createdAt">,
  extras: { structureCode?: string; effectiveFrom?: string } = {},
) {
  const row = withExcelAmounts(input);
  const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
  const code = extras.structureCode || row.code?.trim();
  const branchId =
    ctx.branchId && UUID_RE.test(ctx.branchId) ? ctx.branchId : null;
  return {
    branch_id: branchId,
    structure_name: row.name,
    ...(code ? { structure_code: code } : {}),
    effective_from: extras.effectiveFrom || row.effectiveFrom || nowIso().slice(0, 10),
    currency_code: "INR",
    status: row.status || "draft",
    gross_ctc: row.grossCtc,
    basic_percent: row.basicPercent,
    hra_percent_of_basic: row.hraPercentOfBasic,
    telephone_allowance: row.telephoneAllowance,
    employer_contribution: row.employerContribution,
    pf_percent: row.pfPercent,
    pf_wage_ceiling: row.pfWageCeiling,
    pf_fixed_ceiling: row.pfFixedCeiling,
    edli_admin_amount: row.edliAdminAmount,
    esi_percent: row.esiPercent,
    esi_monthly_ceiling: row.esiMonthlyCeiling,
  };
}

function employeeSalaryKey(employeeId: string): string {
  return String(employeeId ?? "")
    .trim()
    .toLowerCase();
}

function isPlaceholderSalary(row: { employeeId?: string; employeeName?: string }): boolean {
  const name = String(row.employeeName ?? "").trim();
  const id = String(row.employeeId ?? "").trim();
  return PLACEHOLDER_NAME_RE.test(name) || PLACEHOLDER_ID_RE.test(id);
}

/** Drop placeholder / demo salary rows only (not real employees). */
export function purgeExcludedAssignSalaries(rows: EmployeeSalary[]): EmployeeSalary[] {
  return rows.filter((r) => !isPlaceholderSalary(r));
}

function findHrEmployee(
  employees: HrMasterOption[],
  employeeId: string,
  code?: string,
): HrMasterOption | undefined {
  const key = employeeSalaryKey(employeeId);
  const codeKey = employeeSalaryKey(code || "");
  if (!key && !codeKey) return undefined;
  return employees.find((e) => {
    const id = e.id.toLowerCase();
    const c = (e.code || "").toLowerCase();
    return (
      (key && (id === key || c === key)) ||
      (codeKey && (id === codeKey || c === codeKey))
    );
  });
}

/** Same person whether stored by Emp Code or HR UUID. */
function salaryRowMatchesEmployee(
  row: EmployeeSalary,
  employeeId: string,
  hrUuid?: string,
  code?: string,
): boolean {
  const rowKey = employeeSalaryKey(row.employeeId);
  const keys = [employeeId, hrUuid, code]
    .map((v) => employeeSalaryKey(v || ""))
    .filter(Boolean);
  return keys.some((k) => rowKey === k);
}

function hrDisplayName(emp: HrMasterOption): string {
  return emp.label.split(" · ")[0]?.trim() || emp.code || emp.id;
}

function mapApiEmployeeSalary(
  e: Record<string, unknown>,
  structures: SalaryStructure[],
): EmployeeSalary | null {
  const uuid = String(e.employee_id ?? "").trim();
  const code = String(e.employee_code ?? "").trim();
  const employeeId = UUID_RE.test(uuid) ? uuid : code;
  if (!employeeId) return null;
  const rawName = String(e.employee_name ?? e.full_name ?? "").trim();
  const employeeName = PLACEHOLDER_NAME_RE.test(rawName) ? "" : rawName;
  if (isPlaceholderSalary({ employeeId, employeeName: employeeName || "Employee 1" }) && !UUID_RE.test(employeeId)) {
    return null;
  }
  const monthly = Number(
    e.gross_amount ??
      e.monthly_ctc ??
      (e.ctc_amount != null ? Number(e.ctc_amount) / 12 : e.ctc) ??
      0,
  );
  const status = String(e.status ?? "active").toLowerCase();
  return {
    id: String(e.id ?? newUuid()),
    employeeId,
    employeeCode: code || undefined,
    employeeName: employeeName || code || employeeId,
    structureId: String(e.salary_structure_id ?? structures[0]?.id ?? ""),
    structureName: String(e.structure_name ?? structures[0]?.name ?? "Default"),
    effectiveDate: String(e.effective_from ?? e.effective_date ?? "").slice(0, 10),
    monthlyCtc: Number.isFinite(monthly) ? monthly : 0,
    annualCtc: Number(e.annual_ctc ?? e.ctc_amount ?? (Number.isFinite(monthly) ? monthly * 12 : 0)),
    payrollGroup: String(e.payroll_group ?? "General"),
    bankAccount: String(e.bank_account ?? ""),
    bankName: String(e.bank_name ?? ""),
    taxRegime: String(e.tax_regime ?? "new").includes("old") ? ("old" as const) : ("new" as const),
    salaryStatus: status === "ended" || status === "cancelled" || status === "inactive" ? "inactive" : "active",
    department: String(e.department_name ?? "—"),
  };
}

function enrichSalaryWithHr(row: EmployeeSalary, hr: HrMasterOption[]): EmployeeSalary | null {
  const emp = findHrEmployee(hr, row.employeeId);
  if (!emp) {
    if (isPlaceholderSalary(row) || PLACEHOLDER_NAME_RE.test(row.employeeName || "")) return null;
    return row;
  }
  return {
    ...row,
    employeeId: emp.id,
    employeeCode: emp.code || row.employeeCode,
    employeeName: hrDisplayName(emp) || row.employeeName,
    department: emp.department || row.department,
    bankAccount: emp.bankAccount || row.bankAccount,
    bankName: emp.bankName || row.bankName,
  };
}

function mergeSalaryLists(
  local: EmployeeSalary[],
  api: EmployeeSalary[],
  hr: HrMasterOption[],
): EmployeeSalary[] {
  const merged = new Map<string, EmployeeSalary>();
  const put = (row: EmployeeSalary) => {
    const enriched = enrichSalaryWithHr(row, hr);
    if (!enriched) return;
    const emp = findHrEmployee(hr, enriched.employeeId);
    const primary = (emp?.id || enriched.employeeId).toLowerCase();
    // Collapse Emp Code / UUID duplicates for the same person.
    if (emp?.id) merged.delete(emp.id.toLowerCase());
    if (emp?.code) merged.delete(emp.code.toLowerCase());
    merged.set(primary, {
      ...enriched,
      employeeId: emp?.id || enriched.employeeId,
    });
  };
  for (const row of local) put(row);
  for (const row of api) put(row);
  return [...merged.values()];
}

async function resolveEmployeeSalaries(hr?: HrMasterOption[]): Promise<EmployeeSalary[]> {
  const employees =
    hr ??
    (await loadHrMasterDirectory()
      .then((d) => d.employees ?? [])
      .catch(() => [] as HrMasterOption[]));
  const structures = load<SalaryStructure>(K.structures);
  let api: EmployeeSalary[] = [];
  try {
    // Session company scope can hide other entities' assignments. Fan out by allowed company.
    const companies = await payrollTargetCompanyIds().catch(() => [] as string[]);
    const rowSets =
      companies.length > 1
        ? await Promise.all(
            companies.map((companyId) =>
              listAllPayrollRows("/payroll/employee-salaries", { company_id: companyId }).catch(
                () => [] as Awaited<ReturnType<typeof listAllPayrollRows>>,
              ),
            ),
          )
        : [await listAllPayrollRows("/payroll/employee-salaries")];
    const seen = new Set<string>();
    const rows: Awaited<ReturnType<typeof listAllPayrollRows>> = [];
    for (const set of rowSets) {
      for (const row of set) {
        const id = String((row as Record<string, unknown>).id ?? "");
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        rows.push(row);
      }
    }
    api = rows
      .map((e) => mapApiEmployeeSalary(e, structures))
      .filter((row): row is EmployeeSalary => Boolean(row));
  } catch {
    api = [];
  }
  const merged = purgeExcludedAssignSalaries(
    mergeSalaryLists(load<EmployeeSalary>(K.salaries), api, employees),
  );
  save(K.salaries, merged);
  return merged;
}

/** Keep one salary row per employee (last occurrence wins). */
export function dedupeEmployeeSalaries(rows: EmployeeSalary[]): EmployeeSalary[] {
  const seen = new Map<string, EmployeeSalary>();
  for (const row of rows) {
    const key = employeeSalaryKey(row.employeeId);
    if (!key) continue;
    seen.set(key, row);
  }
  return [...seen.values()];
}

const K = {
  structures: "erp_pay_structures_v2",
  salaries: "erp_pay_salaries_v1",
  runs: "erp_pay_runs_v1",
  locks: "erp_pay_locks_v1",
  revisions: "erp_pay_revisions_v1",
  bonuses: "erp_pay_bonuses_v1",
  adjustments: "erp_pay_adjustments_v1",
  reimbursements: "erp_pay_reimb_v1",
  loans: "erp_pay_loans_v1",
  payslips: "erp_pay_payslips_v1",
  audit: "erp_pay_audit_v1",
  seq: "erp_pay_seq_v1",
  runAttendance: "erp_pay_run_attendance_v1",
  runLines: "erp_pay_run_lines_v1",
} as const;

type Seq = { run: number; slip: number };

function actor(): string {
  if (typeof window === "undefined") return "Payroll Executive";
  try {
    const raw = localStorage.getItem("erp_user_profile");
    if (raw) {
      const p = JSON.parse(raw) as { email?: string; full_name?: string };
      return p.full_name || p.email || "Payroll Executive";
    }
  } catch {
    /* ignore */
  }
  return "Payroll Executive";
}

function nowIso(): string {
  return new Date().toISOString();
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(key, JSON.stringify(value));
}

function nextCode(kind: keyof Seq, prefix: string): string {
  const seq = readJson<Seq>(K.seq, { run: 0, slip: 0 });
  // Continue past any existing codes (incl. voided/local) so regen does not reuse PSL-000001.
  if (kind === "slip") {
    const existing = load<PayslipRecord>(K.payslips)
      .map((p) => {
        const m = new RegExp(`^${prefix}-(\\d+)$`, "i").exec(String(p.payslipCode || ""));
        return m ? Number(m[1]) : 0;
      })
      .filter((n) => n > 0);
    if (existing.length) seq.slip = Math.max(seq.slip, ...existing);
  }
  seq[kind] += 1;
  writeJson(K.seq, seq);
  return `${prefix}-${String(seq[kind]).padStart(6, "0")}`;
}

export function appendPayrollAudit(entry: Omit<PayrollAudit, "id" | "at">): void {
  const all = readJson<PayrollAudit[]>(K.audit, []);
  all.unshift({ ...entry, id: newUuid(), at: nowIso() });
  writeJson(K.audit, all.slice(0, 5000));
}

export function listPayrollAudit(): PayrollAudit[] {
  return readJson<PayrollAudit[]>(K.audit, []);
}

function saveRunAttendance(runId: string, lines: PayrollEmployeeAttendance[]): void {
  const map = readJson<Record<string, PayrollEmployeeAttendance[]>>(K.runAttendance, {});
  map[runId] = lines;
  writeJson(K.runAttendance, map);
}

export function getPayrollRunAttendance(runId: string): PayrollEmployeeAttendance[] {
  const map = readJson<Record<string, PayrollEmployeeAttendance[]>>(K.runAttendance, {});
  return map[runId] ?? [];
}

function saveRunEmployeeLines(runId: string, lines: PayrollRunEmployeeLine[]): void {
  const map = readJson<Record<string, PayrollRunEmployeeLine[]>>(K.runLines, {});
  map[runId] = lines;
  writeJson(K.runLines, map);
}

export function structurePartsForEmployee(employeeId: string, employeeCode?: string): StructureWageParts | null {
  const salaries = activeSalaries();
  const structures = load<SalaryStructure>(K.structures);
  const sal =
    salaries.find((s) => s.employeeId.toLowerCase() === employeeId.toLowerCase()) ||
    salaries.find(
      (s) =>
        employeeCode &&
        (s.employeeCode || "").toLowerCase() === employeeCode.toLowerCase(),
    );
  if (!sal) return null;
  const st =
    structures.find((s) => s.id === sal.structureId) ||
    structures.find(
      (s) => sal.structureName && s.name.toLowerCase() === sal.structureName.toLowerCase(),
    );
  if (!st) return null;
  return {
    basic: st.basic,
    hra: st.hra,
    specialAllowance: st.specialAllowance,
    telephoneAllowance: st.telephoneAllowance,
  };
}

function getSavedRunEmployeeLines(
  runId: string,
  cycle?: { start?: string; end?: string } | null,
): PayrollRunEmployeeLine[] {
  const map = readJson<Record<string, PayrollRunEmployeeLine[]>>(K.runLines, {});
  return (map[runId] ?? []).map((line) => {
    const structure = structurePartsForEmployee(line.employeeId, line.employeeCode);
    return withPolicyPf(reconcileRunLineProration(line, structure), cycle);
  });
}

function scalePayAmount(label: string, amount: number, factor: number): number {
  if (isPfDeductionLabel(label)) return Math.round(amount);
  return Math.round(amount * factor);
}

type StatutoryLineInput = Pick<
  PayrollRunEmployeeLine,
  "periodDays" | "payableDays" | "attendanceFactor" | "earnings"
> &
  Partial<Pick<PayrollRunEmployeeLine, "monthlyCtc">>;

function excelPfOptsFromLine(
  st: SalaryStructure | undefined | null,
  line: StatutoryLineInput,
  cycle?: { start?: string; end?: string } | null,
) {
  const factor =
    Number.isFinite(line.attendanceFactor) && (line.attendanceFactor ?? 0) > 0
      ? Number(line.attendanceFactor)
      : 1;
  const rawPeriod = Number(line.periodDays);
  const periodDays =
    Number.isFinite(rawPeriod) && rawPeriod > 0 ? rawPeriod : SALARY_DAY_BASIS;
  const payableDays =
    line.payableDays != null && Number.isFinite(line.payableDays)
      ? Number(line.payableDays)
      : Math.round(periodDays * factor * 10) / 10;
  const cycleBasic =
    line.earnings.find((e) => e.label.toLowerCase() === "basic")?.amount ?? st?.basic ?? 0;
  const cycleSpecial =
    line.earnings.find((e) => e.label.toLowerCase().includes("special"))?.amount ??
    st?.specialAllowance ??
    0;
  const monthlyBasic = factor > 0 ? cycleBasic / factor : (st?.basic ?? cycleBasic);
  const monthlySpecial =
    factor > 0 ? cycleSpecial / factor : (st?.specialAllowance ?? cycleSpecial);
  return {
    basicPlusSpecial: (st?.basic ?? monthlyBasic) + (st?.specialAllowance ?? monthlySpecial),
    paidDays: payableDays,
    periodDays,
    periodStart: cycle?.start ?? null,
    periodEnd: cycle?.end ?? null,
  };
}

function resolveStructureWageParts(
  st: SalaryStructure | undefined | null,
  line: StatutoryLineInput,
): { basic: number; special: number; hra: number; tel: number; codeWages: number } {
  let basic = st?.basic ?? 0;
  let special = st?.specialAllowance ?? 0;
  let hra = st?.hra ?? 0;
  const tel = st?.telephoneAllowance ?? 0;
  if (basic <= 0 && special <= 0) {
    const factor =
      Number.isFinite(line.attendanceFactor) && (line.attendanceFactor ?? 0) > 0
        ? Number(line.attendanceFactor)
        : 1;
    const cycleBasic =
      line.earnings.find((e) => e.label.toLowerCase() === "basic")?.amount ?? 0;
    const cycleSpecial =
      line.earnings.find((e) => e.label.toLowerCase().includes("special"))?.amount ?? 0;
    const cycleHra =
      line.earnings.find((e) => e.label.toLowerCase() === "hra")?.amount ?? 0;
    basic = factor > 0 ? cycleBasic / factor : cycleBasic;
    special = factor > 0 ? cycleSpecial / factor : cycleSpecial;
    hra = factor > 0 ? cycleHra / factor : cycleHra;
  }
  const monthlyCtc = Number(line.monthlyCtc ?? 0);
  if (basic <= 0 && special <= 0 && monthlyCtc > 0) {
    const split = computeStatutoryCtcSplit(
      monthlyCtc,
      st?.basicPercent ?? 0.6,
      st?.hraPercentOfBasic ?? 0.5,
      tel,
      0,
    );
    basic = split.basic;
    special = split.special;
    hra = split.hra;
  }
  const { codeWages } = computeCodeWagesSec288(basic, 0, 0, special, hra + tel);
  return { basic, special, hra, tel, codeWages };
}

function statutoryDeductionRows(
  st: SalaryStructure | undefined | null,
  line: StatutoryLineInput,
  cycle?: { start?: string; end?: string } | null,
): { label: string; amount: number }[] {
  const opts = excelPfOptsFromLine(st, line, cycle);
  const { codeWages } = resolveStructureWageParts(st, line);
  const wage = codeWages > 0 ? codeWages : opts.basicPlusSpecial;
  const start = opts.periodStart || cycle?.start || "2026-11-01";
  const end = opts.periodEnd || cycle?.end || "2026-11-30";
  const periodDays = opts.periodDays > 0 ? opts.periodDays : SALARY_DAY_BASIS;
  const pf = calculatePf(wage, String(start).slice(0, 10), String(end).slice(0, 10), opts.paidDays);
  const earnedCode = (wage * opts.paidDays) / periodDays;
  const esi = calculateEsi(wage, earnedCode, opts.paidDays);
  const rows: { label: string; amount: number }[] = [];
  if (pf.eePf > 0) rows.push({ label: "Employee PF", amount: pf.eePf });
  if (pf.vpf > 0) rows.push({ label: "Voluntary PF", amount: pf.vpf });
  if (esi.eeEsi > 0) rows.push({ label: "ESI", amount: esi.eeEsi });
  return rows;
}

function excelPfDeductionRows(
  st: SalaryStructure | undefined | null,
  line: StatutoryLineInput,
  cycle?: { start?: string; end?: string } | null,
): { label: string; amount: number }[] {
  return statutoryDeductionRows(st, line, cycle);
}

/** Re-apply Excel statutory employee PF/ESI on saved/API lines (drops stale fixed ₹1800). */
function withStructurePf(
  line: PayrollRunEmployeeLine,
  cycle?: { start?: string; end?: string } | null,
): PayrollRunEmployeeLine {
  const salaries = activeSalaries();
  const structures = load<SalaryStructure>(K.structures);
  const sal =
    salaries.find((s) => s.employeeId.toLowerCase() === line.employeeId.toLowerCase()) ||
    salaries.find(
      (s) =>
        line.employeeCode &&
        (s.employeeCode || "").toLowerCase() === line.employeeCode.toLowerCase(),
    );
  const st =
    (sal ? structures.find((s) => s.id === sal.structureId) : undefined) ??
    structures.find(
      (s) =>
        sal?.structureName &&
        s.name.toLowerCase() === sal.structureName.toLowerCase(),
    );
  const enriched: PayrollRunEmployeeLine = {
    ...line,
    monthlyCtc: line.monthlyCtc > 0 ? line.monthlyCtc : (sal?.monthlyCtc ?? 0),
  };
  const pfRows = excelPfDeductionRows(st, enriched, cycle);
  const rest = (enriched.deductionItems ?? []).filter(
    (d) => !isStatutoryEmployeeDeductionLabel(d.label),
  );
  const deductionItems = [...pfRows, ...rest].filter((d) => d.amount > 0);
  const deductionTotal = deductionItems.reduce((sum, d) => sum + d.amount, 0);
  return {
    ...enriched,
    deductionItems,
    deductionTotal,
    net: Math.max(0, Math.round(enriched.gross - deductionTotal)),
  };
}

function withPolicyPf(
  line: PayrollRunEmployeeLine,
  cycle?: { start?: string; end?: string } | null,
): PayrollRunEmployeeLine {
  return withStructurePf(line, cycle);
}

function findAttendanceLine(
  lines: PayrollEmployeeAttendance[],
  employeeId: string,
): PayrollEmployeeAttendance | undefined {
  const key = employeeId.toLowerCase();
  return lines.find(
    (l) => l.employeeId.toLowerCase() === key || l.employeeCode.toLowerCase() === key,
  );
}

function activeSalaries(): EmployeeSalary[] {
  return load<EmployeeSalary>(K.salaries).filter((s) => s.salaryStatus === "active");
}

function buildEmployeePayLine(
  sal: EmployeeSalary,
  att: PayrollEmployeeAttendance | undefined,
  structures: SalaryStructure[],
  policy: PayrollPfPolicy = getCachedPayrollPfPolicy(),
  cycle?: { start?: string; end?: string } | null,
): PayrollRunEmployeeLine {
  void policy;
  const lopDays = att?.lopDays ?? att?.absentDays ?? 0;
  // Prefer attendance calendar period (Excel N); fall back to fixed 30 only if missing.
  const periodDays =
    att?.periodDays && att.periodDays > 0 ? att.periodDays : SALARY_DAY_BASIS;
  const payableDays =
    att?.payableDays != null && Number.isFinite(att.payableDays)
      ? att.payableDays
      : Math.max(0, Math.round((periodDays - lopDays) * 10) / 10);
  const factor = periodDays > 0 ? Math.min(1, Math.max(0, payableDays / periodDays)) : 1;
  const st = structures.find((s) => s.id === sal.structureId) ?? structures[0];
  const earnings = st
    ? [
        { label: "Basic", amount: st.basic },
        { label: "HRA", amount: st.hra },
        { label: "Special Allowance", amount: st.specialAllowance },
        { label: "Medical", amount: st.medicalAllowance },
        { label: "Travel", amount: st.travelAllowance },
        { label: "Food", amount: st.foodAllowance },
        { label: "Internet", amount: st.internetAllowance },
        { label: "Telephone", amount: st.telephoneAllowance ?? 0 },
        { label: "Bonus", amount: st.bonus },
        { label: "Incentives", amount: st.incentives },
        { label: "Overtime", amount: st.overtime },
        { label: "Arrears", amount: st.arrears },
        { label: "Reimbursement", amount: st.reimbursement },
        { label: "Other Earnings", amount: st.otherEarnings },
      ].filter((e) => e.amount > 0)
    : [{ label: "CTC / Gross", amount: sal.monthlyCtc }];
  const deductionItems = st
    ? [
        { label: "ESI", amount: st.esi },
        { label: "Professional Tax", amount: st.professionalTax },
        { label: "TDS", amount: st.tds },
        { label: "Loan Recovery", amount: st.loanRecovery },
        { label: "Advance Recovery", amount: st.advanceRecovery },
        { label: "Insurance", amount: st.insurance },
        { label: "Other Deductions", amount: st.otherDeductions },
      ].filter((d) => d.amount > 0)
    : [];
  // Excel: ROUND(component × paid/period, 2) then display as rupee for UI totals.
  const scaledEarnings = earnings.map((e) => ({
    ...e,
    amount: Math.round(money2(e.amount * factor)),
  }));
  const scaledOther = deductionItems.map((d) => ({
    ...d,
    amount: scalePayAmount(d.label, d.amount, factor),
  }));
  const draftLine = {
    periodDays,
    payableDays,
    attendanceFactor: factor,
    earnings: scaledEarnings,
  };
  const statutoryRows = statutoryDeductionRows(st, draftLine, cycle);
  // Drop structure ESI if statutory ESI already computed (avoid double count).
  const otherNoEsi = scaledOther.filter((d) => d.label.toLowerCase() !== "esi");
  const scaledDeductions = [...statutoryRows, ...otherNoEsi];
  const gross = scaledEarnings.reduce((sum, e) => sum + e.amount, 0);
  const deductionTotal = scaledDeductions.reduce((sum, d) => sum + d.amount, 0);
  return {
    employeeId: sal.employeeId,
    employeeName: sal.employeeName,
    employeeCode: att?.employeeCode || sal.employeeCode,
    department: sal.department,
    bankAccount: sal.bankAccount || "",
    bankName: sal.bankName,
    presentDays: att?.presentDays ?? 0,
    leaveDays: att?.leaveDays ?? 0,
    absentDays: att?.absentDays ?? 0,
    halfDays: att?.halfDays ?? 0,
    holidays: att?.holidays ?? 0,
    weeklyOff: att?.weeklyOff ?? 0,
    lopDays: att?.lopDays ?? att?.absentDays ?? 0,
    payableDays,
    workingDaysInCycle: periodDays,
    periodDays,
    attendanceFactor: factor,
    monthlyCtc: sal.monthlyCtc,
    earnings: scaledEarnings,
    deductionItems: scaledDeductions,
    gross,
    deductionTotal,
    net: Math.max(0, gross - deductionTotal),
  };
}

function mapApiRunLineToEmployeeLine(
  line: Record<string, unknown>,
  sal?: EmployeeSalary,
): PayrollRunEmployeeLine {
  const bd = (line.component_breakdown_json as Record<string, unknown> | null) ?? {};
  const summary = (line.day_summary_json as Record<string, unknown> | null) ?? {};
  const counts = (summary.counts as Record<string, unknown> | null) ?? {};
  const periodDays = Number(line.period_days ?? SALARY_DAY_BASIS) || SALARY_DAY_BASIS;
  const paidDays = Number(line.paid_days ?? periodDays);
  const lopDays = Number(line.lop_days ?? 0);
  const earnings = [
    { label: "Basic", amount: Number(bd.basic ?? 0) },
    { label: "HRA", amount: Number(bd.hra ?? 0) },
    { label: "Special Allowance", amount: Number(bd.special_allowance ?? 0) },
    { label: "Telephone Allowance", amount: Number(bd.telephone_allowance ?? 0) },
    { label: "Overtime", amount: Number(bd.overtime_pay ?? 0) },
    { label: "Bonus", amount: Number(bd.bonus ?? 0) },
    { label: "Arrears", amount: Number(bd.arrears ?? 0) },
    { label: "Performance Incentive", amount: Number(bd.incentives ?? 0) },
  ].filter((e) => e.amount > 0);
  const deductionItems = [
    { label: "Employee PF", amount: Number(bd.pf_employee ?? 0) },
    { label: "ESI", amount: Number(bd.esi_employee ?? 0) },
    { label: "Professional Tax", amount: Number(bd.professional_tax ?? 0) },
    { label: "Income Tax (TDS)", amount: Number(bd.tds ?? 0) },
    { label: "Other Deductions", amount: Number(bd.deduction_adjustments ?? 0) },
  ].filter((d) => d.amount > 0);
  const mapped = {
    employeeId: String(line.employee_id ?? sal?.employeeId ?? ""),
    employeeName: sal?.employeeName ?? String(line.employee_id ?? ""),
    employeeCode: sal?.employeeCode || undefined,
    department: sal?.department ?? "—",
    bankAccount: sal?.bankAccount || "",
    bankName: sal?.bankName,
    presentDays: Number(counts.present ?? 0),
    leaveDays: Number(counts.paid_leave ?? line.leave_days ?? 0),
    unpaidLeaveDays: Number(counts.unpaid_leave ?? 0),
    absentDays: Number(counts.absent ?? 0),
    halfDays: Number(counts.half_day ?? 0),
    holidays: Number(counts.holiday ?? 0),
    weeklyOff: Number(counts.week_off ?? 0),
    lopDays,
    sandwichLopDays: Number(counts.sandwich_lop ?? 0),
    lateCount: Number(counts.late ?? 0),
    payableDays: paidDays,
    workingDaysInCycle: periodDays,
    periodDays,
    attendanceFactor: periodDays > 0 ? paidDays / periodDays : 1,
    monthlyCtc: sal?.monthlyCtc ?? Number(bd.gross ?? line.gross_earnings ?? 0),
    employerContribution: Number(line.employer_contribution ?? bd.structure_employer_contribution ?? 0),
    earnings: earnings.length ? earnings : [{ label: "Gross", amount: Number(line.gross_earnings ?? 0) }],
    deductionItems,
    gross: Number(line.gross_earnings ?? 0),
    deductionTotal: Number(line.total_deductions ?? 0),
    net: Number(line.net_pay ?? 0),
  };
  const structureFromSal = structurePartsForEmployee(mapped.employeeId, mapped.employeeCode);
  return withPolicyPf(reconcileRunLineProration(mapped, structureFromSal));
}

async function fetchApiRunLines(runId: string): Promise<Record<string, unknown>[]> {
  const linesRes = await resourceService.list<Record<string, unknown>>("/payroll/payroll-run-lines", {
    page: 1,
    page_size: 200,
  });
  const lineRows = Array.isArray(linesRes.data) ? linesRes.data : [];
  return lineRows.filter((l) => String(l.payroll_run_id ?? "") === runId);
}

export function getPayrollRun(id: string): PayrollRun | null {
  const row = load<PayrollRun>(K.runs).find((r) => r.id === id);
  return row ? normalizePayrollRun(row) : null;
}

export function listPayrollRunEmployeeLines(
  runId: string,
  cycle?: { start?: string; end?: string } | null,
): PayrollRunEmployeeLine[] {
  const run = getPayrollRun(runId);
  const resolvedCycle =
    cycle ??
    (run?.cycleStart && run?.cycleEnd
      ? { start: run.cycleStart, end: run.cycleEnd }
      : null);
  const saved = getSavedRunEmployeeLines(runId, resolvedCycle);
  if (saved.length) return saved;
  const salaries = activeSalaries();
  const structures = load<SalaryStructure>(K.structures);
  const att = getPayrollRunAttendance(runId);
  const slips = load<PayslipRecord>(K.payslips).filter((p) => p.runId === runId);
  return salaries.map((sal) => {
    const line = buildEmployeePayLine(sal, findAttendanceLine(att, sal.employeeId), structures);
    const slip = slips.find(
      (p) => p.employeeId.toLowerCase() === sal.employeeId.toLowerCase(),
    );
    if (!slip) return withStructurePf(line, resolvedCycle);
    return withStructurePf(
      {
        ...line,
        employeeName: slip.employeeName || line.employeeName,
        department: slip.department || line.department,
        bankAccount: slip.bankAccount || line.bankAccount,
        earnings: slip.earnings,
        deductionItems: slip.deductions,
        gross: slip.gross,
        deductionTotal: slip.totalDeductions,
        net: slip.net,
      },
      resolvedCycle,
    );
  }).concat(
    att
      .filter((a) => {
        const key = a.employeeId.toLowerCase();
        const code = a.employeeCode.toLowerCase();
        return !salaries.some(
          (s) => s.employeeId.toLowerCase() === key || s.employeeId.toLowerCase() === code,
        );
      })
      .map((a) =>
        buildEmployeePayLine(
          {
            id: a.employeeId,
            employeeId: a.employeeId,
            employeeName: a.employeeName,
            structureId: "",
            structureName: "",
            effectiveDate: "",
            monthlyCtc: 0,
            annualCtc: 0,
            payrollGroup: "General",
            bankAccount: "",
            taxRegime: "new",
            salaryStatus: "active",
            department: a.department,
          },
          a,
          structures,
        ),
      ),
  );
}

export function getPayrollRunEmployeeLine(
  runId: string,
  employeeId: string,
): PayrollRunEmployeeLine | null {
  const key = employeeId.toLowerCase();
  return (
    listPayrollRunEmployeeLines(runId).find((l) => l.employeeId.toLowerCase() === key) ?? null
  );
}

export async function previewPayrollRunEmployees(
  month: string,
  cutoverDay?: number,
  options?: RunPayrollOptions,
): Promise<{ cycle: PayrollCycle; lines: PayrollRunEmployeeLine[] }> {
  const policy = await loadResolvedPayrollPfPolicy();
  const category = options?.workforceCategory;
  const cutover = resolvePayrollCutoverForWorkforce(category, cutoverDay);
  const cycle = buildPayrollCycle(month, cutover);
  const master = await loadHrMasterDirectory().catch(() => ({ employees: [] as HrMasterOption[] }));
  const hrAll = master.employees ?? [];
  const hr = filterHrByWorkforceCategory(hrAll, category);
  const salaries = filterSalariesByWorkforce(
    await resolveEmployeeSalaries(hrAll),
    hrAll,
    category,
  );
  const { lines: attRaw } = await previewPayrollAttendanceForCycle(month, cutover, hr);
  const att = applyAttendanceOverrides(attRaw, options?.attendanceOverrides, category, hrAll);
  const structures = load<SalaryStructure>(K.structures);
  const salaryByKey = new Map<string, EmployeeSalary>();
  for (const sal of salaries.filter((s) => s.salaryStatus === "active")) {
    salaryByKey.set(sal.employeeId.toLowerCase(), sal);
    const emp = findHrEmployee(hrAll, sal.employeeId);
    if (emp?.code) salaryByKey.set(emp.code.toLowerCase(), sal);
  }

  const people = await payrollPeopleWithSalary(hr);

  const lines = people.map((emp) => {
    const sal =
      salaryByKey.get(emp.id.toLowerCase()) ||
      (emp.code ? salaryByKey.get(emp.code.toLowerCase()) : undefined);
    const stub: EmployeeSalary = sal ?? {
      id: emp.id,
      employeeId: emp.id,
      employeeName: hrDisplayName(emp),
      structureId: structures[0]?.id ?? "",
      structureName: structures[0]?.name ?? "",
      effectiveDate: "",
      monthlyCtc: emp.monthlyCtc ?? 0,
      annualCtc: (emp.monthlyCtc ?? 0) * 12,
      payrollGroup: "General",
      bankAccount: emp.bankAccount ?? "",
      bankName: emp.bankName,
      taxRegime: "new",
      salaryStatus: "inactive",
      department: emp.department ?? "—",
    };
    const line = buildEmployeePayLine(
      { ...stub, employeeId: emp.id, employeeName: hrDisplayName(emp), department: emp.department ?? stub.department },
      findAttendanceLine(att, emp.id) ?? findAttendanceLine(att, emp.code ?? ""),
      structures,
      policy,
    );
    return { ...line, employeeCode: emp.code || line.employeeCode };
  });

  return { cycle, lines };
}

function normalizePayrollRun(row: PayrollRun): PayrollRun {
  // Approval steps disabled for now — legacy pending_* runs land as approved.
  const status =
    row.status === "pending_hr" || row.status === "pending_finance" ? "approved" : row.status;
  if (row.cycleStart && row.cycleEnd && row.cycleLabel) {
    return status === row.status ? row : { ...row, status };
  }
  const cycle = buildPayrollCycle(row.month, row.cycleCutoverDay ?? readPayrollCutoverDay());
  return {
    ...row,
    status,
    cycleStart: cycle.start,
    cycleEnd: cycle.end,
    cycleCutoverDay: cycle.cutoverDay,
    cycleLabel: cycle.label,
  };
}

function payrollRunGroupKey(
  run: Pick<PayrollRun, "month" | "cycleStart" | "cycleEnd" | "workforceCategory">,
): string {
  const cat = run.workforceCategory || "all";
  if (run.cycleStart && run.cycleEnd) return `c:${run.cycleStart}|${run.cycleEnd}|${cat}`;
  return `m:${(run.month || "").slice(0, 7)}|${cat}`;
}

function findRunForCycle(
  runs: PayrollRun[],
  month: string,
  cycle: PayrollCycle,
  category?: PayrollWorkforceCategory,
): PayrollRun | undefined {
  const ym = month.slice(0, 7);
  const cat = category || "all";
  const sameCat = (r: PayrollRun) => (r.workforceCategory || "all") === cat;
  return (
    runs.find((r) => sameCat(r) && r.month.slice(0, 7) === ym) ??
    runs.find(
      (r) => sameCat(r) && r.cycleStart === cycle.start && r.cycleEnd === cycle.end,
    )
  );
}

function replaceRunInStore(row: PayrollRun): PayrollRun[] {
  const all = uniqueRunsByMonth(
    load<PayrollRun>(K.runs).filter((r) => r.id !== row.id && payrollRunGroupKey(r) !== payrollRunGroupKey(row)),
  );
  all.unshift(row);
  save(K.runs, uniqueRunsByMonth(all));
  return all;
}

const PAYSLIP_TAX_LABEL_RE = /tds|income tax|^tax$/i;

function payslipEmpMonthKey(slip: PayslipRecord): string {
  const ym = (slip.month || "").slice(0, 7);
  const who = (slip.employeeId || slip.employeeCode || slip.employeeName || slip.id).toLowerCase();
  return `${who}|${ym}`;
}

function hasPayslipFySummary(slip: PayslipRecord): boolean {
  const fy = slip.fySummary;
  return Boolean(fy && (fy.ytd || fy.tax || fy.projection));
}

function payslipHasLabeledTax(slip: PayslipRecord): boolean {
  return (slip.deductions ?? []).some((row) => PAYSLIP_TAX_LABEL_RE.test(row.label));
}

function payslipRichness(slip: PayslipRecord): number {
  let score = slip.earnings.length + slip.deductions.length;
  if (slip.earnings.some((row) => !/^(gross|ctc \/ gross)$/i.test(row.label))) score += 20;
  if (slip.deductions.some((row) => !/^deductions$/i.test(row.label))) score += 10;
  // Prefer slips that still carry a real net — stale local rows often had lines but net ₹0.
  if (Math.round(Number(slip.net ?? 0)) > 0) score += 40;
  else if (Math.round(Number(slip.gross ?? 0)) > 0) score += 5;
  if (slip.scheduledWorkingDays) score += 2;
  if (slip.unpaidLeaveDays != null) score += 1;
  if (slip.paymentStatus) score += 1;
  // Server fy_summary must beat local richness from PDF-injected Tax lines.
  if (hasPayslipFySummary(slip)) score += 100;
  return score;
}

function uniquePayslips(rows: PayslipRecord[]): PayslipRecord[] {
  const byEmpMonth = new Map<string, PayslipRecord>();
  for (const p of rows) {
    const key = payslipEmpMonthKey(p);
    const prev = byEmpMonth.get(key);
    if (!prev) {
      byEmpMonth.set(key, p);
      continue;
    }
    // Server/API slip with fy_summary always wins over local cache for that emp|month.
    if (hasPayslipFySummary(p) && !hasPayslipFySummary(prev)) {
      byEmpMonth.set(key, repairPayslipNet(mergePayslipMoney(prev, p)));
      continue;
    }
    if (hasPayslipFySummary(prev) && !hasPayslipFySummary(p)) {
      byEmpMonth.set(key, repairPayslipNet(mergePayslipMoney(p, prev)));
      continue;
    }
    const nextScore = payslipRichness(p);
    const prevScore = payslipRichness(prev);
    if (nextScore > prevScore) {
      byEmpMonth.set(key, repairPayslipNet(mergePayslipMoney(prev, p)));
      continue;
    }
    if (nextScore < prevScore) {
      byEmpMonth.set(key, repairPayslipNet(mergePayslipMoney(p, prev)));
      continue;
    }
    const newer = (p.generatedAt || "") >= (prev.generatedAt || "") ? p : prev;
    const older = newer === p ? prev : p;
    byEmpMonth.set(key, repairPayslipNet(mergePayslipMoney(older, newer)));
  }
  return [...byEmpMonth.values()];
}

/** Keep richer detail from `base`, fill zero net/gross from `donor` when needed. */
function mergePayslipMoney(donor: PayslipRecord, base: PayslipRecord): PayslipRecord {
  const baseNet = Math.round(Number(base.net ?? 0));
  const donorNet = Math.round(Number(donor.net ?? 0));
  const baseGross = Math.round(Number(base.gross ?? 0));
  const donorGross = Math.round(Number(donor.gross ?? 0));
  // Never let a local-only merge drop server fy_summary.
  const fySummary = base.fySummary ?? donor.fySummary ?? null;
  if (baseNet > 0 && baseGross > 0) {
    return { ...base, fySummary };
  }
  return {
    ...base,
    gross: baseGross > 0 ? baseGross : donorGross,
    totalDeductions:
      Math.round(Number(base.totalDeductions ?? 0)) > 0
        ? base.totalDeductions
        : donor.totalDeductions,
    net: baseNet > 0 ? baseNet : donorNet,
    earnings: base.earnings?.length ? base.earnings : donor.earnings,
    deductions: base.deductions?.length ? base.deductions : donor.deductions,
    fySummary,
  };
}

/**
 * When an API slip exists for emp|month, it is authoritative for money + fySummary.
 * Drops local PDF-injected Tax that is not on the server slip.
 */
export function reconcilePayslipsAgainstApi(
  apiRows: PayslipRecord[],
  localRows: PayslipRecord[],
): PayslipRecord[] {
  const apiByKey = new Map<string, PayslipRecord>();
  for (const row of apiRows) {
    apiByKey.set(payslipEmpMonthKey(row), row);
  }
  const healedLocal = localRows.map((local) => {
    const api = apiByKey.get(payslipEmpMonthKey(local));
    if (!api) {
      // Orphan local row: strip Tax that was only PDF-injected (no server counterpart).
      if (!payslipHasLabeledTax(local)) return local;
      // Keep as-is when we cannot prove injection (offline-only slip).
      return local;
    }
    return {
      ...api,
      fySummary: api.fySummary ?? local.fySummary ?? null,
    };
  });
  // Ensure every API slip is present even if local lacked it.
  return uniquePayslips([...apiRows, ...healedLocal]);
}

function monthFromPayslipPayload(row: Record<string, unknown>, fallback = ""): string {
  const direct = String(row.month ?? row.payroll_month ?? "").slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(direct)) return direct;
  const json = (row.payslip_json as Record<string, unknown> | null) ?? {};
  const period = (json.period as Record<string, unknown> | null) ?? {};
  const code = String(period.code ?? row.period_code ?? "");
  const coded = /^PAY-(\d{4})-(\d{2})$/.exec(code);
  if (coded) return `${coded[1]}-${coded[2]}`;
  // 21→20 cycles: pay month is the END month (Aug = 21 Jul–20 Aug → 2026-08).
  // Using period.start previously tagged August slips as July and hid employees like Navin.
  const endYm = String(period.end ?? "").slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(endYm)) return endYm;
  const fb = fallback.slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(fb)) return fb;
  const startYm = String(period.start ?? "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(startYm) ? startYm : "";
}

function optionalCount(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function componentLines(breakdown: Record<string, unknown>, gross: number): {
  earnings: { label: string; amount: number }[];
  deductions: { label: string; amount: number }[];
} {
  const core = [
    { label: "Basic", amount: Number(breakdown.basic ?? 0) },
    { label: "HRA", amount: Number(breakdown.hra ?? 0) },
    { label: "Special Allowance", amount: Number(breakdown.special_allowance ?? 0) },
  ];
  const coreSum = core.reduce((sum, row) => sum + row.amount, 0);
  const earnings = core.filter((row) => row.amount > 0);
  let room = gross - coreSum;
  for (const row of [
    { label: "Overtime", amount: Number(breakdown.overtime_pay ?? 0) },
    { label: "Bonus", amount: Number(breakdown.bonus ?? 0) },
    { label: "Arrears", amount: Number(breakdown.arrears ?? 0) },
    { label: "Performance Incentive", amount: Number(breakdown.incentives ?? 0) },
  ]) {
    if (row.amount > 0 && room + 0.05 >= row.amount) {
      earnings.push(row);
      room -= row.amount;
    }
  }
  const deductions = [
    { label: "Employee PF", amount: Number(breakdown.pf_employee ?? 0) },
    { label: "Employer PF", amount: Number(breakdown.pf_employer ?? 0) },
    { label: "ESI", amount: Number(breakdown.esi_employee ?? 0) },
    { label: "Professional Tax", amount: Number(breakdown.professional_tax ?? 0) },
    { label: "Other Deductions", amount: Number(breakdown.deduction_adjustments ?? 0) },
  ].filter((row) => row.amount > 0);
  return {
    earnings: earnings.length ? earnings : [{ label: "Gross", amount: gross }],
    deductions,
  };
}

function payslipRecordFromApi(row: Record<string, unknown>, monthFallback = ""): PayslipRecord {
  const json = (row.payslip_json as Record<string, unknown> | null) ?? {};
  const att = (json.attendance as Record<string, unknown> | null) ?? {};
  const summary = (json.summary as Record<string, unknown> | null) ?? {};
  const emp = (json.employee as Record<string, unknown> | null) ?? {};
  const day = (json.day_summary as Record<string, unknown> | null) ?? (json.day_summary_json as Record<string, unknown> | null);
  const counts = (att.present == null && day && typeof day.counts === "object" ? day.counts : att) as Record<string, unknown>;
  const gross = Number(row.gross_salary ?? summary.gross ?? json.gross ?? 0);
  const totalDeductions = Number(row.total_deductions ?? summary.total_deductions ?? 0);
  const net = Number(row.net_salary ?? summary.net_pay ?? 0);
  const listedEarnings = Array.isArray(json.earnings) ? json.earnings : [];
  const listedDeductions = Array.isArray(json.deductions) ? json.deductions : [];
  const fromComponents = listedEarnings.length ? null : componentLines(json, gross);
  const earnings = listedEarnings.length
    ? listedEarnings.map((entry) => ({
        label: String((entry as Record<string, unknown>).label ?? "Earning"),
        amount: Number((entry as Record<string, unknown>).amount ?? 0),
      }))
    : (fromComponents?.earnings ?? [{ label: "Gross", amount: gross }]);
  let deductions = listedDeductions.length
    ? listedDeductions
        .filter((entry) => (entry as Record<string, unknown>).code !== "pf_total")
        .map((entry) => ({
          label: String((entry as Record<string, unknown>).label ?? "Deduction"),
          amount: Number((entry as Record<string, unknown>).amount ?? 0),
        }))
    : (fromComponents?.deductions ?? []);
  if (!deductions.some((row) => row.amount > 0) && totalDeductions > 0) {
    deductions = [{ label: "Deductions", amount: totalDeductions }];
  }
  const month = monthFromPayslipPayload(row, monthFallback);
  const employer = Number(summary.employer_contribution ?? json.employer_contribution ?? json.pf_employer ?? 0);
  const periodMeta = (json.period as Record<string, unknown> | null) ?? {};
  const bd =
    json.component_breakdown && typeof json.component_breakdown === "object"
      ? (json.component_breakdown as Record<string, unknown>)
      : {};
  const payableRaw = att.payable_days ?? att.paid_days ?? json.paid_days;
  // Merge attendance block + day_summary.counts so every day field is available.
  const dayCounts =
    day && typeof day.counts === "object" && day.counts
      ? (day.counts as Record<string, unknown>)
      : {};
  const pick = (...keys: unknown[]) => {
    for (const key of keys) {
      if (key == null || key === "") continue;
      const n = Number(key);
      if (Number.isFinite(n)) return n;
    }
    return 0;
  };
  const employeeId = String(row.employee_id ?? emp.id ?? "");
  const employeeCode = String(row.employee_code ?? emp.code ?? emp.employee_code ?? "");
  return repairPayslipNet(
    reconcilePayslipProration(
      {
        id: String(row.id ?? newUuid()),
        payslipCode: String(row.document_number ?? nextCode("slip", "PSL")),
        runId: String(row.payroll_run_id ?? ""),
        employeeId,
        employeeName: String(row.employee_name ?? emp.name ?? row.employee_id ?? "Employee"),
        employeeCode,
        companyId: String(row.company_id ?? "") || undefined,
        deliveryStatus: String(row.delivery_status ?? "") || undefined,
        month,
        monthLabel: monthLabel(month),
        department: "—",
        bankAccount: "",
        presentDays: (() => {
          const half = pick(att.half_day, counts.half_day, dayCounts.half_day);
          const raw = pick(att.present, counts.present, dayCounts.present);
          // New builder writes present_full + present (already + half×0.5). Old slips: apply here.
          if (att.present_full != null && att.present_full !== "") return raw;
          if (half > 0 && Number.isInteger(raw)) return Math.round((raw + half * 0.5) * 10) / 10;
          return raw;
        })(),
        leaveDays: pick(
          counts.paid_leave,
          att.paid_leave,
          dayCounts.paid_leave,
          counts.leave_days,
          att.leave_days,
        ),
        unpaidLeaveDays: pick(counts.unpaid_leave, att.unpaid_leave, dayCounts.unpaid_leave),
        absentDays: pick(counts.absent, att.absent, dayCounts.absent),
        halfDays: pick(counts.half_day, att.half_day, dayCounts.half_day),
        scheduledWorkingDays: pick(
          att.total_working_days,
          counts.scheduled_working,
          att.scheduled_working,
          dayCounts.scheduled_working,
        ),
        lateCount: pick(counts.late_count, counts.late, att.late_count, dayCounts.late),
        payableDays:
          payableRaw == null || payableRaw === ""
            ? att.net_payable_days == null || att.net_payable_days === ""
              ? undefined
              : Number(att.net_payable_days)
            : Number(payableRaw),
        // Slip money basis is fixed 30; calendar period length is not the pay denominator.
        periodDays: Number(att.period_days ?? json.period_days ?? SALARY_DAY_BASIS) || SALARY_DAY_BASIS,
        periodStart: String(periodMeta.start ?? bd.period_start ?? "").slice(0, 10) || undefined,
        periodEnd: String(periodMeta.end ?? bd.period_end ?? "").slice(0, 10) || undefined,
        preChangePaidDays: (() => {
          const n = Number(bd.pre_change_paid_days ?? att.pre_change_paid_days);
          return Number.isFinite(n) ? n : undefined;
        })(),
        postChangePaidDays: (() => {
          const n = Number(bd.post_change_paid_days ?? att.post_change_paid_days);
          return Number.isFinite(n) ? n : undefined;
        })(),
        lopDays: pick(att.lop_days, counts.lop, dayCounts.lop, json.lop_days),
        sandwichLopDays: pick(counts.sandwich_lop, att.sandwich_lop, dayCounts.sandwich_lop),
        weeklyOff: pick(att.week_off, counts.week_off, dayCounts.week_off),
        holidays: pick(att.holiday, counts.holiday, dayCounts.holiday),
        paymentStatus: String(row.payment_status ?? "") || undefined,
        employerContribution: employer > 0 ? employer : undefined,
        earnings,
        deductions,
        gross,
        totalDeductions,
        net,
        taxRegime: String(row.tax_regime ?? json.tax_regime ?? "new").toLowerCase().includes("old")
          ? ("old" as const)
          : ("new" as const),
        status: String(row.status ?? "") || undefined,
        generatedAt: String(row.issued_at ?? row.created_at ?? row.updated_at ?? nowIso()),
        exportText: typeof json.export_text === "string" ? json.export_text : undefined,
        fySummary:
          row.fy_summary && typeof row.fy_summary === "object"
            ? (row.fy_summary as PayslipRecord["fySummary"])
            : json.fy_summary && typeof json.fy_summary === "object"
              ? (json.fy_summary as PayslipRecord["fySummary"])
              : null,
      },
      structurePartsForEmployee(employeeId, employeeCode),
    ),
  );
}

function payslipsFromRunLines(run: PayrollRun, lines: PayrollRunEmployeeLine[]): PayslipRecord[] {
  const month = run.month.slice(0, 7);
  return lines.map((line) => {
    const structure = structurePartsForEmployee(line.employeeId, line.employeeCode);
    const reconciledLine = reconcileRunLineProration(line, structure);
    return reconcilePayslipProration(
      {
        id: newUuid(),
        payslipCode: nextCode("slip", "PSL"),
        runId: run.id,
        employeeId: reconciledLine.employeeId,
        employeeName: reconciledLine.employeeName,
        employeeCode: reconciledLine.employeeCode,
        month,
        monthLabel: monthLabel(month),
        department: reconciledLine.department,
        bankAccount: reconciledLine.bankAccount,
        presentDays: (() => {
          const att = splitPresentAndHalf(
            reconciledLine.presentDays,
            reconciledLine.halfDays ?? 0,
          );
          return att.half > 0
            ? Math.round((att.present + att.half * 0.5) * 10) / 10
            : att.present;
        })(),
        leaveDays: reconciledLine.leaveDays,
        unpaidLeaveDays: reconciledLine.unpaidLeaveDays ?? 0,
        absentDays: reconciledLine.absentDays ?? 0,
        halfDays: reconciledLine.halfDays ?? 0,
        lateCount: reconciledLine.lateCount ?? 0,
        payableDays: reconciledLine.payableDays,
        periodDays: reconciledLine.periodDays ?? reconciledLine.workingDaysInCycle ?? SALARY_DAY_BASIS,
        periodStart: run.cycleStart,
        periodEnd: run.cycleEnd,
        lopDays: reconciledLine.lopDays,
        sandwichLopDays: reconciledLine.sandwichLopDays ?? 0,
        weeklyOff: reconciledLine.weeklyOff ?? 0,
        holidays: reconciledLine.holidays ?? 0,
        employerContribution: reconciledLine.employerContribution,
        earnings: reconciledLine.earnings,
        deductions: reconciledLine.deductionItems,
        gross: reconciledLine.gross,
        totalDeductions: reconciledLine.deductionTotal,
        net: reconciledLine.net,
        taxRegime: "new" as const,
        generatedAt: nowIso(),
      },
      structure,
    );
  });
}

function persistPayslipsForRun(run: PayrollRun, slips: PayslipRecord[]): PayslipRecord[] {
  const monthKey = run.month.slice(0, 7);
  const repaired = slips.map((slip) =>
    repairPayslipNet(
      reconcilePayslipProration(
        slip,
        structurePartsForEmployee(slip.employeeId, slip.employeeCode),
      ),
    ),
  );
  const existing = load<PayslipRecord>(K.payslips).map((slip) =>
    reconcilePayslipProration(
      slip,
      structurePartsForEmployee(slip.employeeId, slip.employeeCode),
    ),
  );
  const merged = uniquePayslips([
    ...repaired,
    ...existing.filter((p) => p.runId !== run.id && p.month.slice(0, 7) !== monthKey),
  ]);
  save(K.payslips, merged);
  return merged;
}

/**
 * Previously wrote PDF-injected Tax into localStorage, poisoning Aug slips (e.g. ₹14,539)
 * and letting local richness beat API fy_summary on refresh.
 * Deduction (B) Tax is display-only from API `month_tds` / buildPayslipView — do not persist.
 */
export function persistPayslipTaxAmounts(
  _rows: { slipId: string; monthTds: number }[],
): void {
  // Intentional no-op: keep API/DB-backed deductions only in erp_pay_payslips_v1.
}

function adoptOrphanedRunLines(before: PayrollRun[], kept: PayrollRun[]): void {
  const lineMap = readJson<Record<string, PayrollRunEmployeeLine[]>>(K.runLines, {});
  for (const run of kept) {
    if ((lineMap[run.id] ?? []).length) continue;
    const key = payrollRunGroupKey(run);
    const donor = before.find(
      (r) => r.id !== run.id && payrollRunGroupKey(r) === key && (lineMap[r.id] ?? []).length > 0,
    );
    if (!donor) continue;
    saveRunEmployeeLines(run.id, lineMap[donor.id]);
  }
}

export function findPayrollRunForMonth(runs: PayrollRun[], month: string): PayrollRun | undefined {
  const ym = month.slice(0, 7);
  const uniq = uniqueRunsByMonth(runs);
  return (
    uniq.find((r) => r.month.slice(0, 7) === ym) ??
    uniq.find((r) => (r.cycleStart || "").slice(0, 7) === ym)
  );
}

/** Prefer Office/Client-specific run for the month; falls back to uncategorized. */
export function findPayrollRunForMonthAndWorkforce(
  runs: PayrollRun[],
  month: string,
  category: PayrollWorkforceCategory,
): PayrollRun | undefined {
  const ym = month.slice(0, 7);
  const uniq = uniqueRunsByMonth(runs);
  const inMonth = (r: PayrollRun) =>
    r.month.slice(0, 7) === ym || (r.cycleStart || "").slice(0, 7) === ym;
  return (
    uniq.find((r) => inMonth(r) && r.workforceCategory === category) ??
    uniq.find((r) => inMonth(r) && !r.workforceCategory)
  );
}

export type PayrollReportExportRow = {
  sno: number;
  employeeCode: string;
  employeeName: string;
  department: string;
  presentDays: number;
  leaveDays: number;
  weeklyOff: number;
  lopDays: number;
  payableDays: number;
  periodDays: number;
  monthlyCtc: number;
  gross: number;
  employeePf: number;
  esi: number;
  deductions: number;
  net: number;
};

function deductionAmountByLabel(line: PayrollRunEmployeeLine, matcher: RegExp): number {
  return (line.deductionItems ?? [])
    .filter((d) => matcher.test(d.label))
    .reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
}

function reportDisplayCode(code?: string | null, fallbackId?: string): string {
  const c = String(code ?? "").trim();
  if (c && !UUID_RE.test(c)) return c;
  const id = String(fallbackId ?? "").trim();
  if (id && !UUID_RE.test(id)) return id;
  return "—";
}

export function buildPayrollReportExportRows(
  lines: PayrollRunEmployeeLine[],
): PayrollReportExportRow[] {
  return lines.map((l, i) => {
    const period = l.periodDays || l.workingDaysInCycle || SALARY_DAY_BASIS;
    const employeePf = deductionAmountByLabel(l, /employee\s*pf|^pf$/i);
    const esi = deductionAmountByLabel(l, /^esi$/i);
    const att = splitPresentAndHalf(l.presentDays, l.halfDays);
    const presentDays = att.half > 0 ? att.present + att.half * 0.5 : att.present;
    return {
      sno: i + 1,
      employeeCode: reportDisplayCode(l.employeeCode, l.employeeId),
      employeeName: l.employeeName,
      department: l.department || "—",
      presentDays,
      leaveDays: Number(l.leaveDays) || 0,
      weeklyOff: Number(l.weeklyOff ?? 0) || 0,
      lopDays: Number(l.lopDays ?? l.absentDays) || 0,
      payableDays: Number(l.payableDays) || 0,
      periodDays: period,
      monthlyCtc: Number(l.monthlyCtc) || 0,
      gross: Number(l.gross) || 0,
      employeePf,
      esi,
      deductions: Number(l.deductionTotal) || 0,
      net: Number(l.net) || 0,
    };
  });
}

export function payrollReportExportSpreadsheetRows(rows: PayrollReportExportRow[]) {
  return rows.map((r) => ({
    "S.No": r.sno,
    Code: r.employeeCode,
    Name: r.employeeName,
    Department: r.department,
    Present: r.presentDays,
    Leave: r.leaveDays,
    WO: r.weeklyOff,
    LOP: r.lopDays,
    Payable: `${r.payableDays}/${r.periodDays}`,
    "Monthly CTC": r.monthlyCtc,
    Gross: r.gross,
    "Employee PF": r.employeePf,
    ESI: r.esi,
    Deductions: r.deductions,
    Net: r.net,
  }));
}

async function payrollPeopleWithSalary(hrEmployees?: HrMasterOption[]): Promise<HrMasterOption[]> {
  // When caller passes an explicit list (even empty), never fall back to "all salaries" —
  // that broke Office/Client segregation (empty client filter → entire company).
  const explicitScope = hrEmployees !== undefined;
  const hr =
    hrEmployees ??
    (await loadHrMasterDirectory()
      .then((d) => d.employees ?? [])
      .catch(() => [] as HrMasterOption[]));
  const salaries = (await resolveEmployeeSalaries(hr)).filter(
    (s) => s.salaryStatus === "active" && s.monthlyCtc > 0,
  );
  const keys = new Set(salaries.map((s) => s.employeeId.toLowerCase()));
  const fromHr = hr.filter(
    (e) =>
      keys.has(e.id.toLowerCase()) ||
      (e.code && keys.has(e.code.toLowerCase())) ||
      (e.monthlyCtc ?? 0) > 0,
  );
  if (fromHr.length) return fromHr;
  if (explicitScope) return [];
  return salaries.map((s) => ({
    id: s.employeeId,
    label: s.employeeName,
    code: s.employeeId,
    department: s.department,
    monthlyCtc: s.monthlyCtc,
  }));
}

async function loadPayrollAttendanceCalendar(): Promise<PayrollAttendanceCalendar> {
  const [weeklyOffRes, holidayRes] = await Promise.all([
    resourceService.list("/hr/weekly-off-policies").catch(() => ({ data: [] })),
    resourceService.list("/hr/holiday-calendars").catch(() => ({ data: [] })),
  ]);
  const weeklyOffRows = (Array.isArray(weeklyOffRes.data) ? weeklyOffRes.data : []) as Record<
    string,
    unknown
  >[];
  const activePolicy =
    weeklyOffRows.find((p) => p.is_default && p.status === "active") ??
    weeklyOffRows.find((p) => p.status === "active") ??
    weeklyOffRows[0];
  const apiRules = Array.isArray(activePolicy?.rules_json)
    ? (activePolicy.rules_json as WeeklyOffRuleCode[])
    : null;
  // Match backend India default (Sat+Sun) when no weekly-off policy exists.
  const weeklyOffRules: WeeklyOffRuleCode[] = apiRules?.length
    ? apiRules
    : ["saturday", "sunday"];
  const alternateSaturdayStart = activePolicy?.alternate_saturday_start
    ? String(activePolicy.alternate_saturday_start).slice(0, 10)
    : null;
  const holidayDates: string[] = [];
  for (const cal of (Array.isArray(holidayRes.data) ? holidayRes.data : []) as Record<
    string,
    unknown
  >[]) {
    const status = String(cal.status ?? "").toLowerCase();
    if (status && status !== "published") continue;
    const json = cal.holidays_json;
    if (!Array.isArray(json)) continue;
    for (const h of json) {
      if (h && typeof h === "object" && "date" in h) {
        holidayDates.push(String((h as { date: string }).date).slice(0, 10));
      }
    }
  }
  return { weeklyOffRules, alternateSaturdayStart, holidayDates };
}

async function buildAttendanceLinesForCycle(
  cycle: PayrollCycle,
  hrEmployees?: HrMasterOption[],
): Promise<PayrollEmployeeAttendance[]> {
  const people = await payrollPeopleWithSalary(hrEmployees);
  if (!people.length) return [];

  const { loadAttendanceForEmployee } = await import("@/services/attendance-management-service");
  const { loadLeaveDirectory } = await import("@/services/leave-management-service");

  const records: Awaited<ReturnType<typeof loadAttendanceForEmployee>> = [];
  const range = { dateFrom: cycle.start, dateTo: cycle.end };
  const chunkSize = 8;
  for (let i = 0; i < people.length; i += chunkSize) {
    const chunk = people.slice(i, i + chunkSize);
    const parts = await Promise.all(
      chunk.map(async (p) => {
        const byId = await loadAttendanceForEmployee(p.id, null, range).catch(() => []);
        if (!p.code || p.code === p.id) return byId;
        const byCode = await loadAttendanceForEmployee(p.code, null, range).catch(() => []);
        return [...byId, ...byCode];
      }),
    );
    for (const rows of parts) records.push(...rows);
  }

  const leaveDir = await loadLeaveDirectory().catch(() => null);
  const leaveRequests = leaveDir?.requests ?? [];
  const [calendar, policy] = await Promise.all([
    loadPayrollAttendanceCalendar().catch(() => ({
      weeklyOffRules: ["saturday", "sunday"] as WeeklyOffRuleCode[],
    })),
    loadResolvedPayrollPfPolicy().catch(() => getCachedPayrollPfPolicy()),
  ]);

  const refs = people.map((p) => ({
    employeeId: p.id,
    employeeName: hrDisplayName(p),
    employeeCode: p.code ?? "",
    department: p.department ?? "",
    hrEmployeeId: p.id,
  }));

  return summarizePayrollAttendance(cycle, refs, records, leaveRequests, {
    ...calendar,
    sandwich: sandwichPolicyFromPayroll(policy),
  });
}

export async function previewPayrollAttendanceForCycle(
  anchorMonth: string,
  cutoverDay?: number,
  hrEmployees?: HrMasterOption[],
): Promise<{ cycle: PayrollCycle; lines: PayrollEmployeeAttendance[] }> {
  const cycle = buildPayrollCycle(anchorMonth, cutoverDay ?? readPayrollCutoverDay());
  const lines = await buildAttendanceLinesForCycle(cycle, hrEmployees);
  return { cycle, lines };
}

function load<T>(key: string): T[] {
  return readJson<T[]>(key, []);
}
function save<T>(key: string, rows: T[]) {
  writeJson(key, rows);
}

export { formatInr, payslipDisplayNet };

export type RunPayrollOptions = {
  workforceCategory?: PayrollWorkforceCategory;
  attendanceOverrides?: PayrollAttendanceOverride[];
};

export function isClientSideHrEmployee(emp: Pick<HrMasterOption, "tags"> | null | undefined): boolean {
  return (emp?.tags ?? []).some((t) => String(t || "").trim().toLowerCase() === "client_side");
}

export function matchesWorkforceCategory(
  emp: Pick<HrMasterOption, "tags"> | null | undefined,
  category: PayrollWorkforceCategory,
): boolean {
  const client = isClientSideHrEmployee(emp);
  return category === "client" ? client : !client;
}

export function workforceCategoryLabel(category?: PayrollWorkforceCategory | null): string {
  if (category === "client") return "Client";
  if (category === "office") return "Office";
  return "All";
}

function applyAttendanceOverrides(
  lines: PayrollEmployeeAttendance[],
  overrides: PayrollAttendanceOverride[] | undefined,
  category: PayrollWorkforceCategory | undefined,
  hr: HrMasterOption[],
): PayrollEmployeeAttendance[] {
  if (!overrides?.length) return lines;
  const byId = new Map(
    overrides.map((o) => [o.employeeId.trim().toLowerCase(), o] as const),
  );
  return lines.map((line) => {
    const emp =
      findHrEmployee(hr, line.employeeId) ??
      findHrEmployee(hr, line.employeeCode);
    // Only client_side rows accept Present/Leave/WO/LOP overrides.
    if (category === "office" || (emp && !isClientSideHrEmployee(emp))) {
      return line;
    }
    const hit =
      byId.get(line.employeeId.toLowerCase()) ||
      byId.get(line.employeeCode.toLowerCase());
    if (!hit) return line;
    const periodDays = line.periodDays || line.workingDaysInCycle || SALARY_DAY_BASIS;
    const clamp = (n: number) => Math.max(0, Math.round(n * 10) / 10);
    const presentDays =
      hit.presentDays != null && Number.isFinite(hit.presentDays)
        ? clamp(Number(hit.presentDays))
        : line.presentDays;
    const leaveDays =
      hit.leaveDays != null && Number.isFinite(hit.leaveDays)
        ? clamp(Number(hit.leaveDays))
        : line.leaveDays;
    const weeklyOff =
      hit.weeklyOff != null && Number.isFinite(hit.weeklyOff)
        ? clamp(Number(hit.weeklyOff))
        : line.weeklyOff;
    const lopDays =
      hit.lopDays != null && Number.isFinite(hit.lopDays)
        ? Math.min(periodDays, clamp(Number(hit.lopDays)))
        : (line.lopDays ?? line.absentDays);
    const payableDays = Math.max(0, Math.round((periodDays - lopDays) * 10) / 10);
    const attendanceFactor =
      periodDays > 0 ? Math.min(1, Math.max(0, payableDays / periodDays)) : 1;
    return {
      ...line,
      presentDays,
      leaveDays,
      weeklyOff,
      lopDays,
      absentDays: lopDays,
      payableDays,
      periodDays,
      workingDaysInCycle: periodDays,
      attendanceFactor: Math.round(attendanceFactor * 1000) / 1000,
    };
  });
}

function filterHrByWorkforceCategory(
  hr: HrMasterOption[],
  category: PayrollWorkforceCategory | undefined,
): HrMasterOption[] {
  if (!category) return hr;
  return hr.filter((e) => matchesWorkforceCategory(e, category));
}

function filterSalariesByWorkforce(
  salaries: EmployeeSalary[],
  hr: HrMasterOption[],
  category: PayrollWorkforceCategory | undefined,
): EmployeeSalary[] {
  if (!category) return salaries;
  return salaries.filter((sal) => {
    const emp = findHrEmployee(hr, sal.employeeId);
    if (emp) return matchesWorkforceCategory(emp, category);
    // Unknown / unmatched → treat as office (safer default: no client edit path).
    return category === "office";
  });
}

export type PayrollDirectory = {
  structures: SalaryStructure[];
  salaries: EmployeeSalary[];
  runs: PayrollRun[];
  locks: MonthLock[];
  revisions: SalaryRevision[];
  bonuses: BonusRecord[];
  adjustments: PayrollAdjustmentRecord[];
  reimbursements: ReimbursementRecord[];
  loans: LoanRecord[];
  payslips: PayslipRecord[];
};

export function isMonthLocked(month: string): boolean {
  return load<MonthLock>(K.locks).some((l) => l.month === month && l.status === "locked");
}

function mapApiStructure(
  s: Record<string, unknown>,
  i: number,
  previous?: SalaryStructure[],
): SalaryStructure {
  const id = String(s.id ?? newUuid());
  const name = String(s.structure_name ?? s.name ?? `Structure ${i + 1}`);
  const code = String(s.structure_code ?? s.code ?? "");
  const prev = previous?.find((p) => p.id === id || p.name === name);
  const split = computeCtcSplit({
    grossCtc: asNum(s.gross_ctc ?? s.ctc_amount ?? prev?.grossCtc, 0),
    basicPercent: asNum(s.basic_percent ?? prev?.basicPercent, EXCEL_DEFAULTS.basicPercent),
    hraPercentOfBasic: asNum(
      s.hra_percent_of_basic ?? prev?.hraPercentOfBasic,
      EXCEL_DEFAULTS.hraPercentOfBasic,
    ),
    telephoneAllowance: asNum(s.telephone_allowance ?? prev?.telephoneAllowance, 0),
    employerContribution: asNum(
      s.employer_contribution ?? prev?.employerContribution,
      EXCEL_DEFAULTS.employerContribution,
    ),
  });
  // Prefer API amounts; if blank/0 but CTC exists, use Excel split so PF wage is real.
  const basic = asNum(s.basic_amount ?? s.basic, 0) || split.basic;
  const hra = asNum(s.hra_amount ?? s.hra, 0) || split.hra;
  const special = asNum(s.special_allowance, 0) || split.specialAllowance;
  const telephone = asNum(s.telephone_allowance, 0) || split.telephoneAllowance;
  const employer = asNum(
    s.employer_contribution ?? prev?.employerContribution,
    split.employerContribution,
  );
  const pfPercent = asNum(s.pf_percent, EXCEL_DEFAULTS.pfPercent);
  const pfWageCeiling = asNum(s.pf_wage_ceiling, EXCEL_DEFAULTS.pfWageCeiling);
  // Employee PF = MIN(basic + special, ceiling) × % — never employer contribution.
  const employeePf = employeePfFromWage(basic + special, pfPercent, pfWageCeiling);
  return {
    id,
    code,
    name,
    status: String(s.status ?? prev?.status ?? "draft"),
    grossCtc: asNum(s.gross_ctc, split.monthlyCtc),
    basicPercent: asNum(s.basic_percent, EXCEL_DEFAULTS.basicPercent),
    hraPercentOfBasic: asNum(s.hra_percent_of_basic, EXCEL_DEFAULTS.hraPercentOfBasic),
    telephoneAllowance: telephone,
    employerContribution: employer,
    ctcAmount: asNum(s.ctc_amount, split.ctc),
    pfPercent,
    pfWageCeiling,
    pfFixedCeiling: asNum(s.pf_fixed_ceiling, EXCEL_DEFAULTS.pfFixedCeiling),
    edliAdminAmount: asNum(s.edli_admin_amount, EXCEL_DEFAULTS.edliAdminAmount),
    esiPercent: asNum(s.esi_percent, EXCEL_DEFAULTS.esiPercent),
    esiMonthlyCeiling: asNum(s.esi_monthly_ceiling, EXCEL_DEFAULTS.esiMonthlyCeiling),
    effectiveFrom: String(s.effective_from ?? prev?.effectiveFrom ?? "").slice(0, 10) || undefined,
    version: asNum(s.version, 1),
    basic,
    hra,
    specialAllowance: special,
    medicalAllowance: asNum(s.medical_allowance, 0),
    travelAllowance: asNum(s.travel_allowance, 0),
    foodAllowance: asNum(s.food_allowance, 0),
    internetAllowance: asNum(s.internet_allowance, 0),
    bonus: asNum(s.bonus, 0),
    incentives: asNum(s.incentives, 0),
    overtime: asNum(s.overtime, 0),
    arrears: asNum(s.arrears, 0),
    reimbursement: asNum(s.reimbursement, 0),
    otherEarnings: asNum(s.other_earnings, 0),
    pf: employeePf,
    esi: asNum(s.esi, 0),
    professionalTax: asNum(s.professional_tax, 0),
    tds: asNum(s.tds, 0),
    loanRecovery: asNum(s.loan_recovery, 0),
    advanceRecovery: asNum(s.advance_recovery, 0),
    insurance: asNum(s.insurance, 0),
    otherDeductions: asNum(s.other_deductions, 0),
    createdAt: prev?.createdAt ?? nowIso(),
  };
}

function normalizeStructures(rows: SalaryStructure[]): SalaryStructure[] {
  const byId = new Map<string, SalaryStructure>();
  for (const row of rows) {
    if (byId.has(row.id)) continue;
    const pf = employeePfFromStructure(row) ?? row.pf;
    byId.set(row.id, pf === row.pf ? row : { ...row, pf });
  }
  return [...byId.values()];
}

export async function loadPayrollDirectory(): Promise<PayrollDirectory> {
  let structures = load<SalaryStructure>(K.structures);
  let salaries = load<EmployeeSalary>(K.salaries);
  let runs = load<PayrollRun>(K.runs);
  let payslips = load<PayslipRecord>(K.payslips);
  let bonuses = load<BonusRecord>(K.bonuses);
  let reimbursements = load<ReimbursementRecord>(K.reimbursements);
  let loans = load<LoanRecord>(K.loans);

  try {
    await loadResolvedPayrollPfPolicy().catch(() => null);
    const overview = await loadPayrollOverview();

    const previous = structures;
    const fromApi = overview.structures.map((s, i) =>
      mapApiStructure(s as Record<string, unknown>, i, previous),
    );
    const apiIds = new Set(fromApi.map((s) => s.id));
    // Keep non-UUID local drafts, and any UUID rows not yet visible from API
    // (e.g. just created before commit/list refresh, or other-company filter).
    const localOnly = previous.filter((s) => !apiIds.has(s.id));
    structures = normalizeStructures([...fromApi, ...localOnly]);
    save(K.structures, structures);

    const hr = await loadHrMasterDirectory()
      .then((d) => d.employees ?? [])
      .catch(() => [] as HrMasterOption[]);
    const fromSalaryApi = await resolveEmployeeSalaries(hr);
    salaries = purgeExcludedAssignSalaries(mergeSalaryLists(salaries, fromSalaryApi, hr));
    save(K.salaries, salaries);

    if (overview.runs.length) {
      const fromApi = overview.runs.map((r, i) => {
        const month = String(r.period_code ?? r.payroll_month ?? `2026-${String((i % 12) + 1).padStart(2, "0")}`);
        const ym = month.slice(0, 7);
        const cutover = readPayrollCutoverDay();
        // Prefer canonical cutover window for the pay month (e.g. Sep = 21 Aug–20 Sep).
        // Raw API start/end can be shifted/wrong and previously polluted cycleLabel.
        // Always use configured cutover window for the pay month (Sep = 21 Aug–20 Sep).
        // Raw API start/end were sometimes shifted (e.g. Sep shown as 20 Sep–19 Oct).
        const cycle = buildPayrollCycle(ym, cutover);
        return normalizePayrollRun({
          id: String(r.id ?? newUuid()),
          runCode: String(r.document_number ?? `PAY-${String(i + 1).padStart(6, "0")}`),
          month: ym,
          monthLabel: monthLabel(ym),
          cycleStart: cycle.start,
          cycleEnd: cycle.end,
          cycleCutoverDay: cycle.cutoverDay,
          cycleLabel: cycle.label,
          employeeCount: Number(r.employee_count ?? 0),
          grossTotal: Number(r.gross_amount ?? r.gross_total ?? 0),
          deductionTotal: Number(r.deduction_amount ?? 0),
          netTotal: Number(r.net_amount ?? r.net_total ?? 0),
          status: String(r.status ?? "approved").toLowerCase() as PayrollRunStatus,
          attendanceSynced: true,
          leaveSynced: true,
          otSynced: true,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        });
      });
      const byId = new Map<string, PayrollRun>();
      for (const row of fromApi) byId.set(row.id, row);
      for (const local of runs) {
        const api = byId.get(local.id);
        if (!api) {
          byId.set(local.id, local);
          continue;
        }
        byId.set(local.id, {
          ...api,
          month: local.month || api.month,
          // Prefer API/canonical cycle — local cycleLabel was often stale/shifted.
          monthLabel: api.monthLabel || local.monthLabel,
          cycleStart: api.cycleStart || local.cycleStart,
          cycleEnd: api.cycleEnd || local.cycleEnd,
          cycleCutoverDay: api.cycleCutoverDay || local.cycleCutoverDay,
          cycleLabel: api.cycleLabel || local.cycleLabel,
          employeeCount: api.employeeCount || local.employeeCount,
          grossTotal: api.grossTotal || local.grossTotal,
          deductionTotal: api.deductionTotal || local.deductionTotal,
          netTotal: api.netTotal || local.netTotal,
          status: local.status === "locked" ? "locked" : api.status || local.status,
        });
      }
      const mergedRuns = [...byId.values()];
      runs = uniqueRunsByMonth(mergedRuns);
      adoptOrphanedRunLines(mergedRuns, runs);
      save(K.runs, runs);
    }

    if (bonuses.length === 0 && overview.bonuses.length) {
      bonuses = overview.bonuses.map((b) => ({
        id: String(b.id ?? newUuid()),
        employeeName: String(b.employee_name ?? "Employee"),
        bonusType: "performance",
        amount: Number(b.amount ?? 0),
        month: String(b.month ?? "").slice(0, 7) || "2026-07",
        createdAt: nowIso(),
      }));
      save(K.bonuses, bonuses);
    }

    if (reimbursements.length === 0 && overview.reimbursements.length) {
      reimbursements = overview.reimbursements.map((r) => ({
        id: String(r.id ?? newUuid()),
        employeeName: String(r.employee_name ?? "Employee"),
        reimbType: "travel",
        amount: Number(r.amount ?? 0),
        status: "pending",
        createdAt: nowIso(),
      }));
      save(K.reimbursements, reimbursements);
    }

    if (loans.length === 0 && overview.loans.length) {
      loans = overview.loans.map((l) => ({
        id: String(l.id ?? newUuid()),
        employeeName: String(l.employee_name ?? "Employee"),
        loanAmount: Number(l.loan_amount ?? l.amount ?? 0),
        installments: Number(l.installments ?? 12),
        remainingBalance: Number(l.remaining_balance ?? l.loan_amount ?? 0),
        recoveryPerMonth: Number(l.emi ?? 0),
        createdAt: nowIso(),
      }));
      save(K.loans, loans);
    }

    if (overview.payslips.length) {
      const fromApi = overview.payslips.map((p) => payslipRecordFromApi(p));
      // Self-heal: server slip wins; drop local PDF-injected Tax / stale fy gaps.
      payslips = reconcilePayslipsAgainstApi(fromApi, payslips);
      save(K.payslips, payslips);
    }
  } catch {
    /* offline */
  }

  // Keep API rows; do not invent local templates that overwrite saved CTC.
  if (structures.length) {
    structures = normalizeStructures(structures);
    save(K.structures, structures);
  }

  const beforeDedupe = salaries.length;
  salaries = dedupeEmployeeSalaries(salaries);
  if (salaries.length !== beforeDedupe) save(K.salaries, salaries);

  const normalizedRuns = runs.map(normalizePayrollRun);
  runs = uniqueRunsByMonth(normalizedRuns);
  adoptOrphanedRunLines(normalizedRuns, runs);
  save(K.runs, runs);
  payslips = uniquePayslips(payslips.map(repairPayslipPayMonth))
    .map((slip) =>
      reconcilePayslipProration(
        slip,
        structurePartsForEmployee(slip.employeeId, slip.employeeCode),
      ),
    )
    .map(repairPayslipNet);
  save(K.payslips, payslips);

  return {
    structures,
    salaries,
    runs,
    locks: load<MonthLock>(K.locks),
    revisions: load<SalaryRevision>(K.revisions),
    bonuses,
    adjustments: load<PayrollAdjustmentRecord>(K.adjustments),
    reimbursements,
    loans,
    payslips,
  };
}

export function computePayrollStats(dir: PayrollDirectory) {
  const locked = dir.locks.filter((l) => l.status === "locked").length;
  const pending = dir.runs.filter((r) =>
    ["draft", "processing"].includes(r.status),
  ).length;
  const processed = dir.runs.filter((r) =>
    ["approved", "paid", "locked", "pending_hr", "pending_finance"].includes(r.status),
  ).length;
  const netPaid = dir.runs
    .filter((r) =>
      ["approved", "paid", "locked", "pending_hr", "pending_finance"].includes(r.status),
    )
    .reduce((s, r) => s + r.netTotal, 0);
  // Approvals disabled for now.
  const pendingApprovals = 0;
  const upcomingRev = dir.revisions.filter((r) => r.effectiveDate >= nowIso().slice(0, 10)).length;

  return {
    totalEmployees: dir.salaries.filter((s) => s.salaryStatus === "active").length || dir.salaries.length,
    payrollProcessed: processed,
    pendingPayroll: pending,
    lockedMonths: locked,
    netSalaryPaid: netPaid,
    pendingApprovals,
    upcomingRevisions: upcomingRev,
  };
}

export async function createStructure(
  input: Omit<SalaryStructure, "id" | "createdAt"> & { companyId?: string },
): Promise<SalaryStructure> {
  const prepared = withExcelAmounts(input);
  const stored = getStoredOrgContext();
  const companies = await payrollTargetCompanyIds();
  // Prefer explicit employee company (bulk assign), else header company, else first allowed.
  const companyId =
    (input.companyId && UUID_RE.test(input.companyId) ? input.companyId : "") ||
    (stored && !stored.allCompanies && stored.companyId) ||
    companies[0] ||
    "";
  if (!companyId) {
    throw new Error("Select a company in the header before creating a salary structure.");
  }
  const payload = { ...structureApiPayload(prepared), company_id: companyId };
  const res = await resourceService.create<Record<string, unknown>>(
    "/payroll/salary-structures",
    payload,
  );
  const mapped = mapApiStructure((res.data ?? {}) as Record<string, unknown>, 0);
  const row: SalaryStructure = {
    ...prepared,
    ...mapped,
    createdAt: nowIso(),
  };
  const all = load<SalaryStructure>(K.structures).filter((s) => s.id !== row.id);
  all.unshift(row);
  save(K.structures, all);
  appendPayrollAudit({ action: "structure_created", detail: row.name, actor: actor() });
  return row;
}

export async function updateStructure(
  id: string,
  input: Omit<SalaryStructure, "id" | "createdAt">,
): Promise<SalaryStructure> {
  const all = load<SalaryStructure>(K.structures);
  const idx = all.findIndex((s) => s.id === id);
  const existing = idx >= 0 ? all[idx] : undefined;
  const prepared = withExcelAmounts({
    ...existing,
    ...input,
    name: input.name,
  });
  if (!UUID_RE.test(id)) {
    throw new Error("This structure is not saved on the server. Create it again from the form.");
  }
  const res = await resourceService.update<Record<string, unknown>>(
    "/payroll/salary-structures",
    id,
    structureApiPayload(prepared, {
      structureCode: existing?.code,
      effectiveFrom: existing?.effectiveFrom,
    }),
  );
  const mapped = mapApiStructure((res.data ?? {}) as Record<string, unknown>, 0, existing ? [existing] : undefined);
  const row: SalaryStructure = {
    ...prepared,
    ...mapped,
    id,
    createdAt: existing?.createdAt ?? nowIso(),
  };
  if (idx >= 0) all[idx] = row;
  else all.unshift(row);
  save(K.structures, all);
  appendPayrollAudit({ action: "structure_updated", detail: row.name, actor: actor() });
  return row;
}

export async function getSalaryStructure(id: string): Promise<SalaryStructure | null> {
  const needle = String(id ?? "").trim();
  if (!needle) return null;

  if (UUID_RE.test(needle)) {
    try {
      const res = await resourceService.get<Record<string, unknown>>(
        "/payroll/salary-structures",
        needle,
      );
      if (res.data) {
        const mapped = mapApiStructure(res.data as Record<string, unknown>, 0);
        const all = load<SalaryStructure>(K.structures).filter((s) => s.id !== mapped.id);
        all.unshift(mapped);
        save(K.structures, all);
        return mapped;
      }
    } catch (err) {
      devWarn("getSalaryStructure API failed; trying local / list cache");
    }
  }

  const local = load<SalaryStructure>(K.structures).find(
    (s) =>
      s.id === needle ||
      s.code?.toUpperCase() === needle.toUpperCase() ||
      s.name.toLowerCase() === needle.toLowerCase(),
  );
  if (local) return local;

  try {
    const dir = await loadPayrollDirectory();
    return (
      dir.structures.find(
        (s) =>
          s.id === needle ||
          s.code?.toUpperCase() === needle.toUpperCase() ||
          s.name.toLowerCase() === needle.toLowerCase(),
      ) ?? null
    );
  } catch {
    return null;
  }
}

export function deleteStructureLocal(id: string): void {
  save(
    K.structures,
    load<SalaryStructure>(K.structures).filter((s) => s.id !== id),
  );
}

export async function deleteStructure(id: string): Promise<void> {
  if (UUID_RE.test(id)) {
    await resourceService.delete("/payroll/salary-structures", id);
  }
  const existing = load<SalaryStructure>(K.structures).find((s) => s.id === id);
  deleteStructureLocal(id);
  appendPayrollAudit({
    action: "structure_deleted",
    detail: existing?.name ?? id,
    actor: actor(),
  });
}

/** Create Cache Digitech named templates with Excel 60%/50% CTC split. */
export async function resetStructuresToCacheDigitech(): Promise<SalaryStructure[]> {
  const samples: { name: string; code: string; gross: number }[] = [
    { name: "Intern Structure", code: "SS-INTERN", gross: 18000 },
    { name: "Junior Structure", code: "SS-JUNIOR", gross: 36000 },
    { name: "Engineer Structure", code: "SS-ENG", gross: 60000 },
    { name: "Senior Engineer Structure", code: "SS-SENIOR", gross: 90000 },
    { name: "Lead Structure", code: "SS-LEAD", gross: 140000 },
    { name: "Manager Structure", code: "SS-MGR", gross: 200000 },
    { name: "Director Structure", code: "SS-DIR", gross: 300000 },
    { name: "Executive Structure", code: "SS-EXEC", gross: 450000 },
  ];
  const existing = (await loadPayrollDirectory()).structures;
  const created: SalaryStructure[] = [];
  for (const sample of samples) {
    const payload = {
      ...amountsFromSplit(
        computeCtcSplit({
          grossCtc: sample.gross,
          basicPercent: EXCEL_DEFAULTS.basicPercent,
          hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
          telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
          employerContribution: EXCEL_DEFAULTS.employerContribution,
        }),
      ),
      name: sample.name,
      code: sample.code,
      status: "active" as const,
      basicPercent: EXCEL_DEFAULTS.basicPercent,
      hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
      pfPercent: EXCEL_DEFAULTS.pfPercent,
      pfWageCeiling: EXCEL_DEFAULTS.pfWageCeiling,
      pfFixedCeiling: EXCEL_DEFAULTS.pfFixedCeiling,
      edliAdminAmount: EXCEL_DEFAULTS.edliAdminAmount,
      esiPercent: EXCEL_DEFAULTS.esiPercent,
      esiMonthlyCeiling: EXCEL_DEFAULTS.esiMonthlyCeiling,
    };
    const match = existing.find(
      (s) => s.code?.toUpperCase() === sample.code || s.name.toLowerCase() === sample.name.toLowerCase(),
    );
    if (match && UUID_RE.test(match.id)) {
      created.push(await updateStructure(match.id, payload));
    } else {
      created.push(await createStructure(payload));
    }
  }
  return created;
}

/** Resolve HR employment UUID for payroll salary assign (create if missing). */
async function resolveEmploymentForSalaryAssign(input: {
  employeeUuid: string;
  branchId: string;
  companyId?: string;
  joiningDate?: string;
}): Promise<string> {
  const empId = input.employeeUuid;
  if (!UUID_RE.test(empId)) {
    throw new Error("Pick a valid employee from the directory before assigning salary.");
  }
  const listed = await resourceService.list("/hr/employment", {
    employee_id: empId,
    page_size: 20,
  });
  const rows = (Array.isArray(listed.data) ? listed.data : []) as Array<Record<string, unknown>>;
  const existing = rows.find((r) => String(r.employee_id ?? "") === empId && !r.is_deleted);
  const existingId = existing ? String(existing.id ?? "") : "";
  if (UUID_RE.test(existingId)) return existingId;

  if (!UUID_RE.test(input.branchId)) {
    throw new Error("Branch is required to create employment for salary assign");
  }
  const created = await resourceService.create<Record<string, unknown>>("/hr/employment", {
    company_id: input.companyId && UUID_RE.test(input.companyId) ? input.companyId : undefined,
    branch_id: input.branchId,
    employee_id: empId,
    employment_type: "permanent",
    date_of_joining: (input.joiningDate || nowIso()).slice(0, 10),
    payroll_eligible: true,
    lifecycle_source: "salary_assign",
    status: "active",
  });
  const newId = String(created.data?.id ?? "");
  if (!UUID_RE.test(newId)) {
    throw new Error("Couldn't set up employment for payroll. Ensure the employee has a branch, then retry.");
  }
  return newId;
}

export async function assignEmployeeSalary(
  input: Omit<EmployeeSalary, "id"> & {
    id?: string;
    /** Optional HR UUID when employeeId is a code. */
    hrEmployeeUuid?: string;
    employmentId?: string;
    branchId?: string;
    departmentId?: string;
    companyId?: string;
    employeeCode?: string;
  },
): Promise<EmployeeSalary> {
  const all = load<EmployeeSalary>(K.salaries);
  const inputCode = String(input.employeeCode || input.employeeId || "").trim();

  const ctx = readJson<{
    branchId?: string;
    employmentId?: string;
    departmentId?: string;
  }>(PAY_CTX_KEY, {});
  let hrUuid = input.hrEmployeeUuid || "";
  let employmentId = input.employmentId || ctx.employmentId || "";
  let branchId = input.branchId || ctx.branchId || "";
  let departmentId = input.departmentId || ctx.departmentId || "";
  let companyId = input.companyId || "";
  let resolvedCode = inputCode;

  if (typeof window !== "undefined") {
    const hr = await loadHrMasterDirectory();
    const needle = String(input.employeeId).trim().toUpperCase();
    const match =
      findHrEmployee(hr.employees, input.employeeId, input.employeeCode) ??
      hr.employees.find(
        (e) =>
          e.code?.toUpperCase() === needle ||
          e.id === input.employeeId ||
          e.id === hrUuid,
      ) ??
      null;
    const record =
      hr.records.find(
        (r) =>
          r.employeeCode?.toUpperCase() === needle ||
          r.employeeCode?.toUpperCase() === inputCode.toUpperCase() ||
          r.id === match?.id ||
          r.id === input.employeeId ||
          r.id === hrUuid,
      ) ?? null;
    if (match?.id && UUID_RE.test(match.id)) hrUuid = match.id;
    if (record?.id && UUID_RE.test(record.id)) hrUuid = record.id;
    if (match?.code) resolvedCode = match.code;
    else if (record?.employeeCode) resolvedCode = record.employeeCode;
    if (!employmentId && match?.employmentId && UUID_RE.test(match.employmentId)) {
      employmentId = match.employmentId;
    }
    if (!employmentId && record?.employmentId && UUID_RE.test(record.employmentId)) {
      employmentId = record.employmentId;
    }
    if (!UUID_RE.test(branchId)) {
      if (record?.branchId && UUID_RE.test(record.branchId)) branchId = record.branchId;
      else if (match?.branchId && UUID_RE.test(match.branchId)) branchId = match.branchId;
    }
    if (!UUID_RE.test(departmentId)) {
      if (record?.departmentId && UUID_RE.test(record.departmentId)) {
        departmentId = record.departmentId;
      } else if (match?.departmentId && UUID_RE.test(match.departmentId)) {
        departmentId = match.departmentId;
      }
    }
    if (!UUID_RE.test(companyId)) {
      if (record?.companyId && UUID_RE.test(record.companyId)) companyId = record.companyId;
      else if (match?.companyId && UUID_RE.test(match.companyId)) companyId = match.companyId;
    }
  }

  const structureIsUuid = UUID_RE.test(input.structureId);
  const employeeUuid = UUID_RE.test(hrUuid)
    ? hrUuid
    : UUID_RE.test(input.employeeId)
      ? input.employeeId
      : "";
  if (!structureIsUuid) {
    throw new Error("Salary structure must be saved on the server before assign");
  }
  if (!employeeUuid) {
    throw new Error("Employee not found — use a valid Emp Code from the directory");
  }
  if (!UUID_RE.test(branchId)) {
    throw new Error("Employee has no branch — set branch on the employee first");
  }

  const existing =
    all.find((s) =>
      salaryRowMatchesEmployee(s, input.employeeId, employeeUuid, resolvedCode),
    ) ??
    (input.id ? all.find((s) => s.id === input.id) : undefined);

  const id = input.id || existing?.id || newUuid();
  const row: EmployeeSalary = {
    employeeId: employeeUuid,
    employeeName: input.employeeName,
    structureId: input.structureId,
    structureName: input.structureName,
    effectiveDate: input.effectiveDate,
    monthlyCtc: input.monthlyCtc,
    annualCtc: input.annualCtc || (Number(input.monthlyCtc) || 0) * 12,
    payrollGroup: input.payrollGroup,
    bankAccount: input.bankAccount,
    bankName: input.bankName,
    taxRegime: input.taxRegime,
    salaryStatus: input.salaryStatus,
    department: input.department,
    id,
  };

  if (!UUID_RE.test(employmentId)) {
    employmentId = await resolveEmploymentForSalaryAssign({
      employeeUuid,
      branchId,
      companyId,
      joiningDate: input.effectiveDate,
    });
  }

  // gross_amount = employee gross (CTC − employer M), never full monthly CTC.
  const structure = await getSalaryStructure(input.structureId);
  const employerM = resolveEmployerContribution(
    structure ?? { employerContribution: undefined },
    EXCEL_DEFAULTS.employerContribution,
  );
  const structureEmployeeGross =
    structure != null
      ? Math.round(
          (structure.basic ?? 0) +
            (structure.hra ?? 0) +
            (structure.specialAllowance ?? 0) +
            (structure.telephoneAllowance ?? 0),
        )
      : 0;
  const employeeGross =
    structureEmployeeGross > 0
      ? structureEmployeeGross
      : Math.max(0, Math.round(Number(input.monthlyCtc) || 0) - employerM);

  const payload = {
    salary_structure_id: input.structureId,
    effective_from: input.effectiveDate || nowIso().slice(0, 10),
    ctc_amount: input.monthlyCtc * 12,
    gross_amount: employeeGross,
    currency_code: "INR",
    status: "active",
  };

  // Prefer local cache id, else find existing server assignment for this employee.
  let apiSalaryId =
    existing && UUID_RE.test(String(existing.id)) ? String(existing.id) : "";
  if (!apiSalaryId && input.id && UUID_RE.test(input.id)) {
    apiSalaryId = input.id;
  }
  if (!apiSalaryId) {
    try {
      const listed = await listAllPayrollRows("/payroll/employee-salaries");
      const hit = listed.find(
        (r) => String((r as Record<string, unknown>).employee_id ?? "") === employeeUuid,
      ) as Record<string, unknown> | undefined;
      const hitId = hit ? String(hit.id ?? "") : "";
      if (UUID_RE.test(hitId)) apiSalaryId = hitId;
    } catch {
      /* create path below */
    }
  }

  try {
    if (apiSalaryId) {
      await resourceService.update("/payroll/employee-salaries", apiSalaryId, payload);
      row.id = apiSalaryId;
      row.employeeId = employeeUuid;
    } else {
      const res = await resourceService.create<Record<string, unknown>>("/payroll/employee-salaries", {
        company_id: companyId && UUID_RE.test(companyId) ? companyId : undefined,
        branch_id: branchId,
        employee_id: employeeUuid,
        employment_id: employmentId,
        department_id: departmentId && UUID_RE.test(departmentId) ? departmentId : null,
        ...payload,
      });
      const apiId = String(res.data?.id ?? "");
      if (!UUID_RE.test(apiId)) {
        throw new Error("Salary wasn't assigned. Refresh and try again.");
      }
      row.id = apiId;
      row.employeeId = employeeUuid;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Salary assign failed";
    throw new Error(msg);
  }

  const without = all.filter(
    (s) =>
      s.id !== row.id &&
      !salaryRowMatchesEmployee(s, input.employeeId, employeeUuid, resolvedCode),
  );
  without.unshift(row);
  save(K.salaries, without);
  appendPayrollAudit({
    action: existing ? "salary_updated" : "salary_assigned",
    detail: `${row.employeeName} → ${row.structureName} (${formatInr(row.monthlyCtc)}/mo)`,
    actor: actor(),
  });
  return row;
}

export async function deleteEmployeeSalary(id: string): Promise<void> {
  // Always clear local first so stuck / orphan rows can be removed even if API fails.
  const all = load<EmployeeSalary>(K.salaries);
  const existing = all.find((s) => s.id === id);
  save(
    K.salaries,
    all.filter((s) => s.id !== id),
  );
  if (UUID_RE.test(id)) {
    try {
      await resourceService.delete("/payroll/employee-salaries", id);
    } catch {
      // Local row already removed; ignore API 404 / soft-delete failures.
    }
  }
  appendPayrollAudit({
    action: "salary_deleted",
    detail: existing?.employeeName ?? id,
    actor: actor(),
  });
}

export type BulkAssignSalaryResult = {
  createdStructures: number;
  updatedStructures: number;
  assigned: number;
  skipped: number;
  /** Employees found in directory (preview "matched"). */
  matched: number;
  /** Emp codes with no directory hit. */
  notFound: number;
  errors: string[];
  warnings: string[];
};

/**
 * For each Excel row: create/update a salary structure from employee code + Monthly CTC
 * (Excel 60/50 split; employer PF auto 12% EPS+EPF / MIN 3000 unless sheet overrides).
 */
export type BulkAssignSalaryProgress = {
  done: number;
  total: number;
  currentCode: string;
  assigned: number;
  skipped: number;
};

export async function bulkAssignSalariesFromImport(
  rows: NormalizedSalaryAssignRow[],
  employees: HrMasterOption[],
  onProgress?: (progress: BulkAssignSalaryProgress) => void,
): Promise<BulkAssignSalaryResult> {
  const result: BulkAssignSalaryResult = {
    createdStructures: 0,
    updatedStructures: 0,
    assigned: 0,
    skipped: 0,
    matched: 0,
    notFound: 0,
    errors: [],
    warnings: [],
  };
  if (!rows.length) return result;

  const dir = await loadPayrollDirectory();
  const structures = [...dir.structures];
  /** Header company filters the payroll directory — cache other-entity structures per company. */
  const structuresByCompany = new Map<string, SalaryStructure[]>();
  const byCode = new Map<string, HrMasterOption>();
  const byDigits = new Map<string, HrMasterOption[]>();
  for (const e of employees) {
    const code = String(e.code ?? "").trim().toUpperCase();
    if (code) byCode.set(code, e);
    const dig = code.replace(/\D/g, "");
    if (dig.length >= 3 && dig.length <= 6) {
      const list = byDigits.get(dig) ?? [];
      list.push(e);
      byDigits.set(dig, list);
    }
  }

  function findEmployee(code: string): HrMasterOption | undefined {
    const needle = code.trim().toUpperCase();
    const exact = byCode.get(needle);
    if (exact) return exact;
    const dig = needle.replace(/\D/g, "");
    if (dig.length < 3 || dig.length > 6) return undefined;
    const cands = byDigits.get(dig) ?? [];
    if (!cands.length) return undefined;
    const score = (e: HrMasterOption) => {
      const c = String(e.code ?? "").toUpperCase();
      if (c.startsWith("CT") && /^\d/.test(c.slice(2))) return 0;
      if (c.startsWith("CCPL")) return 1;
      if (c.startsWith("VPL")) return 2;
      if (c.startsWith("CDPL")) return 3;
      return 4;
    };
    return [...cands].sort((a, b) => score(a) - score(b))[0];
  }

  function findInList(
    list: SalaryStructure[],
    structureCode: string,
    structureName: string,
  ): SalaryStructure | undefined {
    const codeKey = structureCode.toUpperCase();
    const nameKey = structureName.toLowerCase();
    return list.find(
      (s) => s.code?.toUpperCase() === codeKey || s.name.toLowerCase() === nameKey,
    );
  }

  async function loadCompanyStructures(companyId: string): Promise<SalaryStructure[]> {
    if (!UUID_RE.test(companyId)) return [];
    const cached = structuresByCompany.get(companyId);
    if (cached) return cached;
    try {
      const res = await resourceService.list<Record<string, unknown>>(
        "/payroll/salary-structures",
        { company_id: companyId, page_size: 500 },
      );
      const rows = Array.isArray(res.data) ? res.data : [];
      const mapped = rows.map((row, i) => mapApiStructure(row, i, structures));
      structuresByCompany.set(companyId, mapped);
      return mapped;
    } catch {
      structuresByCompany.set(companyId, []);
      return [];
    }
  }

  const today = nowIso().slice(0, 10);
  const total = rows.length;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    onProgress?.({
      done: i,
      total,
      currentCode: row.employeeCode,
      assigned: result.assigned,
      skipped: result.skipped,
    });
    const emp = findEmployee(row.employeeCode);
    if (!emp) {
      result.notFound += 1;
      result.skipped += 1;
      result.errors.push(`Row ${row.rowNumber}: employee ${row.employeeCode} not found`);
      onProgress?.({
        done: i + 1,
        total,
        currentCode: row.employeeCode,
        assigned: result.assigned,
        skipped: result.skipped,
      });
      continue;
    }
    result.matched += 1;

    const empName =
      row.employeeName?.trim() ||
      emp.label?.split(" · ")[0]?.trim() ||
      row.employeeCode;
    // Structure code always uses the live Emp Code (may differ from Excel CDPL↔CT).
    const liveCode = String(emp.code || row.employeeCode).trim().toUpperCase();
    const structureCode = `SS-${liveCode}`.slice(0, 50);
    const structureName = `${empName} (${liveCode})`.slice(0, 255);
    let employerContribution = Math.max(0, Math.round(Number(row.employerContribution) || 0));
    // Prefer statutory auto when import did not supply employer (or row flagged auto).
    if (row.employerAuto || employerContribution <= 0) {
      employerContribution = suggestEmployerContributionFromCtc({
        grossCtc: row.monthlyCtc,
        basicPercent: EXCEL_DEFAULTS.basicPercent,
        hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
        telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
      });
    }
    // Wrong column mapped as employer (e.g. annual figure) blows Special — fall back to statutory.
    const maxEmployer = Math.max(
      0,
      Math.round(
        row.monthlyCtc *
          (1 - EXCEL_DEFAULTS.basicPercent * (1 + EXCEL_DEFAULTS.hraPercentOfBasic)),
      ),
    );
    if (employerContribution > maxEmployer) {
      const autoEr = suggestEmployerContributionFromCtc({
        grossCtc: row.monthlyCtc,
        basicPercent: EXCEL_DEFAULTS.basicPercent,
        hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
        telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
      });
      result.warnings.push(
        `Row ${row.rowNumber} (${liveCode}): employer ${employerContribution} too high for CTC ${row.monthlyCtc} — using statutory ${autoEr}`,
      );
      employerContribution = autoEr;
    }
    const split = computeCtcSplit({
      grossCtc: row.monthlyCtc,
      basicPercent: EXCEL_DEFAULTS.basicPercent,
      hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
      telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
      employerContribution,
    });
    if (!split.valid) {
      result.skipped += 1;
      result.errors.push(
        `Row ${row.rowNumber} (${liveCode}): Special allowance negative — check CTC vs employer contribution`,
      );
      onProgress?.({
        done: i + 1,
        total,
        currentCode: liveCode,
        assigned: result.assigned,
        skipped: result.skipped,
      });
      continue;
    }

    const payload: Omit<SalaryStructure, "id" | "createdAt"> & { companyId?: string } = {
      ...amountsFromSplit(split),
      // Force Excel employer column through createStructure (do not let pf overwrite it)
      employerContribution,
      grossCtc: row.monthlyCtc,
      name: structureName,
      code: structureCode,
      status: "active",
      basicPercent: EXCEL_DEFAULTS.basicPercent,
      hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
      pfPercent: EXCEL_DEFAULTS.pfPercent,
      pfWageCeiling: EXCEL_DEFAULTS.pfWageCeiling,
      pfFixedCeiling: EXCEL_DEFAULTS.pfFixedCeiling,
      edliAdminAmount: EXCEL_DEFAULTS.edliAdminAmount,
      esiPercent: EXCEL_DEFAULTS.esiPercent,
      esiMonthlyCeiling: EXCEL_DEFAULTS.esiMonthlyCeiling,
      // Structure must live on the employee's legal entity (not header company).
      companyId: emp.companyId,
    };

    let structure: SalaryStructure;
    try {
      let existing = findInList(structures, structureCode, structureName);
      // Directory is often filtered to the header company (e.g. Vyuha). CDPL rows live on
      // Digitech — load that company's structures so we update instead of duplicate-create.
      if ((!existing || !UUID_RE.test(existing.id)) && emp.companyId && UUID_RE.test(emp.companyId)) {
        const companyRows = await loadCompanyStructures(emp.companyId);
        existing = findInList(companyRows, structureCode, structureName) ?? existing;
      }
      if (existing && UUID_RE.test(existing.id)) {
        structure = await updateStructure(existing.id, payload);
        result.updatedStructures += 1;
        const idx = structures.findIndex((s) => s.id === existing!.id);
        if (idx >= 0) structures[idx] = structure;
        else structures.unshift(structure);
        if (emp.companyId) {
          const companyRows = structuresByCompany.get(emp.companyId) ?? [];
          const cIdx = companyRows.findIndex((s) => s.id === existing!.id);
          if (cIdx >= 0) companyRows[cIdx] = structure;
          else companyRows.unshift(structure);
          structuresByCompany.set(emp.companyId, companyRows);
        }
      } else if (existing && !UUID_RE.test(existing.id)) {
        // Local-only stale row — create fresh on server
        structure = await createStructure(payload);
        result.createdStructures += 1;
        structures.unshift(structure);
      } else {
        try {
          structure = await createStructure(payload);
          result.createdStructures += 1;
          structures.unshift(structure);
        } catch (createErr) {
          // Race / unique (company_id, structure_code): reload company list and update.
          const msg = createErr instanceof Error ? createErr.message : "";
          const looksDuplicate =
            /unique|duplicate|already exists|uk_pay_struct/i.test(msg) ||
            /structure_code/i.test(msg);
          if (!looksDuplicate || !emp.companyId) throw createErr;
          structuresByCompany.delete(emp.companyId);
          const companyRows = await loadCompanyStructures(emp.companyId);
          const again = findInList(companyRows, structureCode, structureName);
          if (!again || !UUID_RE.test(again.id)) throw createErr;
          structure = await updateStructure(again.id, payload);
          result.updatedStructures += 1;
          structures.unshift(structure);
        }
      }
    } catch (err) {
      result.skipped += 1;
      const raw = err instanceof Error ? err.message : "unknown error";
      const hint =
        /company scope|permission|forbidden/i.test(raw)
          ? " (switch header entity to the employee's company, or ask admin for that company scope)"
          : "";
      result.errors.push(
        `Row ${row.rowNumber} (${row.employeeCode}): structure failed — ${raw}${hint}`,
      );
      onProgress?.({
        done: i + 1,
        total,
        currentCode: row.employeeCode,
        assigned: result.assigned,
        skipped: result.skipped,
      });
      continue;
    }

    try {
      await assignEmployeeSalary({
        employeeId: emp.code || row.employeeCode,
        hrEmployeeUuid: UUID_RE.test(emp.id) ? emp.id : undefined,
        employmentId: emp.employmentId,
        employeeName: empName,
        structureId: structure.id,
        structureName: structure.name,
        effectiveDate: row.effectiveDate || today,
        monthlyCtc: row.monthlyCtc,
        annualCtc: row.monthlyCtc * 12,
        payrollGroup: "General",
        bankAccount: emp.accountNumber || emp.bankAccount || "",
        bankName: emp.bankName || "",
        taxRegime: "new",
        salaryStatus: "active",
        department: emp.department || "General",
        branchId: emp.branchId,
        departmentId: emp.departmentId,
        companyId: emp.companyId,
      });
      result.assigned += 1;
    } catch (err) {
      result.skipped += 1;
      result.errors.push(
        `Row ${row.rowNumber} (${row.employeeCode}): assign failed — ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      );
    }

    onProgress?.({
      done: i + 1,
      total,
      currentCode: row.employeeCode,
      assigned: result.assigned,
      skipped: result.skipped,
    });
  }

  appendPayrollAudit({
    action: "salary_bulk_assigned",
    detail: `assigned ${result.assigned}, structures +${result.createdStructures}/~${result.updatedStructures}, skipped ${result.skipped}`,
    actor: actor(),
  });
  return result;
}

export async function runPayroll(
  month: string,
  cutoverDay?: number,
  options?: RunPayrollOptions,
): Promise<PayrollRun> {
  if (isMonthLocked(month)) {
    throw new Error(`Payroll month ${monthLabel(month)} is locked and cannot be processed.`);
  }
  const category = options?.workforceCategory;
  const cutover = resolvePayrollCutoverForWorkforce(category, cutoverDay);
  const cycle = buildPayrollCycle(month, cutover);
  const hrAll = await loadHrMasterDirectory()
    .then((d) => d.employees ?? [])
    .catch(() => [] as HrMasterOption[]);
  const hr = filterHrByWorkforceCategory(hrAll, category);
  const salaries = filterSalariesByWorkforce(
    (await resolveEmployeeSalaries(hrAll)).filter((s) => s.salaryStatus === "active"),
    hrAll,
    category,
  );
  if (!salaries.length) {
    throw new Error(
      category
        ? `No ${workforceCategoryLabel(category).toLowerCase()} employees with assigned salary.`
        : "Assign salary before running payroll.",
    );
  }
  const attendanceLines = applyAttendanceOverrides(
    await buildAttendanceLinesForCycle(cycle, hr),
    options?.attendanceOverrides,
    category,
    hrAll,
  );

  const structures = load<SalaryStructure>(K.structures);
  const structureMap = new Map(structures.map((s) => [s.id, s]));

  let gross = 0;
  let ded = 0;
  const employees = salaries;

  for (const sal of employees) {
    const linked = findHrEmployee(hrAll, sal.employeeId);
    const att =
      findAttendanceLine(attendanceLines, sal.employeeId) ??
      (linked ? findAttendanceLine(attendanceLines, linked.id) : undefined);
    const factor = att?.attendanceFactor ?? 1;
    const st = structureMap.get(sal.structureId) ?? structures[0];
    if (st) {
      gross += structureGross(st) * factor;
      ded += structureDeductions(st) * factor;
    } else {
      gross += sal.monthlyCtc * factor;
      ded += Math.round(sal.monthlyCtc * 0.12 * factor);
    }
  }

  const catSuffix = category === "client" ? "-CL" : category === "office" ? "-OF" : "";
  const row: PayrollRun = {
    id: newUuid(),
    runCode: nextCode("run", `PAY${catSuffix}`),
    month,
    monthLabel: monthLabel(month),
    cycleStart: cycle.start,
    cycleEnd: cycle.end,
    cycleCutoverDay: cycle.cutoverDay,
    cycleLabel: cycle.label,
    workforceCategory: category,
    employeeCount: employees.length,
    grossTotal: Math.round(gross),
    deductionTotal: Math.round(ded),
    netTotal: Math.max(0, Math.round(gross - ded)),
    status: "approved",
    attendanceSynced: attendanceLines.length > 0,
    leaveSynced: attendanceLines.some((l) => l.leaveDays > 0) || Boolean(
      readJson<unknown[]>("erp_leave_audit_v1", []).length,
    ),
    otSynced: true,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  const existingSameMonth = findRunForCycle(load<PayrollRun>(K.runs), month, cycle, category);
  if (existingSameMonth) {
    row.id = existingSameMonth.id;
    row.runCode = existingSameMonth.runCode;
    row.createdAt = existingSameMonth.createdAt;
  }

  try {
    const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
    if (ctx.branchId) {
      const periods = await resourceService.list<Record<string, unknown>>("/payroll/payroll-periods");
      const periodRows = Array.isArray(periods.data) ? periods.data : [];
      // Bind to the run month — never the first open period (wrong attendance window).
      const matched =
        periodRows.find((p) => String(p.period_code ?? "").includes(month)) ||
        periodRows.find((p) => {
          const start = String(p.start_date ?? "").slice(0, 7);
          const end = String(p.end_date ?? "").slice(0, 7);
          return start === month || end === month;
        }) ||
        periodRows.find((p) =>
          ["open", "processing"].includes(String(p.status ?? "").toLowerCase()),
        );
      const periodId = String(matched?.id ?? "");
      if (periodId) {
        const reuseId = existingSameMonth && UUID_RE.test(existingSameMonth.id) ? existingSameMonth.id : "";
        let createdDoc: Record<string, unknown> | undefined;
        let runId = reuseId;
        if (!runId) {
          const created = await resourceService.create<Record<string, unknown>>("/payroll/payroll-runs", {
            branch_id: ctx.branchId,
            payroll_period_id: periodId,
            run_date: `${month}-01`,
            run_type: "regular",
            currency_code: "INR",
            status: "draft",
          });
          createdDoc = created.data;
          runId = String(created.data?.id ?? "");
        }
        if (runId) {
          const calculated = await resourceService.action<Record<string, unknown>>(
            "/payroll/payroll-runs",
            runId,
            "calculate",
            {},
          );
          row.id = runId;
          row.runCode = String(calculated.data?.document_number ?? createdDoc?.document_number ?? row.runCode);
          row.grossTotal = Number(calculated.data?.total_gross ?? row.grossTotal);
          row.deductionTotal = Number(calculated.data?.total_deduction ?? row.deductionTotal);
          row.netTotal = Number(calculated.data?.total_net ?? row.netTotal);
          row.employeeCount = Number(calculated.data?.employee_count ?? row.employeeCount);
          row.status = "processing";
          try {
            await resourceService.action("/payroll/payroll-runs", runId, "submit", {});
            await resourceService.action("/payroll/payroll-runs", runId, "approve", {});
            row.status = "approved";
          } catch {
            /* submit/approve may fail - keep processing */
          }
          try {
            const apiLines = await fetchApiRunLines(runId);
            if (apiLines.length) {
              const payLines = apiLines.map((line) => {
                const empId = String(line.employee_id ?? "");
                const sal = employees.find(
                  (s) => s.employeeId.toLowerCase() === empId.toLowerCase(),
                );
                return mapApiRunLineToEmployeeLine(line, sal);
              });
              row.employeeCount = payLines.length;
              row.grossTotal = payLines.reduce((s, l) => s + l.gross, 0);
              row.deductionTotal = payLines.reduce((s, l) => s + l.deductionTotal, 0);
              row.netTotal = payLines.reduce((s, l) => s + l.net, 0);
              replaceRunInStore(row);
              saveRunEmployeeLines(row.id, payLines);
              if (attendanceLines.length) saveRunAttendance(row.id, attendanceLines);
              appendPayrollAudit({
                action: "payroll_generated",
                detail: `${row.runCode} for ${row.cycleLabel} · net ${formatInr(row.netTotal)} · API 30-day basis`,
                actor: actor(),
              });
              return row;
            }
          } catch {
            devWarn("payroll-run-lines fetch failed; keeping API totals");
          }
        }
      }
    }
  } catch (err) {
    devWarn("runPayroll API failed; local cache kept");
  }

  const payLines = employees.map((sal) =>
    buildEmployeePayLine(sal, findAttendanceLine(attendanceLines, sal.employeeId), structures),
  );
  row.employeeCount = payLines.length;
  row.grossTotal = payLines.reduce((s, l) => s + l.gross, 0);
  row.deductionTotal = payLines.reduce((s, l) => s + l.deductionTotal, 0);
  row.netTotal = payLines.reduce((s, l) => s + l.net, 0);

  replaceRunInStore(row);
  saveRunEmployeeLines(row.id, payLines);
  if (attendanceLines.length) {
    saveRunAttendance(row.id, attendanceLines);
  }
  appendPayrollAudit({
    action: "payroll_generated",
    detail: `${row.runCode} for ${row.cycleLabel} · net ${formatInr(row.netTotal)} · attendance-based`,
    actor: actor(),
  });
  return row;
}

function emptyStructure(): SalaryStructure {
  const split = computeCtcSplit({
    grossCtc: 0,
    basicPercent: EXCEL_DEFAULTS.basicPercent,
    hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
    telephoneAllowance: 0,
    employerContribution: 0,
  });
  return {
    id: "",
    name: "",
    createdAt: "",
    status: "draft",
    ...amountsFromSplit(split),
    basicPercent: EXCEL_DEFAULTS.basicPercent,
    hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
    pfPercent: EXCEL_DEFAULTS.pfPercent,
    pfWageCeiling: EXCEL_DEFAULTS.pfWageCeiling,
    pfFixedCeiling: EXCEL_DEFAULTS.pfFixedCeiling,
    edliAdminAmount: EXCEL_DEFAULTS.edliAdminAmount,
    esiPercent: EXCEL_DEFAULTS.esiPercent,
    esiMonthlyCeiling: EXCEL_DEFAULTS.esiMonthlyCeiling,
  };
}

/** Approvals disabled — keeps legacy callers from breaking; coerces to approved. */
export function advancePayrollApproval(runId: string): PayrollRun | null {
  const all = load<PayrollRun>(K.runs);
  const idx = all.findIndex((r) => r.id === runId);
  if (idx < 0) return null;
  const cur = all[idx].status;
  if (cur === "paid" || cur === "locked" || cur === "cancelled") return all[idx];
  all[idx] = {
    ...all[idx],
    status: "approved",
    updatedAt: nowIso(),
    approvedBy: actor(),
  };
  save(K.runs, all);
  appendPayrollAudit({
    action: "payroll_approval",
    detail: `${all[idx].runCode} → approved (approvals disabled)`,
    actor: actor(),
  });
  return all[idx];
}

export function lockPayrollMonth(month: string, reason: string): MonthLock {
  const existing = load<MonthLock>(K.locks).find((l) => l.month === month && l.status === "locked");
  if (existing) return existing;
  const row: MonthLock = {
    id: newUuid(),
    month,
    monthLabel: monthLabel(month),
    reason,
    approvedBy: actor(),
    lockedAt: nowIso(),
    status: "locked",
  };
  const all = load<MonthLock>(K.locks);
  all.unshift(row);
  save(K.locks, all);

  // Mark runs as locked
  const runs = load<PayrollRun>(K.runs).map((r) =>
    r.month === month ? { ...r, status: "locked" as const, updatedAt: nowIso() } : r,
  );
  save(K.runs, runs);

  appendPayrollAudit({
    action: "month_locked",
    detail: `${row.monthLabel}: ${reason}`,
    actor: actor(),
  });
  return row;
}

export function unlockPayrollMonth(month: string, reason: string): MonthLock | null {
  if (!reason.trim()) throw new Error("Unlock reason is mandatory");
  const all = load<MonthLock>(K.locks);
  const idx = all.findIndex((l) => l.month === month && l.status === "locked");
  if (idx < 0) return null;
  all[idx] = {
    ...all[idx],
    status: "unlocked",
    unlockReason: reason,
    unlockedAt: nowIso(),
    unlockedBy: actor(),
  };
  save(K.locks, all);
  appendPayrollAudit({
    action: "month_unlocked",
    detail: `${monthLabel(month)}: ${reason}`,
    actor: actor(),
  });
  return all[idx];
}

/** Salary revisions for one employee, newest effective date first. */
export function listSalaryRevisionsForEmployee(employeeId: string): SalaryRevision[] {
  const id = (employeeId || "").trim().toLowerCase();
  if (!id) return [];
  return load<SalaryRevision>(K.revisions)
    .filter((r) => (r.employeeId || "").trim().toLowerCase() === id)
    .sort((a, b) => {
      const byDate = (b.effectiveDate || "").localeCompare(a.effectiveDate || "");
      if (byDate !== 0) return byDate;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
}

export function createRevision(
  input: Omit<SalaryRevision, "id" | "createdAt">,
): SalaryRevision {
  const month = input.effectiveDate.slice(0, 7);
  if (isMonthLocked(month)) {
    throw new Error("Cannot revise salary for a locked payroll month");
  }
  const row: SalaryRevision = { ...input, id: newUuid(), createdAt: nowIso() };
  const all = load<SalaryRevision>(K.revisions);
  all.unshift(row);
  save(K.revisions, all);

  const salaries = load<EmployeeSalary>(K.salaries);
  const sIdx = salaries.findIndex(
    (s) => s.employeeId === input.employeeId || s.employeeName === input.employeeName,
  );
  if (sIdx >= 0) {
    salaries[sIdx] = {
      ...salaries[sIdx],
      monthlyCtc: input.newSalary,
      annualCtc: input.newSalary * 12,
      effectiveDate: input.effectiveDate,
    };
    save(K.salaries, salaries);
  }

  appendPayrollAudit({
    action: "salary_revised",
    detail: `${input.employeeName}: ${formatInr(input.oldSalary)} → ${formatInr(input.newSalary)} (${input.reason})`,
    actor: actor(),
  });
  return row;
}

export async function addBonus(input: Omit<BonusRecord, "id" | "createdAt">): Promise<BonusRecord> {
  const row: BonusRecord = { ...input, id: newUuid(), createdAt: nowIso() };
  try {
    const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
    const employeeId = input.employeeId && UUID_RE.test(input.employeeId) ? input.employeeId : undefined;
    if (ctx.branchId && employeeId) {
      const periods = await resourceService.list<Record<string, unknown>>("/payroll/payroll-periods", {
        page: 1,
        page_size: 200,
      });
      const periodRows = Array.isArray(periods.data) ? periods.data : [];
      const month = input.month || nowIso().slice(0, 7);
      const matched =
        periodRows.find((p) => String(p.period_code ?? p.period_name ?? "").includes(month)) ||
        periodRows.find((p) => ["open", "processing"].includes(String(p.status ?? "").toLowerCase()));
      const periodId = String(matched?.id ?? "");
      const apiType = input.bonusType === "referral" ? "other" : input.bonusType;
      const created = await resourceService.create<Record<string, unknown>>("/payroll/bonuses", {
        branch_id: ctx.branchId,
        employee_id: employeeId,
        payroll_period_id: periodId || null,
        bonus_type: apiType,
        amount: input.amount,
        status: "draft",
      });
      const bonusId = String(created.data?.id ?? "");
      if (bonusId) {
        try {
          await resourceService.action("/payroll/bonuses", bonusId, "submit");
          await resourceService.action("/payroll/bonuses", bonusId, "approve");
        } catch {
          /* leave draft/submitted */
        }
        row.id = bonusId;
      }
    }
  } catch (err) {
    devWarn("addBonus API failed; local cache kept");
  }
  const all = load<BonusRecord>(K.bonuses);
  all.unshift(row);
  save(K.bonuses, all);
  return row;
}

export async function addPayrollAdjustment(
  input: Omit<PayrollAdjustmentRecord, "id" | "createdAt" | "status"> & {
    status?: PayrollAdjustmentRecord["status"];
  },
): Promise<PayrollAdjustmentRecord> {
  const row: PayrollAdjustmentRecord = {
    ...input,
    id: newUuid(),
    status: input.status ?? "draft",
    createdAt: nowIso(),
  };
  try {
    const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
    if (ctx.branchId && UUID_RE.test(input.employeeId)) {
      const periods = await resourceService.list<Record<string, unknown>>("/payroll/payroll-periods", {
        page: 1,
        page_size: 200,
      });
      const periodRows = Array.isArray(periods.data) ? periods.data : [];
      const month = input.month || nowIso().slice(0, 7);
      const matched =
        periodRows.find((p) => String(p.period_code ?? p.period_name ?? "").includes(month)) ||
        periodRows.find((p) => ["open", "processing"].includes(String(p.status ?? "").toLowerCase()));
      const periodId = String(matched?.id ?? "");
      if (periodId) {
        const created = await resourceService.create<Record<string, unknown>>(
          "/payroll/payroll-adjustments",
          {
            branch_id: ctx.branchId,
            employee_id: input.employeeId,
            payroll_period_id: periodId,
            adjustment_type: "earning",
            amount: input.amount,
            reason: input.kind,
            status: "draft",
          },
        );
        const adjId = String(created.data?.id ?? "");
        if (adjId) {
          try {
            await resourceService.action("/payroll/payroll-adjustments", adjId, "apply");
            row.status = "applied";
          } catch {
            row.status = "draft";
          }
          row.id = adjId;
        }
      }
    }
  } catch (err) {
    devWarn("addPayrollAdjustment API failed; local cache kept");
  }
  const all = load<PayrollAdjustmentRecord>(K.adjustments);
  all.unshift(row);
  save(K.adjustments, all);
  return row;
}

export async function addReimbursement(
  input: Omit<ReimbursementRecord, "id" | "createdAt"> & { employeeId?: string },
): Promise<ReimbursementRecord> {
  const row: ReimbursementRecord = { ...input, id: newUuid(), createdAt: nowIso() };
  const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
  const employeeId = (input as { employeeId?: string }).employeeId;
  if (ctx.branchId && employeeId && UUID_RE.test(employeeId)) {
    try {
      const typeMap: Record<string, string> = {
        Travel: "travel",
        Internet: "internet",
        Medical: "medical",
        Training: "training",
        Mobile: "mobile",
      };
      const created = await resourceService.create<Record<string, unknown>>("/payroll/reimbursements", {
        branch_id: ctx.branchId,
        employee_id: employeeId,
        reimbursement_type: typeMap[input.reimbType] || "other",
        claim_amount: input.amount,
        status: "draft",
      });
      const id = String(created.data?.id ?? "");
      if (id) {
        await resourceService.action("/payroll/reimbursements", id, "submit").catch(() => undefined);
        row.id = id;
      }
    } catch (err) {
      devWarn("addReimbursement API failed; local cache kept");
    }
  }
  const all = load<ReimbursementRecord>(K.reimbursements);
  all.unshift(row);
  save(K.reimbursements, all);
  return row;
}

export function approveReimbursement(id: string, status: ReimbursementRecord["status"]) {
  const all = load<ReimbursementRecord>(K.reimbursements);
  const idx = all.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  all[idx] = { ...all[idx], status };
  save(K.reimbursements, all);
  if (UUID_RE.test(id) && status === "approved") {
    void resourceService.action("/payroll/reimbursements", id, "approve").catch(() => undefined);
  }
  return all[idx];
}

export async function addLoan(
  input: Omit<LoanRecord, "id" | "createdAt"> & { employeeId?: string },
): Promise<LoanRecord> {
  const row: LoanRecord = { ...input, id: newUuid(), createdAt: nowIso() };
  const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
  const employeeId = (input as { employeeId?: string }).employeeId;
  if (ctx.branchId && employeeId && UUID_RE.test(employeeId)) {
    try {
      const created = await resourceService.create<Record<string, unknown>>("/payroll/loans", {
        branch_id: ctx.branchId,
        employee_id: employeeId,
        loan_type: "personal",
        principal_amount: input.loanAmount,
        emi_amount: input.recoveryPerMonth,
        interest_rate: 0,
        installment_count: input.installments,
        start_date: new Date().toISOString().slice(0, 10),
        outstanding_amount: input.remainingBalance || input.loanAmount,
        status: "draft",
      });
      const id = String(created.data?.id ?? "");
      if (id) {
        await resourceService.action("/payroll/loans", id, "submit").catch(() => undefined);
        row.id = id;
      }
    } catch (err) {
      devWarn("addLoan API failed; local cache kept");
    }
  }
  const all = load<LoanRecord>(K.loans);
  all.unshift(row);
  save(K.loans, all);
  return row;
}

function mapApiPayslipToRecord(p: Record<string, unknown>, run: PayrollRun): PayslipRecord {
  const ym = run.month.slice(0, 7);
  const slip = payslipRecordFromApi(p, ym);
  // Run pay-month wins — do not keep a Jul tag from cycle period.start.
  return {
    ...slip,
    runId: slip.runId || run.id,
    month: ym,
    monthLabel: monthLabel(ym),
  };
}

/** Fix slips wrongly tagged with cycle start month (Jul for an Aug 21→20 run). */
function repairPayslipPayMonth(slip: PayslipRecord): PayslipRecord {
  const startYm = String(slip.periodStart || "").slice(0, 7);
  const endYm = String(slip.periodEnd || "").slice(0, 7);
  if (
    /^\d{4}-\d{2}$/.test(startYm) &&
    /^\d{4}-\d{2}$/.test(endYm) &&
    startYm !== endYm &&
    slip.month.slice(0, 7) === startYm
  ) {
    return { ...slip, month: endYm, monthLabel: monthLabel(endYm) };
  }
  return slip;
}

export async function generatePayslips(runId: string): Promise<PayslipRecord[]> {
  const runs = load<PayrollRun>(K.runs);
  const run = runs.find((r) => r.id === runId);
  if (!run) throw new Error("Payroll run not found");

  // Prefer API for UUID runs so every calculated run-line (e.g. Navin) gets a slip.
  // Local-only lines were a partial cache and wiped the August list down to 3 people.
  if (UUID_RE.test(runId)) {
    try {
      const gen = await resourceService.action<Record<string, unknown>[]>(
        "/payroll/payroll-runs",
        runId,
        "generate-payslips",
        { issue: true },
      );
      const rows = Array.isArray(gen.data) ? gen.data : [];
      if (rows.length) {
        const slips = rows.map((p) => mapApiPayslipToRecord(p, run));
        persistPayslipsForRun(run, slips);
        appendPayrollAudit({
          action: "payslips_generated",
          detail: `${slips.length} payslips (API) for ${run.monthLabel}`,
          actor: actor(),
        });
        return slips;
      }
    } catch (err) {
      devWarn("generate-payslips API failed; falling back");
    }

    try {
      const ctx = readJson<{ branchId?: string }>(PAY_CTX_KEY, {});
      if (ctx.branchId && UUID_RE.test(ctx.branchId)) {
        const runRes = await resourceService.get<Record<string, unknown>>("/payroll/payroll-runs", runId);
        const periodId = String(runRes.data?.payroll_period_id ?? "");
        const linesRes = await resourceService.list<Record<string, unknown>>("/payroll/payroll-run-lines", {
          page: 1,
          page_size: 200,
        });
        const lineRows = Array.isArray(linesRes.data) ? linesRes.data : [];
        const lines = lineRows.filter((l) => String(l.payroll_run_id ?? "") === runId);
        const slips: PayslipRecord[] = [];
        for (const line of lines) {
          const lineId = String(line.id ?? "");
          const employeeId = String(line.employee_id ?? "");
          const gross = Number(line.gross_earnings ?? 0);
          const deductions = Number(line.total_deductions ?? 0);
          const net = Number(line.net_pay ?? Math.max(0, gross - deductions));
          if (!lineId || !employeeId || !periodId) continue;
          const breakdown = (line.component_breakdown_json as Record<string, unknown> | null) ?? {};
          const created = await resourceService.create<Record<string, unknown>>("/payroll/payslips", {
            branch_id: ctx.branchId,
            payroll_run_id: runId,
            payroll_run_line_id: lineId,
            employee_id: employeeId,
            payroll_period_id: periodId,
            gross_salary: gross,
            total_deductions: deductions,
            net_salary: net,
            payslip_json: breakdown,
            status: "generated",
          });
          const slipId = String(created.data?.id ?? "");
          if (slipId) {
            try {
              await resourceService.action("/payroll/payslips", slipId, "issue");
            } catch {
              /* issue optional */
            }
          }
          const day = (line.day_summary_json as Record<string, unknown> | null) ?? {};
          const counts = (day.counts as Record<string, unknown> | null) ?? {};
          const saved = (created.data ?? {}) as Record<string, unknown>;
          slips.push(
            mapApiPayslipToRecord(
              {
                ...saved,
                id: slipId || saved.id,
                payroll_run_id: runId,
                employee_id: employeeId,
                gross_salary: gross,
                total_deductions: deductions,
                net_salary: net,
                payslip_json: {
                  ...breakdown,
                  attendance: {
                    period_days: line.period_days,
                    paid_days: line.paid_days,
                    payable_days: line.paid_days,
                    lop_days: line.lop_days,
                    leave_days: line.leave_days,
                    present: counts.present,
                    paid_leave: counts.paid_leave ?? line.leave_days,
                    unpaid_leave: counts.unpaid_leave,
                    scheduled_working: counts.scheduled_working,
                    late_count: counts.late,
                    week_off: counts.week_off,
                    holiday: counts.holiday,
                  },
                  summary: {
                    gross,
                    total_deductions: deductions,
                    net_pay: net,
                    employer_contribution: line.employer_contribution,
                  },
                },
              },
              run,
            ),
          );
        }
        if (slips.length) {
          persistPayslipsForRun(run, slips);
          appendPayrollAudit({
            action: "payslips_generated",
            detail: `${slips.length} payslips (API) for ${run.monthLabel}`,
            actor: actor(),
          });
          return slips;
        }
      }
    } catch (err) {
      devWarn("generatePayslips API failed; using local generation");
    }
  }

  const fromRun = listPayrollRunEmployeeLines(runId);
  let slips = fromRun.length ? payslipsFromRunLines(run, fromRun) : [];

  if (!slips.length) {
    const salaries = load<EmployeeSalary>(K.salaries);
    const structures = load<SalaryStructure>(K.structures);
    const structureMap = new Map(structures.map((s) => [s.id, s]));
    const employees = salaries.filter((s) => s.salaryStatus === "active");
    slips = employees.map((sal) => {
      const att =
        getPayrollRunAttendance(runId).find(
          (l) => l.employeeId.toLowerCase() === sal.employeeId.toLowerCase(),
        ) ?? null;
      const periodDays = att?.periodDays && att.periodDays > 0 ? att.periodDays : SALARY_DAY_BASIS;
      const payableDays =
        att?.payableDays != null && Number.isFinite(att.payableDays)
          ? att.payableDays
          : Math.max(0, periodDays - (att?.lopDays ?? att?.absentDays ?? 0));
      const factor = periodDays > 0 ? Math.min(1, Math.max(0, payableDays / periodDays)) : 1;
      const st = structureMap.get(sal.structureId) ?? structures[0];
      const earnings = st
        ? [
            { label: "Basic", amount: st.basic },
            { label: "HRA", amount: st.hra },
            { label: "Special Allowance", amount: st.specialAllowance },
            { label: "Medical", amount: st.medicalAllowance },
            { label: "Travel", amount: st.travelAllowance },
            { label: "Internet", amount: st.internetAllowance },
            { label: "Other Earnings", amount: st.otherEarnings + st.bonus + st.incentives + st.overtime + st.arrears + st.reimbursement + st.foodAllowance },
          ].filter((e) => e.amount > 0)
        : [{ label: "CTC / Gross", amount: sal.monthlyCtc }];
      const deductions = st
        ? [
            { label: "ESI", amount: st.esi },
            { label: "Professional Tax", amount: st.professionalTax },
            { label: "TDS", amount: st.tds },
            { label: "Loan Recovery", amount: st.loanRecovery },
            { label: "Advance Recovery", amount: st.advanceRecovery },
            { label: "Insurance", amount: st.insurance },
            { label: "Other Deductions", amount: st.otherDeductions },
          ].filter((d) => d.amount > 0)
        : [];
      const scaledEarnings = earnings.map((e) => ({
        ...e,
        amount: Math.round(money2(e.amount * factor)),
      }));
      const gross = scaledEarnings.reduce((s, e) => s + e.amount, 0);
      const cycle = run.cycleStart && run.cycleEnd
        ? { start: run.cycleStart, end: run.cycleEnd }
        : null;
      const statutoryRows = statutoryDeductionRows(
        st,
        { periodDays, payableDays, attendanceFactor: factor, earnings: scaledEarnings },
        cycle,
      );
      const scaledDeductions = [
        ...statutoryRows,
        ...deductions
          .filter((d) => d.label.toLowerCase() !== "esi")
          .map((d) => ({
            ...d,
            amount: scalePayAmount(d.label, d.amount, factor),
          })),
      ];
      const totalDeductions = scaledDeductions.reduce((s, d) => s + d.amount, 0);
      return {
        id: newUuid(),
        payslipCode: nextCode("slip", "PSL"),
        runId,
        employeeId: sal.employeeId,
        employeeName: sal.employeeName,
        month: run.month.slice(0, 7),
        monthLabel: monthLabel(run.month),
        department: sal.department,
        bankAccount: sal.bankAccount,
        presentDays: att?.presentDays ?? 0,
        leaveDays: att?.leaveDays ?? 0,
        unpaidLeaveDays: att?.absentDays ?? att?.lopDays ?? 0,
        lateCount: 0,
        payableDays: att?.payableDays,
        periodDays: att?.periodDays,
        lopDays: att?.lopDays ?? att?.absentDays ?? 0,
        earnings: scaledEarnings,
        deductions: scaledDeductions,
        gross,
        totalDeductions,
        net: Math.max(0, gross - totalDeductions),
        taxRegime: sal.taxRegime,
        generatedAt: nowIso(),
      };
    });
  }

  if (!slips.length) {
    throw new Error("No employees on this payroll run. Run payroll for the month first.");
  }

  persistPayslipsForRun(run, slips);
  appendPayrollAudit({
    action: "payslips_generated",
    detail: `${slips.length} payslips for ${monthLabel(run.month)}`,
    actor: actor(),
  });
  return slips;
}

export function exportPayslipText(slip: PayslipRecord): string {
  if (slip.exportText?.trim()) {
    return slip.exportText;
  }
  const lines = [
    "========================================",
    "           EMPLOYEE PAYSLIP",
    "========================================",
    `Payslip: ${slip.payslipCode}`,
    `Period:  ${slip.monthLabel}`,
    `Employee: ${slip.employeeName} (${slip.employeeId})`,
    `Department: ${slip.department}`,
    `Bank: ${slip.bankAccount}`,
    `Attendance: Present ${slip.presentDays} · Leave ${slip.leaveDays}`,
    `Tax Regime: ${slip.taxRegime}`,
    "----------------------------------------",
    "EARNINGS",
    ...slip.earnings.map((e) => `  ${e.label.padEnd(24)} ${formatInr(e.amount)}`),
    `  ${"Gross".padEnd(24)} ${formatInr(slip.gross)}`,
    "----------------------------------------",
    "DEDUCTIONS",
    ...slip.deductions.map((d) => `  ${d.label.padEnd(24)} ${formatInr(d.amount)}`),
    `  ${"Total Deductions".padEnd(24)} ${formatInr(slip.totalDeductions)}`,
    "----------------------------------------",
    `NET SALARY                ${formatInr(slip.net)}`,
    "----------------------------------------",
    "Digital Signature: ________________",
    `Generated: ${new Date(slip.generatedAt).toLocaleString()}`,
    "========================================",
  ];
  return lines.join("\n");
}

export async function fetchPayrollRunBankExportCsv(runId: string): Promise<string> {
  if (!UUID_RE.test(runId)) {
    throw new Error("This payroll run isn't ready for bank export yet. Run payroll again, then export.");
  }
  const res = await apiClient<{ csv: string }>(`/payroll/payroll-runs/${runId}/bank-export`, {
    method: "GET",
  });
  const csv = res.data?.csv;
  if (!csv) {
    throw new Error("Bank file came back empty. Check the run has employees, then retry.");
  }
  return csv;
}

export function downloadTextFile(filename: string, content: string, mime = "text/plain") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  appendPayrollAudit({
    action: "payslip_downloaded",
    detail: filename,
    actor: actor(),
  });
}

export function exportRunsCsv(runs: PayrollRun[]): string {
  const h = ["Run", "Month", "Employees", "Gross", "Deductions", "Net", "Status"];
  const lines = runs.map((r) =>
    [r.runCode, r.monthLabel, r.employeeCount, r.grossTotal, r.deductionTotal, r.netTotal, r.status]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(","),
  );
  return [h.join(","), ...lines].join("\n");
}

export function uniqueRunsByMonth(runs: PayrollRun[]): PayrollRun[] {
  const rank = (status: string) => {
    const s = status.toLowerCase();
    if (s === "locked" || s === "paid" || s === "posted") return 5;
    if (s === "approved") return 4;
    if (s === "pending_hr" || s === "pending_finance" || s === "processing" || s === "calculated") return 3;
    if (s === "draft") return 1;
    return 2;
  };
  const byMonth = new Map<string, PayrollRun>();
  for (const run of runs) {
    const key = payrollRunGroupKey(run);
    const prev = byMonth.get(key);
    if (!prev) {
      byMonth.set(key, run);
      continue;
    }
    const betterStatus = rank(run.status) > rank(prev.status);
    const sameStatus = rank(run.status) === rank(prev.status);
    const newer = (run.updatedAt || run.createdAt || "") >= (prev.updatedAt || prev.createdAt || "");
    const apiPreferred = UUID_RE.test(run.id) && !UUID_RE.test(prev.id);
    if (betterStatus || (sameStatus && (apiPreferred || newer))) {
      byMonth.set(key, run);
    }
  }
  return [...byMonth.values()].sort((a, b) =>
    (b.cycleStart || b.month).localeCompare(a.cycleStart || a.month),
  );
}

export function filterRuns(runs: PayrollRun[], f: PayrollFilters) {
  const q = f.query.trim().toLowerCase();
  return uniqueRunsByMonth(
    runs.filter((r) => {
    const locked = isMonthLocked(r.month) || r.status === "locked";
    if (f.status === "locked" && !locked) return false;
    if (f.status === "unlocked" && locked) return false;
    if (f.status === "run" && locked) return false;
    if (f.month === "custom") {
      if (f.customMonth && r.month !== f.customMonth) return false;
    } else if (f.month === "range") {
      const from = f.dateFrom;
      const to = f.dateTo;
      if (from && (r.cycleEnd || r.month) < from) return false;
      if (to && (r.cycleStart || r.month) > to) return false;
    } else if (f.month !== "all" && r.month !== f.month) {
      return false;
    }
    if (!q) return true;
    return [r.runCode, r.monthLabel, r.cycleLabel, r.status].join(" ").toLowerCase().includes(q);
    }),
  );
}

/**
 * Legacy CSV import for salary structures.
 * Prefer Assign salary → Upload Excel for employee_code + monthly_ctc + employer_contribution
 * (that path creates structures AND assigns them).
 */
export function importStructuresCsv(text: string): number {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return 0;

  const headerCells = lines[0].split(",").map((c) => c.replace(/^"|"$/g, "").trim().toLowerCase());
  const isAssignFormat =
    headerCells.some((h) => /employee[_\s]?code|emp[_\s]?code/.test(h)) &&
    headerCells.some((h) => /monthly[_\s]?ctc|gross[_\s]?ctc|ctc/.test(h));

  // Assign-format sheets must not go through this path (employer was hard-coded to 1800).
  if (isAssignFormat) {
    throw new Error(
      "This file looks like an employee salary sheet (employee_code, monthly_ctc, employer_contribution). Use Payroll → Assign salary → Upload Excel so employer contribution is applied and salaries are assigned by employee code.",
    );
  }

  const nameIdx = headerCells.findIndex((h) => h === "name" || h === "structure" || h === "structure_name");
  const grossIdx = headerCells.findIndex((h) =>
    /gross|monthly_ctc|ctc/.test(h),
  );
  const erIdx = headerCells.findIndex((h) => /employer/.test(h));
  const hasHeader = nameIdx >= 0 || grossIdx >= 0;
  const dataLines = hasHeader ? lines.slice(1) : lines;
  let n = 0;
  for (const line of dataLines) {
    const cells = line.split(",").map((c) => c.replace(/^"|"$/g, "").trim());
    const name = (hasHeader && nameIdx >= 0 ? cells[nameIdx] : cells[0]) || "";
    if (!name) continue;
    const grossRaw = hasHeader && grossIdx >= 0 ? cells[grossIdx] : cells[1];
    const erRaw = hasHeader && erIdx >= 0 ? cells[erIdx] : cells[2];
    const grossCtc = Number(String(grossRaw ?? "").replace(/[,₹\s]/g, "")) || 18000;
    const employerContribution = Number.isFinite(Number(String(erRaw ?? "").replace(/[,₹\s]/g, "")))
      ? Math.round(Number(String(erRaw ?? "").replace(/[,₹\s]/g, "")))
      : EXCEL_DEFAULTS.employerContribution;
    void createStructure({
      ...amountsFromSplit(
        computeCtcSplit({
          grossCtc,
          basicPercent: EXCEL_DEFAULTS.basicPercent,
          hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
          telephoneAllowance: EXCEL_DEFAULTS.telephoneAllowance,
          employerContribution,
        }),
      ),
      name,
      status: "active",
      basicPercent: EXCEL_DEFAULTS.basicPercent,
      hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
      pfPercent: EXCEL_DEFAULTS.pfPercent,
      pfWageCeiling: EXCEL_DEFAULTS.pfWageCeiling,
      pfFixedCeiling: EXCEL_DEFAULTS.pfFixedCeiling,
      edliAdminAmount: EXCEL_DEFAULTS.edliAdminAmount,
      esiPercent: EXCEL_DEFAULTS.esiPercent,
      esiMonthlyCeiling: EXCEL_DEFAULTS.esiMonthlyCeiling,
    });
    n += 1;
  }
  return n;
}

export type PayslipSendStatus =
  | "not_sent"
  | "queued"
  | "sending"
  | "sent"
  | "failed"
  | "skipped";

export type PayslipSendRow = {
  payslipId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  companyId: string;
  entityName: string;
  email: string | null;
  status: PayslipSendStatus;
  lastError: string | null;
  sentAt: string | null;
};

export type PayslipSendBatch = {
  id: string;
  month: string;
  entityScope: string;
  companyId: string | null;
  status: string;
  totalCount: number;
  queuedCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
};

export type PayslipSendMonthStatus = {
  month: string;
  companyId: string | null;
  counts: {
    not_sent: number;
    queued: number;
    sending: number;
    sent: number;
    failed: number;
    skipped: number;
    total: number;
  };
  activeBatch: PayslipSendBatch | null;
  latestBatch: PayslipSendBatch | null;
  rows: PayslipSendRow[];
};

function sendBatchFromApi(row: Record<string, unknown> | null | undefined): PayslipSendBatch | null {
  if (!row || typeof row !== "object") return null;
  return {
    id: String(row.id ?? ""),
    month: String(row.month ?? ""),
    entityScope: String(row.entity_scope ?? ""),
    companyId: row.company_id ? String(row.company_id) : null,
    status: String(row.status ?? ""),
    totalCount: Number(row.total_count ?? 0),
    queuedCount: Number(row.queued_count ?? 0),
    sentCount: Number(row.sent_count ?? 0),
    failedCount: Number(row.failed_count ?? 0),
    skippedCount: Number(row.skipped_count ?? 0),
  };
}

export async function loadPayslipSendStatus(
  month: string,
  companyId?: string,
): Promise<PayslipSendMonthStatus> {
  const res = await resourceService.list<Record<string, unknown>>("/payroll/payslips/send-status", {
    month: month.slice(0, 7),
    company_id: companyId && UUID_RE.test(companyId) ? companyId : undefined,
  });
  const data = (res.data ?? {}) as Record<string, unknown>;
  const counts = (data.counts as Record<string, unknown> | null) ?? {};
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return {
    month: String(data.month ?? month.slice(0, 7)),
    companyId: data.company_id ? String(data.company_id) : null,
    counts: {
      not_sent: Number(counts.not_sent ?? 0),
      queued: Number(counts.queued ?? 0),
      sending: Number(counts.sending ?? 0),
      sent: Number(counts.sent ?? 0),
      failed: Number(counts.failed ?? 0),
      skipped: Number(counts.skipped ?? 0),
      total: Number(counts.total ?? 0),
    },
    activeBatch: sendBatchFromApi(data.active_batch as Record<string, unknown> | null),
    latestBatch: sendBatchFromApi(data.latest_batch as Record<string, unknown> | null),
    rows: rows.map((entry) => {
      const row = entry as Record<string, unknown>;
      return {
        payslipId: String(row.payslip_id ?? ""),
        employeeId: String(row.employee_id ?? ""),
        employeeCode: String(row.employee_code ?? ""),
        employeeName: String(row.employee_name ?? ""),
        companyId: String(row.company_id ?? ""),
        entityName: String(row.entity_name ?? ""),
        email: row.email ? String(row.email) : null,
        status: String(row.status ?? "not_sent") as PayslipSendStatus,
        lastError: row.last_error ? String(row.last_error) : null,
        sentAt: row.sent_at ? String(row.sent_at) : null,
      };
    }),
  };
}

export async function queuePayslipSend(input: {
  month: string;
  companyId?: string;
  resend?: boolean;
}): Promise<PayslipSendBatch> {
  const res = await resourceService.create<Record<string, unknown>>("/payroll/payslips/send-batches", {
    month: input.month.slice(0, 7),
    company_id: input.companyId && UUID_RE.test(input.companyId) ? input.companyId : null,
    resend: Boolean(input.resend),
  });
  const batch = sendBatchFromApi((res.data ?? {}) as Record<string, unknown>);
  if (!batch?.id) throw new Error("Send queue did not start");
  return batch;
}

export async function retryFailedPayslipSend(input: {
  month: string;
  companyId?: string;
}): Promise<PayslipSendBatch> {
  const res = await resourceService.create<Record<string, unknown>>(
    "/payroll/payslips/send-batches/retry",
    {
      month: input.month.slice(0, 7),
      company_id: input.companyId && UUID_RE.test(input.companyId) ? input.companyId : null,
    },
  );
  const batch = sendBatchFromApi((res.data ?? {}) as Record<string, unknown>);
  if (!batch?.id) throw new Error("Retry queue did not start");
  return batch;
}
