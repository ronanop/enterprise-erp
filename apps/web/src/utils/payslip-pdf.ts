import { jsPDF } from "jspdf";

import { loadPdfImageDataUrl } from "@/utils/pdf-letterhead";

import type { HrMasterOption } from "@/services/hr-master-connector";
import type { EmployeeRecord } from "@/types/employee-management";
import type { PayslipRecord, TaxRegime } from "@/types/payroll-management";
import { getStoredOrgContext } from "@/lib/org-context-storage";
import { maskAccount } from "@/lib/pii-mask";
import {
  calculateEsi,
  calculatePf,
  computeCodeWagesSec288,
  PF_CEILING_NEW,
  PF_CEILING_OLD,
} from "@/lib/payroll-statutory";

/** YTD / line matcher: include renamed slip label "Tax". */
const TDS_LABEL_RE = /tds|income tax|^tax$/i;

/** Distribute `total` rupees across `n` months so the schedule sums exactly to `total`. */
export function distributeExactRupees(total: number, n: number): number[] {
  const amount = Math.max(0, Math.round(total));
  const count = Math.max(0, Math.floor(n));
  if (count <= 0) return [];
  const base = Math.floor(amount / count);
  const extra = amount - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

function statutoryEePfCap(monthKey: string): number {
  return (monthKey >= "2026-09" ? PF_CEILING_NEW : PF_CEILING_OLD) * 0.12;
}

function masterFieldOrMissing(value: string): string {
  const text = clean(value);
  return text || "Missing — update HR master";
}
import {
  oldRegimeTaxOnTaxable,
  roundUpRupee,
  tdsForTheMonth,
  tdsForTheYear,
} from "@/lib/salary-structure-excel";
import { amountInIndianWords, dash, formatInrPdf } from "@/utils/purchase-order-amount-words";
import {
  buildPayrollCycle,
  countWeekdaysInRange,
  readPayrollCutoverDay,
} from "@/lib/payroll-cycle";
import {
  fullMonthRecurringEarnings,
  looksFullMonthStructure,
  payslipProrationParts,
  reconcilePayslipProration,
} from "@/utils/payslip-proration";

export type PayslipCompany = {
  id: string;
  legalName: string;
  companyName: string;
  pan: string;
  tan: string;
  logoUrl: string;
  addressLines: string[];
  fiscalStartMonth: number;
};

export type PayslipPdfContext = {
  employeeCode: string;
  department: string;
  designation: string;
  location: string;
  joiningDate: string;
  employmentType: string;
  pan: string;
  uan: string;
  /** Masked account number only. */
  bankAccountNumber: string;
  bankName: string;
  ifsc: string;
  lateCount: string;
  paymentStatus: string;
  /** Optional salary structure — used to repair full-month earnings when LOP reduced pay days. */
  structureParts?: {
    basic?: number;
    hra?: number;
    specialAllowance?: number;
    telephoneAllowance?: number;
  } | null;
  entityName: string;
  entityAddress: string[];
  entityPan: string;
  entityTan: string;
  logoUrl: string;
  /** Full financial year range (April–March). */
  yearLabel: string;
  /** Projection range: joining month (when mid-FY) through FY end. */
  projectionLabel: string;
  /** Joining through the payslip month — used for Year To Date. */
  ytdLabel: string;
  /** Eligible months (joining→current) with no payslip at all; counted in projection. */
  missingMonths: number;
  ytdEarnings: number | null;
  ytdDeductions: number | null;
  ytdNet: number | null;
  ytdTds: number | null;
  /**
   * Reconstructed YTD TDS when Deduction (B) had no Tax line.
   * Projection/audit only — not cash TDS deposited (Form 26AS/24Q).
   */
  ytdTdsEstimated: number | null;
  ytdPf: number | null;
  ytdProfessionalTax: number | null;
  ytdLop: number | null;
  ytdMonths: number;
  /** false when YTD was rebuilt client-side (API summary absent / shorter than local pool). */
  ytdFromApi?: boolean;
  /**
   * Effective Tax for THIS slip month (labeled, residual, or chronologically
   * reconstructed). Used when Deduction (B) has no Tax line yet so YTD prior
   * math does not double-count or understate Balance TDS.
   */
  effectiveMonthTds?: number | null;
  monthsLeft: number;
  nextMonths: string[];
  /** Resolved from employee salary / slip; used when slip.taxRegime is missing. */
  taxRegime: TaxRegime;
};

const EMPLOYMENT_LABELS: Record<string, string> = {
  permanent: "Permanent",
  contract: "Contract",
  intern: "Intern",
  consultant: "Consultant",
  full_time: "Full time",
};

function clean(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text || text === "—" || text === "-") return "";
  return text;
}

/** First letter of each word capital (e.g. "employee name" → "Employee Name"). */
export function capitalizeWords(value: string): string {
  const text = String(value ?? "").trim();
  if (!text) return text;
  return text.replace(/(^|[\s\-_/.(])([a-z])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
}

function formatJoin(iso: string): string {
  if (!iso) return "";
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function monthKey(slip: PayslipRecord): string {
  return String(slip.month || "").slice(0, 7);
}

function fyStartKey(month: string, fiscalStart: number): string {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  if (!year || !mon) return "";
  const startYear = mon >= fiscalStart ? year : year - 1;
  return `${startYear}-${String(fiscalStart).padStart(2, "0")}`;
}

function monthsLeftInFy(month: string, fiscalStart: number): number {
  const mon = Number(month.slice(5, 7));
  if (!mon) return 0;
  const end = fiscalStart === 1 ? 12 : fiscalStart - 1;
  if (mon === end) return 0;
  if (mon < end) return end - mon;
  return 12 - mon + end;
}

/** Next Months TDS table shows at most the next 3 pay months (not full FY remainder). */
export const NEXT_MONTHS_TDS_CAP = 3;

function capNextMonths(months: string[]): string[] {
  return months.filter(Boolean).slice(0, NEXT_MONTHS_TDS_CAP);
}

function monthName(key: string): string {
  const date = new Date(`${key}-01T00:00:00`);
  if (Number.isNaN(date.getTime())) return key;
  return date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

function addMonths(key: string, count: number): string {
  const date = new Date(`${key}-01T00:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  date.setMonth(date.getMonth() + count);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function paymentLabel(status?: string): string {
  const key = (status ?? "").trim().toLowerCase();
  if (key === "paid") return "Paid";
  if (key === "processing") return "Processing";
  if (key === "failed") return "Failed";
  if (key === "unpaid" || key === "pending") return "Pending";
  if (!key) return "";
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function lineAmount(slip: PayslipRecord, pattern: RegExp, exclude?: RegExp): number | null {
  const hits = slip.deductions.filter((row) => {
    const label = row.label.toLowerCase();
    return pattern.test(label) && !(exclude && exclude.test(label));
  });
  if (!hits.length) return null;
  return hits.reduce((sum, row) => sum + row.amount, 0);
}

/** Non-tax employee deduction total (excludes employer + Tax/TDS labels). */
function nonTaxEmployeeDeductionTotal(slip: PayslipRecord): number {
  return slip.deductions
    .filter((row) => {
      const label = row.label.toLowerCase();
      if (TDS_LABEL_RE.test(label)) return false;
      if (label.includes("employer") || /edli|pf admin|other\s*\/?\s*allowance/.test(label)) {
        return false;
      }
      return row.amount > 0;
    })
    .reduce((sum, row) => sum + row.amount, 0);
}

/**
 * Month Tax/TDS for YTD: prefer labeled Tax/TDS/Income Tax rows; else residual in
 * total_deductions after non-tax EE lines (covers slips that folded Tax into net
 * without a durable label, so Dec YTD is not just the current month).
 */
function slipMonthTds(slip: PayslipRecord): number {
  const labeled = lineAmount(slip, TDS_LABEL_RE);
  if (labeled != null && labeled > 0) return Math.round(labeled);
  const nonTax = nonTaxEmployeeDeductionTotal(slip);
  const total = Math.round(Number(slip.totalDeductions ?? 0));
  const residual = Math.round(total - nonTax);
  if (residual >= 100 && total > nonTax) return residual;
  // Last resort: gross − net − non-tax EE (when total_deductions omitted Tax).
  const fromNet = Math.round(Number(slip.gross ?? 0) - Number(slip.net ?? 0) - nonTax);
  return fromNet >= 100 ? fromNet : 0;
}

/**
 * When payroll omitted Tax from stored slip JSON (PDF injects it at display time),
 * reconstruct each pool month's TDS chronologically so YTD is cumulative — not
 * current-month-only. Returns cumulative TDS and how much Tax was missing from
 * stored EE deduction lines (folded into YTD deductions / net).
 */
export function reconstructPoolYtdTds(
  pool: PayslipRecord[],
  opts: {
    fiscalStart: number;
    estimatedAnnualTax: number;
    recurringEarnings: number;
    /** Current slip month — its missing Tax stays out of YTD deductions base (folded at view). */
    currentMonth?: string;
  },
): {
  ytdTds: number;
  /** Tax missing from prior months' stored EE lines (fold into ctx.ytdDeductions). */
  missingTaxPrior: number;
  tdsByMonth: Map<string, number>;
} {
  let running = 0;
  let missingTaxPrior = 0;
  const tdsByMonth = new Map<string, number>();
  const annual = Math.max(0, Math.round(opts.estimatedAnnualTax));
  const recurring = Math.max(0, Math.round(opts.recurringEarnings));
  const current = (opts.currentMonth || "").slice(0, 7);
  for (const row of pool) {
    const key = monthKey(row);
    const lineTds = Math.round(lineAmount(row, TDS_LABEL_RE) ?? 0);
    let monthTds = slipMonthTds(row);
    if (monthTds <= 0) {
      const remAfter = key ? monthsLeftInFy(key, opts.fiscalStart) : 0;
      const pf = lineAmount(row, /provident|\bpf\b/, /employer/) ?? 0;
      const pt = lineAmount(row, /professional tax/) ?? 0;
      monthTds = monthlyTdsByIncomeShare({
        balanceTax: Math.max(0, annual - running),
        currentMonthGross: Number(row.gross ?? 0),
        futureGrossPool: recurring * remAfter,
        mandatoryDeductions: pf + pt,
        isLastMonth: remAfter === 0,
      });
    }
    monthTds = Math.max(0, Math.round(monthTds));
    if (key) tdsByMonth.set(key, monthTds);
    // Prior months only — current month Tax is folded in buildPayslipView / projection.
    if (lineTds <= 0 && monthTds > 0 && key && key !== current) {
      missingTaxPrior += monthTds;
    }
    running += monthTds;
  }
  return { ytdTds: running, missingTaxPrior, tdsByMonth };
}

/** Persist display Tax onto a slip record so the next YTD pool sees a labeled line. */
export function withPersistedMonthTax(slip: PayslipRecord, monthTds: number): PayslipRecord {
  const amount = Math.max(0, Math.round(monthTds));
  if (amount <= 0) return slip;
  if (slip.deductions.some((row) => TDS_LABEL_RE.test(row.label))) return slip;
  const deductions = [...slip.deductions, { label: "Tax", amount }];
  const nonTax = nonTaxEmployeeDeductionTotal(slip);
  const totalDeductions = Math.max(
    Math.round(Number(slip.totalDeductions ?? 0)),
    nonTax + amount,
  );
  const net = Math.max(0, Math.round(Number(slip.gross ?? 0) - totalDeductions));
  return { ...slip, deductions, totalDeductions, net };
}

export function payslipCompanyFromApi(row: Record<string, unknown>): PayslipCompany {
  const address = [
    clean(row.address_line1),
    clean(row.address_line2),
    [clean(row.city), clean(row.state_name), clean(row.postal_code)].filter(Boolean).join(", "),
  ].filter(Boolean);
  const start = Number(row.fiscal_year_start_month ?? 4);
  return {
    id: String(row.id ?? ""),
    legalName: clean(row.legal_name),
    companyName: clean(row.company_name),
    pan: clean(row.tax_number),
    tan: clean(row.tan_number),
    logoUrl: clean(row.logo_url),
    addressLines: address,
    fiscalStartMonth: start >= 1 && start <= 12 ? start : 4,
  };
}

function isProcessedPayslip(row: PayslipRecord): boolean {
  const status = (row.status ?? "generated").trim().toLowerCase();
  // Include slips without status (legacy / local) as processed; exclude void/draft/cancelled.
  if (!status) return true;
  return status === "generated" || status === "issued";
}

function joiningMonthKey(iso: string): string {
  const raw = clean(iso).slice(0, 10);
  if (!raw || raw.length < 7) return "";
  return raw.slice(0, 7);
}

/** Employee deductions for YTD: EE lines + derived LOP; never employer contributions. */
function ytdEmployeeDeductions(
  row: PayslipRecord,
  structure?: PayslipPdfContext["structureParts"],
): number {
  const figures = payslipFigures(row, structure);
  return figures.deductions
    .filter((line) => !isEmployerLabel(line.label))
    .reduce((sum, line) => sum + line.monthly, 0);
}

function dedupeYtdPool(rows: PayslipRecord[]): PayslipRecord[] {
  const byMonth = new Map<string, PayslipRecord>();
  for (const row of rows) {
    const key = monthKey(row);
    if (!key) continue;
    const prev = byMonth.get(key);
    if (!prev) {
      byMonth.set(key, row);
      continue;
    }
    const prevScore = prev.gross + prev.totalDeductions + (lineAmount(prev, TDS_LABEL_RE) ?? 0);
    const nextScore = row.gross + row.totalDeductions + (lineAmount(row, TDS_LABEL_RE) ?? 0);
    if (nextScore >= prevScore) byMonth.set(key, row);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, row]) => row);
}

export function payslipPdfContext(
  slip: PayslipRecord,
  employees: HrMasterOption[],
  records: EmployeeRecord[] = [],
  companies: PayslipCompany[] = [],
  slips: PayslipRecord[] = [],
  structureParts?: PayslipPdfContext["structureParts"],
): PayslipPdfContext {
  const option = employees.find((row) => row.id === slip.employeeId);
  const record =
    records.find((row) => row.id === slip.employeeId) ||
    records.find(
      (row) => row.employeeCode && row.employeeCode === (slip.employeeCode || option?.code),
    );
  const sessionCompanyId = getStoredOrgContext()?.companyId ?? "";
  const company =
    companies.find((row) => row.id && row.id === record?.companyId) ||
    companies.find((row) => row.id && row.id === option?.companyId) ||
    companies.find((row) => row.id && row.id === sessionCompanyId) ||
    (companies.length === 1 ? companies[0] : undefined) ||
    companies.find((row) => row.legalName || row.companyName || row.addressLines.length);
  const bankSource = record?.extension.companyBank.accountNumber
    ? record.extension.companyBank
    : record?.extension.bank;
  const account = maskAccount(clean(bankSource?.accountNumber) || clean(option?.accountNumber));
  const bankName = clean(bankSource?.bankName) || clean(option?.bankName);
  const employmentRaw = clean(record?.employmentType || record?.extension.employment.employmentType);
  const regimeRaw = clean(
    record?.extension?.salary?.incomeTaxRegime ||
      slip.fySummary?.tax_regime ||
      slip.taxRegime ||
      "new",
  );
  const taxRegime: TaxRegime = regimeRaw.toLowerCase().includes("old") ? "old" : "new";
  const month = monthKey(slip) || new Date().toISOString().slice(0, 7);
  const fiscalStart = company?.fiscalStartMonth ?? slip.fySummary?.fiscal_start_month ?? 4;
  const startKey = fyStartKey(month, fiscalStart);
  const joinKey = joiningMonthKey(
    clean(record?.joiningDate || record?.extension.employment.joiningDate),
  );
  const eligibleStart =
    joinKey && startKey && joinKey > startKey ? joinKey : startKey;

  // Prefer backend FY summary only when it covers at least as many months as the local pool.
  const apiYtd = slip.fySummary?.ytd;
  const apiProj = slip.fySummary?.projection;

  const slipCode = clean(slip.employeeCode || option?.code || record?.employeeCode).toLowerCase();
  const baseCode = slipCode.split("-")[0] || slipCode;
  const sameEmployee = (row: PayslipRecord): boolean => {
    if (row.employeeId && slip.employeeId && row.employeeId === slip.employeeId) return true;
    const rowCode = clean(row.employeeCode).toLowerCase();
    if (slipCode && rowCode && (rowCode === slipCode || rowCode.split("-")[0] === baseCode)) {
      return true;
    }
    if (record?.employeeCode) {
      const rec = record.employeeCode.toLowerCase();
      if (rowCode === rec || rowCode.split("-")[0] === rec.split("-")[0]) return true;
    }
    const name = clean(slip.employeeName).toLowerCase();
    const rowName = clean(row.employeeName).toLowerCase();
    return Boolean(name && rowName && name === rowName);
  };

  const mine = slips.filter((row) => {
    const key = monthKey(row);
    return (
      sameEmployee(row) &&
      isProcessedPayslip(row) &&
      Boolean(key && eligibleStart && key >= eligibleStart && key <= month)
    );
  });
  const withCurrent = mine.some((row) => row.id === slip.id) ? mine : [...mine, slip];
  const pool = dedupeYtdPool(withCurrent.filter(isProcessedPayslip)).map((row) =>
    reconcilePayslipProration(row, structureParts),
  );
  const useApi =
    Boolean(apiYtd && apiProj) &&
    Number(apiYtd?.months ?? 0) >= Math.max(1, pool.length);
  const sumOrNull = (pick: (row: PayslipRecord) => number | null): number | null => {
    const values = pool.map(pick).filter((value): value is number => value != null);
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value, 0);
  };
  const startYear = Number(startKey.slice(0, 4));
  const endYear = fiscalStart === 1 ? startYear : startYear + 1;
  const endMonth = fiscalStart === 1 ? 12 : fiscalStart - 1;
  const yearLabel =
    slip.fySummary?.year_label ||
    (startKey
      ? `${monthName(startKey)} – ${monthName(`${endYear}-${String(endMonth).padStart(2, "0")}`)}`
      : "");
  const fyEndKey = startKey ? addMonths(startKey, 11) : "";
  // Annual projection starts at the joining month when joining is mid-FY.
  const projectionLabel =
    slip.fySummary?.projection_label ||
    (eligibleStart && fyEndKey ? `${monthName(eligibleStart)} – ${monthName(fyEndKey)}` : yearLabel);
  // Eligible months (joining → current) with no payslip at all (any status).
  const postedAnyKeys = new Set(
    slips
      .filter((row) => {
        const key = monthKey(row);
        return sameEmployee(row) && Boolean(key && eligibleStart && key >= eligibleStart && key <= month);
      })
      .map((row) => monthKey(row)),
  );
  if (month) postedAnyKeys.add(month);
  const eligibleKeys: string[] = [];
  if (eligibleStart && month && eligibleStart <= month) {
    let cursor = eligibleStart;
    while (cursor && cursor <= month) {
      eligibleKeys.push(cursor);
      cursor = addMonths(cursor, 1);
    }
  }
  const missingMonths = useApi
    ? Number(apiProj?.missing_months ?? eligibleKeys.filter((key) => !postedAnyKeys.has(key)).length)
    : eligibleKeys.filter((key) => !postedAnyKeys.has(key)).length;
  // YTD window: joining (or FY start) → current payslip month.
  const ytdLabel =
    useApi && slip.fySummary?.ytd_label
      ? slip.fySummary.ytd_label
      : eligibleStart
        ? `${monthName(eligibleStart)} – ${monthName(month)}`
        : "";
  const monthsLeft = useApi
    ? Number(apiProj?.balance_months ?? monthsLeftInFy(month, fiscalStart))
    : monthsLeftInFy(month, fiscalStart);
  const nextMonths = capNextMonths(
    useApi && Array.isArray(apiProj?.next_months) && apiProj!.next_months!.length
      ? apiProj!.next_months!
      : Array.from({ length: monthsLeft }, (_, index) => addMonths(month, index + 1)).filter(Boolean),
  );

  const ytdLopAmounts = pool.map((row) => {
    const figures = payslipFigures(row, structureParts);
    const listed = figures.deductions
      .filter((line) => /leave without pay|\blop\b/i.test(line.label))
      .reduce((sum, line) => sum + line.monthly, 0);
    // LOP is often applied by proration (no deduction line) — use restored gap.
    return listed > 0 ? listed : figures.lopAmount;
  });
  const ytdLopClient = ytdLopAmounts.some((amount) => amount > 0)
    ? ytdLopAmounts.reduce((sum, amount) => sum + amount, 0)
    : null;

  // Client gap-fill when API fy_summary is absent: recurring earnings + EE deductions (ex-TDS).
  const currentFigures = payslipFigures(slip, structureParts);
  const payFactor =
    currentFigures.salaryDays > 0
      ? Math.min(1, Math.max(0, currentFigures.payableDays / currentFigures.salaryDays))
      : 1;
  // When slip already posts full-month CTC with LOP attendance only, do not
  // unscale by payable/period (that invented ₹2.22L/mo and phantom YTD LOP).
  // Use figures after reconcilePayslipProration — raw slip lines may still be full CTC.
  const earningsLookFull = looksFullMonthStructure(
    currentFigures.earnings.map((row) => ({ label: row.label, amount: row.monthly })),
    Number(currentFigures.monthlyGross ?? slip.gross ?? 0),
    structureParts,
    payFactor,
  );
  const recurringFactor = earningsLookFull ? 1 : payFactor;
  const clientRecurring = Math.round(
    fullMonthRecurringEarnings(
      currentFigures.earnings.map((row) => ({
        label: row.label,
        amount: row.monthly,
        recurring: row.recurring,
      })),
      recurringFactor,
    ),
  );
  const clientRecurringDed = Math.round(
    currentFigures.deductions
      .filter((row) => row.recurring && !isTdsLabel(row.label) && !isEmployerLabel(row.label))
      .reduce((sum, row) => sum + row.monthly, 0) /
      (recurringFactor > 0 && recurringFactor < 0.999 ? recurringFactor : 1),
  );
  const clientGapEarn = clientRecurring * missingMonths;
  const clientGapDed = clientRecurringDed * missingMonths;
  const postedYtdEarnings = pool.length ? pool.reduce((sum, row) => sum + row.gross, 0) : null;
  const postedYtdNet = pool.length ? pool.reduce((sum, row) => sum + row.net, 0) : null;
  const postedYtdDeductions = pool.length
    ? pool.reduce((sum, row) => sum + ytdEmployeeDeductions(row, structureParts), 0)
    : null;
  const postedYtdPf = sumOrNull((row) => lineAmount(row, /provident|pf/, /employer/));
  const pfRate =
    postedYtdPf != null && pool.length > 0
      ? Math.round(postedYtdPf / Math.max(1, pool.length))
      : clientRecurringDed;
  // Cumulative FY Tax across every posted slip in the pool (not current month only).
  // When Tax was PDF-injected only (not stored on slip JSON), labeled sum is 0 —
  // reconstruct chronologically from estimated annual tax so Dec ≠ current month alone.
  const labeledPoolTds = pool.length
    ? pool.reduce((sum, row) => sum + slipMonthTds(row), 0)
    : 0;
  const ytdEarnForTax =
    (postedYtdEarnings ?? 0) + clientGapEarn;
  const roughAnnualEarn = ytdEarnForTax + clientRecurring * Math.max(0, monthsLeft);
  const apiAnnualTax =
    useApi && slip.fySummary?.tax?.estimated_annual_tax != null
      ? Math.round(Number(slip.fySummary.tax.estimated_annual_tax))
      : null;
  const roughAnnualTax =
    taxRegime === "old"
      ? oldRegimeTaxOnTaxable(
          Math.max(
            0,
            roughAnnualEarn -
              50000 -
              Math.min(
                clientRecurring > 0 ? Math.round(clientRecurring * 0.27 * 12) : 0,
                Math.round(clientRecurring * 0.55 * 12 * 0.4),
              ) -
              Math.min(150000, (postedYtdPf ?? clientRecurringDed) > 0
                ? Math.round(
                    ((postedYtdPf ?? 0) + clientRecurringDed * Math.max(0, monthsLeft)) ||
                      clientRecurringDed * 12,
                  )
                : 0),
          ),
        )
      : tdsForTheYear(roughAnnualEarn);
  const estimatedAnnualTax = Math.max(apiAnnualTax ?? 0, roughAnnualTax);
  const reconstructed =
    pool.length > 0
      ? reconstructPoolYtdTds(pool, {
          fiscalStart,
          estimatedAnnualTax,
          recurringEarnings: clientRecurring,
          currentMonth: month,
        })
      : {
          ytdTds: 0,
          missingTaxPrior: 0,
          tdsByMonth: new Map<string, number>(),
        };
  // Client reconstruct is fallback only — never Math.max over a valid API fy_summary.
  const clientYtdTds = pool.length
    ? Math.max(labeledPoolTds, reconstructed.ytdTds)
    : null;
  const apiTdsRaw =
    useApi && apiYtd?.tds != null && Number.isFinite(Number(apiYtd.tds))
      ? Math.round(Number(apiYtd.tds))
      : null;
  const apiDedRaw =
    useApi && apiYtd?.deductions != null && Number.isFinite(Number(apiYtd.deductions))
      ? Math.round(Number(apiYtd.deductions))
      : null;
  const apiNetRaw =
    useApi && apiYtd?.net != null && Number.isFinite(Number(apiYtd.net))
      ? Math.round(Number(apiYtd.net))
      : null;
  const apiLopRaw =
    useApi && apiYtd?.lop != null && Number.isFinite(Number(apiYtd.lop))
      ? Math.round(Number(apiYtd.lop))
      : 0;
  const apiPfRaw =
    useApi && apiYtd?.pf_employee != null && Number.isFinite(Number(apiYtd.pf_employee))
      ? Math.round(Number(apiYtd.pf_employee))
      : 0;
  const apiEstimatedTdsRaw = useApi
    ? Math.round(
        Number(
          slip.fySummary?.tax?.ytd_tds_estimated ?? slip.fySummary?.ytd?.tds_estimated ?? 0,
        ),
      )
    : 0;
  const missingTaxPrior = reconstructed.missingTaxPrior;
  const apiMonthTds =
    useApi && apiProj?.month_tds != null && Number.isFinite(Number(apiProj.month_tds))
      ? Math.max(0, Math.round(Number(apiProj.month_tds)))
      : null;
  // Prefer API month TDS for Deduction (B) injection; client reconstruct is fallback.
  const effectiveMonthTds =
    apiMonthTds != null && apiMonthTds > 0
      ? apiMonthTds
      : (reconstructed.tdsByMonth.get(month) ?? slipMonthTds(slip) ?? null);

  const ytdEarnings = useApi
    ? (apiYtd?.earnings ?? null)
    : postedYtdEarnings == null
      ? null
      : postedYtdEarnings + clientGapEarn;
  // Cash EE only (PF/PT/Tax/other) — never fold informational YTD LOP into deductions.
  const clientYtdDedCash =
    postedYtdDeductions == null ? null : postedYtdDeductions + clientGapDed;
  const clientYtdDed =
    clientYtdDedCash == null ? null : clientYtdDedCash + missingTaxPrior;
  // LOP-inflated when API deductions ≈ cash EE + ytd.lop, or exceed earnings.
  const apiDedLooksInflated =
    apiDedRaw != null &&
    ((ytdEarnings != null &&
      Number(apiDedRaw) > Number(ytdEarnings) + 1 &&
      clientYtdDedCash != null &&
      clientYtdDedCash < Number(apiDedRaw)) ||
      (apiLopRaw > 100 &&
        clientYtdDedCash != null &&
        Math.abs(Number(apiDedRaw) - (clientYtdDedCash + apiLopRaw)) <= 50) ||
      (apiLopRaw > 100 &&
        apiTdsRaw != null &&
        Number(apiDedRaw) >= apiPfRaw + apiTdsRaw + apiLopRaw - 50 &&
        Number(apiDedRaw) > apiPfRaw + apiTdsRaw + 100));
  const resolvedYtdTds = useApi && apiTdsRaw != null ? apiTdsRaw : clientYtdTds;
  // API-first: trust fy_summary deductions/net/tds; do not re-fold missingTaxPrior.
  const ytdDeductions = apiDedLooksInflated
    ? clientYtdDedCash
    : useApi && apiDedRaw != null
      ? apiDedRaw
      : clientYtdDed;
  // Canonical YTD identity: Net = Earnings − Deductions (roll-forward never drifts).
  const ytdNet =
    ytdEarnings != null && ytdDeductions != null
      ? Math.max(0, Math.round(Number(ytdEarnings) - Number(ytdDeductions)))
      : useApi && apiNetRaw != null && !apiDedLooksInflated
        ? apiNetRaw
        : postedYtdNet == null
          ? null
          : Math.max(0, postedYtdNet + clientGapEarn - clientGapDed - missingTaxPrior);

  return {
    employeeCode: clean(record?.employeeCode || option?.code || slip.employeeCode),
    department: capitalizeWords(clean(record?.departmentName || option?.department || slip.department)),
    designation: capitalizeWords(clean(record?.designationName || option?.designation)),
    location: capitalizeWords(clean(record?.locationName || record?.extension.employment.location)),
    joiningDate: formatJoin(clean(record?.joiningDate || record?.extension.employment.joiningDate)),
    employmentType: capitalizeWords(EMPLOYMENT_LABELS[employmentRaw] || employmentRaw),
    pan: clean(record?.extension.governmentIds.pan),
    uan: clean(record?.extension.governmentIds.uan),
    bankAccountNumber: account,
    bankName: capitalizeWords(bankName),
    ifsc: clean(bankSource?.ifsc) || clean(option?.bankIfsc),
    lateCount: slip.lateCount == null ? "0" : String(slip.lateCount),
    paymentStatus: paymentLabel(slip.paymentStatus),
    structureParts: structureParts ?? null,
    entityName: clean(
      company?.legalName || company?.companyName || record?.companyName || option?.companyName,
    ),
    entityAddress: company?.addressLines ?? [],
    entityPan: company?.pan ?? "",
    entityTan: company?.tan ?? "",
    logoUrl: company?.logoUrl ?? "",
    yearLabel,
    projectionLabel,
    missingMonths,
    ytdLabel,
    ytdEarnings,
    ytdDeductions,
    ytdNet,
    ytdTds: resolvedYtdTds,
    // API-first estimated flag; client missingTaxPrior only when fy_summary absent.
    ytdTdsEstimated: useApi
      ? apiEstimatedTdsRaw
      : missingTaxPrior > 0
        ? missingTaxPrior
        : null,
    effectiveMonthTds:
      effectiveMonthTds != null && effectiveMonthTds > 0 ? effectiveMonthTds : null,
    ytdPf: useApi
      ? (apiYtd?.pf_employee ?? null)
      : postedYtdPf == null && missingMonths <= 0
        ? null
        : (postedYtdPf ?? 0) + pfRate * missingMonths,
    ytdProfessionalTax: (() => {
      const fromApi = useApi ? (apiYtd?.professional_tax ?? null) : null;
      if (fromApi != null && Number(fromApi) > 0) return Number(fromApi);
      const fromLines = sumOrNull((row) => lineAmount(row, /professional tax/));
      return fromLines != null && fromLines > 0 ? fromLines : fromApi;
    })(),
    ytdLop: (() => {
      const fromApi = useApi ? (apiYtd?.lop ?? null) : null;
      if (fromApi != null && Number(fromApi) > 0) return Number(fromApi);
      // Prefer client restore when API omits LOP (common when only prorated earnings exist).
      if (ytdLopClient != null && ytdLopClient > 0) return ytdLopClient;
      return fromApi != null ? Number(fromApi) : null;
    })(),
    // Valid fy_summary wins even when client reconstruct finds missing Tax labels.
    // Only drop API projection when deductions look LOP-inflated.
    ytdFromApi: useApi && !apiDedLooksInflated,
    ytdMonths: useApi
      ? Number(apiYtd?.months ?? pool.length + missingMonths)
      : pool.length + missingMonths,
    monthsLeft,
    nextMonths,
    taxRegime,
  };
}

function wrap(doc: jsPDF, text: string, maxWidth: number): string[] {
  return doc.splitTextToSize(dash(text), maxWidth) as string[];
}

function fitText(doc: jsPDF, text: string, maxWidth: number): string {
  if (doc.getTextWidth(text) <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && doc.getTextWidth(`${cut}…`) > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function fmtDayPdf(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

/** Indian grouping with ASCII commas only (avoids locale 3.000.00 OCR misreads). */
function formatInrGrouped(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  const neg = n < 0;
  const abs = Math.abs(n);
  const [intRaw, dec = "00"] = abs.toFixed(2).split(".");
  let grouped: string;
  if (intRaw.length <= 3) {
    grouped = intRaw;
  } else {
    const last3 = intRaw.slice(-3);
    const head = intRaw.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    grouped = `${head},${last3}`;
  }
  return `${neg ? "-" : ""}${grouped}.${dec}`;
}

function money(value: number): string {
  // "Rs " (no trailing dot after Rs) + comma thousands — OCR-safe vs "Rs. 3.000.00".
  return `Rs ${formatInrGrouped(value)}`;
}

function moneyOrBlank(value: number | null): string {
  return value == null ? "—" : money(value);
}

export type PayslipMoneyRow = {
  label: string;
  monthly: number;
  yearly: number;
  recurring: boolean;
  /** Show the label with an empty amount cell (e.g. Other / Allowance when nothing applies). */
  blank?: boolean;
};

/** Amount cell text for a slip row — empty when the row is a blank placeholder. */
export function payslipRowAmount(row: PayslipMoneyRow, format: (n: number) => string): string {
  return row.blank ? "" : format(row.monthly);
}

export type PayslipFigures = {
  /** Pay-basis denominator (fixed 30) used for money proration. */
  salaryDays: number;
  /** Scheduled office days (exclude week-off + holidays) — slip "Total Working Days". */
  totalWorkingDays: number;
  /** Net payable / paid days. */
  payableDays: number;
  presentDays: number;
  leaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  halfDays: number;
  scheduledWorkingDays: number;
  lateCount: number;
  lopDays: number;
  sandwichLopDays: number;
  weeklyOff: number;
  holidays: number;
  earnings: PayslipMoneyRow[];
  deductions: PayslipMoneyRow[];
  monthlyGross: number;
  yearlyGross: number;
  lopAmount: number;
  monthlyDeductions: number;
  yearlyDeductions: number;
  net: number;
  employerPf: number;
  employerEps: number;
  employerEpf: number;
  employerEdli: number;
  employerAdmin: number;
  employerEsi: number;
  employerContribution: number;
  costToCompany: number;
  /** Posted payroll gross (earned for the month). */
  postedGross: number;
  /** Posted payroll total deductions. */
  postedTotalDeductions: number;
};

export type PayslipTaxSummary = {
  regime: TaxRegime;
  annualGross: number;
  standardDeduction: number;
  hraExemption: number;
  section80C: number;
  section80D: number;
  taxableIncome: number;
  estimatedAnnualTax: number;
  ytdTds: number;
  /** Reconstructed portion of YTD TDS (not cash deposited). */
  ytdTdsEstimated: number;
  balanceTds: number;
};

/** Labels + audit note when YTD TDS includes reconstructed (non-cash) amounts. */
export function payslipEstimatedTdsCopy(estimated: number, moneyFmt: (n: number) => string) {
  const amount = Math.max(0, Math.round(estimated));
  const incl = amount > 0;
  return {
    ytdTaxDeductionLabel: incl
      ? "Tax Deduction (TDS, incl. estimated)"
      : "Tax Deduction (TDS)",
    taxSummaryYtdLabel: incl
      ? "TDS Deducted (YTD, incl. estimated)"
      : "TDS Deducted (YTD)",
    estimatedLineLabel: incl ? "Estimated TDS (not cash deposited)" : null,
    estimatedAmount: amount,
    auditNote: incl
      ? `YTD TDS includes estimated TDS of ${moneyFmt(amount)} for month(s) where Deduction (B) had no Tax line. Estimated amounts are for projection only and are not cash TDS deposited — reconcile Form 26AS/24Q against posted Tax lines only.`
      : null,
  };
}

export type PayslipProjection = {
  earnings: number;
  deductions: number;
  net: number;
  tdsYear: number;
  monthTds: number;
  nextTds: number;
  nextNet: number | null;
  tax: PayslipTaxSummary;
  /** Per-month TDS schedule summing exactly to nextTds / Balance TDS. */
  nextTdsSchedule?: number[];
};

function isEmployerLabel(label: string): boolean {
  const value = label.toLowerCase();
  return (
    value.includes("employer") ||
    /\bedli\b/.test(value) ||
    /pf admin|admin charges/.test(value) ||
    /other\s*\/?\s*allowance/.test(value)
  );
}

/** LOP on slip prefers stored lop; else absent + unpaid + half×0.5 + sandwich. */
function lopDisplayDays(slip: {
  lopDays?: number;
  absentDays?: number;
  unpaidLeaveDays?: number;
  halfDays?: number;
  sandwichLopDays?: number;
}): number {
  const stored = Number(slip.lopDays ?? 0);
  if (stored > 0) return Math.round(stored * 10) / 10;
  const half = Number(slip.halfDays ?? 0);
  const computed =
    (Number(slip.absentDays ?? 0) || 0) +
    (Number(slip.unpaidLeaveDays ?? 0) || 0) +
    half * 0.5 +
    (Number(slip.sandwichLopDays ?? 0) || 0);
  return Math.round(computed * 10) / 10;
}

/**
 * Total Working Days = scheduled office days in the pay cycle (default 21→20):
 * weekdays only, holidays excluded. Never calendar 28–31 / pay-basis 30.
 */
export function resolveTotalWorkingDays(
  slip: Pick<PayslipRecord, "month" | "scheduledWorkingDays" | "weeklyOff" | "holidays">,
  scheduledFromFigures = 0,
): number {
  const scheduled = Number(scheduledFromFigures || slip.scheduledWorkingDays || 0);
  if (scheduled > 0) return scheduled;
  const holidays = Math.max(0, Number(slip.holidays ?? 0));
  const month = (slip.month || "").slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(month)) {
    const cycle = buildPayrollCycle(month, 21);
    const weekdays = countWeekdaysInRange(cycle.start, cycle.end);
    // holiday count from day ledger is RH inside the cycle (Sat/Sun already out).
    return Math.max(0, weekdays - holidays);
  }
  const weekOff = Math.max(0, Number(slip.weeklyOff ?? 0));
  if (weekOff > 0 || holidays > 0) {
    return Math.max(0, 30 - weekOff - holidays);
  }
  return 0;
}

function isTdsLabel(label: string): boolean {
  return TDS_LABEL_RE.test(label);
}

function isEmployeePfLabel(label: string): boolean {
  const lower = label.toLowerCase();
  return /provident|\bpf\b/.test(lower) && !/employer/.test(lower);
}

function isOneTimeEarning(label: string): boolean {
  return /overtime|bonus|arrear|incentive|reimbursement|performance/i.test(label);
}

function isOneTimeDeduction(label: string): boolean {
  return /leave without pay|\blop\b|late/i.test(label);
}

function deductionAmount(figures: PayslipFigures, match: (label: string) => boolean): number {
  return figures.deductions.filter((row) => match(row.label)).reduce((sum, row) => sum + row.monthly, 0);
}

/** Net payable (before TDS) below this → no TDS that month; deferred (not in the FY's last month). */
export const LOW_PAY_TDS_THRESHOLD = 20000;

/**
 * This month's TDS = balance tax × (this month's gross ÷ remaining income pool), where the pool
 * is this month's actual gross + full salary for the months still to come. Mirrors the API
 * (`monthly_tds_by_income_share`). Capped at (gross − mandatory deductions) so net never goes
 * below zero; any unrecovered amount stays in the balance and is collected in later months.
 */
export function monthlyTdsByIncomeShare(input: {
  balanceTax: number;
  currentMonthGross: number;
  futureGrossPool: number;
  mandatoryDeductions: number;
  /** Last month of the FY (e.g. March): low-pay deferral does not apply. */
  isLastMonth?: boolean;
  lowPayThreshold?: number;
}): number {
  const balance = Math.max(0, input.balanceTax);
  const actual = Math.max(0, input.currentMonthGross);
  const pool = actual + Math.max(0, input.futureGrossPool);
  if (balance <= 0 || actual <= 0 || pool <= 0) return 0;
  // Low-pay month: net before TDS below ₹20,000 → no TDS, whole balance deferred.
  const netBeforeTds = actual - Math.max(0, input.mandatoryDeductions);
  if (!input.isLastMonth && netBeforeTds < (input.lowPayThreshold ?? LOW_PAY_TDS_THRESHOLD)) return 0;
  const raw = roundUpRupee((balance * actual) / pool);
  const ceiling = Math.max(0, Math.round(actual - Math.max(0, input.mandatoryDeductions)));
  return Math.min(raw, ceiling);
}

function earningYearly(figures: PayslipFigures, labelPattern: RegExp): number {
  return figures.earnings
    .filter((row) => labelPattern.test(row.label))
    .reduce((sum, row) => sum + row.yearly, 0);
}

/** Inject Income Tax (TDS) into Deduction (B) when payroll omitted the line (including ₹0). */
export function ensurePayslipTds(figures: PayslipFigures, monthTds: number): PayslipFigures {
  const amount = Math.max(0, Math.round(monthTds));
  if (figures.deductions.some((row) => isTdsLabel(row.label))) return figures;
  const deductions = [...figures.deductions, moneyRow("Income Tax (TDS)", amount, true)];
  const monthlyDeductions = deductions.reduce((sum, row) => sum + row.monthly, 0);
  const yearlyDeductions = deductions.reduce((sum, row) => sum + row.yearly, 0);
  return {
    ...figures,
    deductions,
    monthlyDeductions,
    yearlyDeductions,
    net: Math.max(0, Math.round(figures.net - amount)),
  };
}

function buildTaxSummary(input: {
  regime: TaxRegime;
  annualGross: number;
  figures: PayslipFigures;
  ytdTdsPosted: number;
  ytdPfPosted: number | null;
  monthsLeft: number;
  currentMonthTds: number;
  currentMonthHadTds: boolean;
}): PayslipTaxSummary {
  const annualGross = Math.max(0, Math.round(input.annualGross));
  const pfYearly =
    input.ytdPfPosted != null && input.ytdPfPosted > 0
      ? Math.round(input.ytdPfPosted + deductionAmount(input.figures, isEmployeePfLabel) * Math.max(0, input.monthsLeft))
      : Math.round(deductionAmount(input.figures, isEmployeePfLabel) * 12);
  const hraYearly = earningYearly(input.figures, /^hra$/i);
  const basicYearly = earningYearly(input.figures, /^basic$/i);

  let standardDeduction = 0;
  let hraExemption = 0;
  let section80C = 0;
  let section80D = 0;
  let taxableIncome = 0;
  let estimatedAnnualTax = 0;

  if (input.regime === "old") {
    standardDeduction = 50000;
    hraExemption = Math.min(hraYearly, Math.round(basicYearly * 0.4));
    section80C = Math.min(150000, Math.max(0, pfYearly));
    section80D = 0;
    taxableIncome = Math.max(
      0,
      annualGross - standardDeduction - hraExemption - section80C - section80D,
    );
    estimatedAnnualTax = oldRegimeTaxOnTaxable(taxableIncome);
  } else {
    standardDeduction = 75000;
    hraExemption = 0;
    section80C = 0;
    section80D = 0;
    taxableIncome = Math.max(0, annualGross - standardDeduction);
    estimatedAnnualTax = tdsForTheYear(annualGross);
  }

  const ytdTds = input.currentMonthHadTds
    ? Math.max(0, Math.round(input.ytdTdsPosted))
    : Math.max(0, Math.round(input.ytdTdsPosted + input.currentMonthTds));
  const balanceTds = Math.max(0, estimatedAnnualTax - ytdTds);

  return {
    regime: input.regime,
    annualGross,
    standardDeduction,
    hraExemption,
    section80C,
    section80D,
    taxableIncome,
    estimatedAnnualTax,
    ytdTds,
    ytdTdsEstimated: 0,
    balanceTds,
  };
}

function moneyRow(label: string, monthly: number, recurring: boolean): PayslipMoneyRow {
  const amount = Math.round(monthly);
  return {
    label: capitalizeWords(label),
    monthly: amount,
    yearly: recurring ? amount * 12 : amount,
    recurring,
  };
}

/**
 * Slip money tables use posted payroll amounts, after reconciling LOP proration when
 * payable days were reduced but earnings were still full-month structure amounts.
 * Yearly columns use the full-month recurring rate × 12 (not LOP-scaled × 12).
 */
export function payslipFigures(
  slip: PayslipRecord,
  structure?: {
    basic?: number;
    hra?: number;
    specialAllowance?: number;
    telephoneAllowance?: number;
  } | null,
): PayslipFigures {
  const reconciled = reconcilePayslipProration(slip, structure);
  const { periodDays, payableDays: payable, factor } = payslipProrationParts(reconciled);

  const listedEarnings = reconciled.earnings.filter(
    (row) => row.amount !== 0 || row.label.toLowerCase() === "basic",
  );
  const recurringPosted = listedEarnings.filter((row) => !isOneTimeEarning(row.label));
  const variablePosted = listedEarnings.filter((row) => isOneTimeEarning(row.label));
  const recurringSum = recurringPosted.reduce((sum, row) => sum + row.amount, 0);
  const variableSum = variablePosted.reduce((sum, row) => sum + row.amount, 0);
  const gross = Math.round(reconciled.gross);
  const variableAlreadyInSplit = Math.abs(recurringSum - gross) < 2 && variableSum > 0;
  const sourceEarnings = variableAlreadyInSplit ? recurringPosted : listedEarnings;

  const earnings = sourceEarnings.map((row) => {
    const recurring = !isOneTimeEarning(row.label);
    const monthly = Math.round(row.amount);
    const fullMonthly =
      recurring && factor > 0 && factor < 0.999 ? Math.round(monthly / factor) : monthly;
    return {
      label: capitalizeWords(row.label),
      monthly,
      yearly: recurring ? fullMonthly * 12 : monthly,
      recurring,
    };
  });
  let monthlyGross = earnings.reduce((sum, row) => sum + row.monthly, 0);
  if (!earnings.length || (monthlyGross <= 0 && gross > 0)) {
    monthlyGross = gross;
  }
  const fullMonthGross = Math.round(
    fullMonthRecurringEarnings(
      earnings.map((row) => ({ label: row.label, amount: row.monthly, recurring: row.recurring })),
      factor,
    ),
  );
  const yearlyGross = earnings.reduce((sum, row) => sum + row.yearly, 0);

  const deductionLines = reconciled.deductions.filter(
    (row) =>
      row.amount > 0 &&
      row.label.toLowerCase() !== "pf (total)" &&
      !isEmployerLabel(row.label) &&
      // LOP is earnings proration only — never show as Deduction (B).
      !/leave without pay|\blop\b/i.test(row.label),
  );
  const employerFromLines = reconciled.deductions
    .filter((row) => row.amount > 0 && isEmployerLabel(row.label))
    .reduce((sum, row) => sum + row.amount, 0);
  const labeledEmployerPf = reconciled.deductions
    .filter((row) => isEmployerLabel(row.label) && /pf|provident/i.test(row.label))
    .reduce((sum, row) => sum + row.amount, 0);
  const labeledEmployerEsi = reconciled.deductions
    .filter((row) => isEmployerLabel(row.label) && /esi/i.test(row.label))
    .reduce((sum, row) => sum + row.amount, 0);
  const postedEmployer =
    employerFromLines > 0
      ? employerFromLines
      : Math.round(reconciled.employerContribution ?? slip.employerContribution ?? 0);

  const earnedBasic = earnings.find((row) => row.label.toLowerCase() === "basic")?.monthly ?? 0;
  const earnedSpecial =
    earnings.find((row) => /special/i.test(row.label))?.monthly ?? 0;
  const earnedHra = earnings.find((row) => /hra/i.test(row.label))?.monthly ?? 0;
  const earnedTel =
    earnings.find((row) => /telephone|mobile/i.test(row.label))?.monthly ?? 0;
  const fullBasic = factor > 0 && factor < 0.999 ? earnedBasic / factor : earnedBasic;
  const fullSpecial = factor > 0 && factor < 0.999 ? earnedSpecial / factor : earnedSpecial;
  const fullHra = factor > 0 && factor < 0.999 ? earnedHra / factor : earnedHra;
  const fullTel = factor > 0 && factor < 0.999 ? earnedTel / factor : earnedTel;
  const { codeWages } = computeCodeWagesSec288(fullBasic, 0, 0, fullSpecial, fullHra + fullTel);
  const monthKey = (slip.month || "2026-11").slice(0, 7);
  const daysInMonth = new Date(
    Number(monthKey.slice(0, 4)),
    Number(monthKey.slice(5, 7)),
    0,
  ).getDate();
  // Prefer payslip_json.period; else configured 21→20 cycle for the pay month.
  // Never fall back to calendar 1→EOM — that made Sep ER ₹2,360 while EE stayed ₹1,955.
  const cycleFallback = buildPayrollCycle(monthKey, readPayrollCutoverDay());
  const cycleStart = String(slip.periodStart || "").slice(0, 10);
  const cycleEnd = String(slip.periodEnd || "").slice(0, 10);
  const startIso =
    /^\d{4}-\d{2}-\d{2}$/.test(cycleStart) && /^\d{4}-\d{2}-\d{2}$/.test(cycleEnd)
      ? cycleStart
      : cycleFallback.start;
  const endIso =
    /^\d{4}-\d{2}-\d{2}$/.test(cycleStart) && /^\d{4}-\d{2}-\d{2}$/.test(cycleEnd)
      ? cycleEnd
      : cycleFallback.end;
  const paidForPf = payable > 0 ? payable : daysInMonth;
  // PF wage base = full-month code wages; paid days = payable (LOP-aware).
  const pf = calculatePf(
    codeWages || fullBasic + fullSpecial,
    startIso,
    endIso,
    paidForPf,
    true,
    slip.preChangePaidDays,
    slip.postChangePaidDays,
  );
  const earnedCode = (codeWages || fullBasic + fullSpecial) * (payable / Math.max(periodDays, 1));
  const esi = calculateEsi(
    codeWages || fullMonthGross || monthlyGross,
    earnedCode || monthlyGross,
    payable > 0 ? payable : daysInMonth,
  );
  const employerEps = pf.erEps;
  const employerEpf = pf.erEpf;
  const employerEdli = pf.erEdli;
  const employerAdmin = pf.erAdmin;
  // EPS/EPF always from the same cycle calculatePf as EE (parity). Ignore stale
  // posted employerContribution when it matches the wrong calendar-month EE (e.g. 2360).
  let employerPf =
    employerEps + employerEpf > 0
      ? employerEps + employerEpf
      : Math.round(labeledEmployerPf);
  if (
    employerPf <= 0 &&
    postedEmployer > 0 &&
    ![1800, 1900, 3700].includes(postedEmployer)
  ) {
    employerPf = Math.round(postedEmployer);
  }
  const employerEsi = esi.erEsi > 0 ? esi.erEsi : Math.round(labeledEmployerEsi);
  const postedEmployerField = Math.round(
    Number(reconciled.employerContribution ?? slip.employerContribution ?? 0),
  );
  const statutoryEmployer = employerPf + employerEsi;
  const employerContribution =
    statutoryEmployer > 0
      ? statutoryEmployer
      : postedEmployerField > 0
        ? postedEmployerField
        : Math.round(postedEmployer);

  // Employee deduction lines. Rename TDS → Tax (once). Drop EDLI. PF Admin → Other / Allowance
  // (employer cost; excluded from totals via isEmployerLabel).
  const deductions: PayslipMoneyRow[] = deductionLines.map((row) => {
    const label = isTdsLabel(row.label) ? "Tax" : row.label;
    return moneyRow(label, row.amount, !isOneTimeDeduction(row.label));
  });
  const hasTax = deductions.some((row) => isTdsLabel(row.label) || /^tax$/i.test(row.label));
  if (!hasTax) {
    const tdsFromSlip = reconciled.deductions
      .filter((row) => isTdsLabel(row.label))
      .reduce((sum, row) => sum + row.amount, 0);
    if (tdsFromSlip > 0) {
      deductions.push(moneyRow("Tax", tdsFromSlip, true));
    }
  }
  const employeeDeductionRows = deductions.filter((row) => !isEmployerLabel(row.label));
  const monthlyDeductions = employeeDeductionRows.reduce((sum, row) => sum + row.monthly, 0);
  const yearlyDeductions = employeeDeductionRows.reduce((sum, row) => {
    const full =
      row.recurring && factor > 0 && factor < 0.999 ? Math.round(row.monthly / factor) : row.monthly;
    return sum + (row.recurring ? full * 12 : row.yearly);
  }, 0);

  const halfDays = reconciled.halfDays ?? slip.halfDays ?? 0;
  let presentDays = reconciled.presentDays ?? slip.presentDays ?? 0;
  const scheduledRaw =
    reconciled.scheduledWorkingDays ?? slip.scheduledWorkingDays ?? 0;
  const lopDays = lopDisplayDays({
    lopDays: reconciled.lopDays ?? slip.lopDays,
    absentDays: reconciled.absentDays ?? slip.absentDays,
    unpaidLeaveDays: reconciled.unpaidLeaveDays ?? slip.unpaidLeaveDays,
    halfDays,
    sandwichLopDays: reconciled.sandwichLopDays ?? slip.sandwichLopDays,
  });
  const totalWorkingDays = resolveTotalWorkingDays(reconciled, scheduledRaw);
  // Old slips often stored calendar 31 as Present — clamp to scheduled working when no LOP.
  if (
    totalWorkingDays > 0 &&
    presentDays >= 28 &&
    presentDays > totalWorkingDays + 0.01 &&
    lopDays <= 0
  ) {
    presentDays = totalWorkingDays;
  }
  // Net payable display: pay basis is fixed 30; never show calendar 31.
  let payableDays = payable;
  if (payableDays > 30) {
    payableDays = lopDays > 0 ? Math.max(0, 30 - lopDays) : 30;
  }

  return {
    // Money proration stays on fixed-30; Total Working Days = cycle scheduled office days.
    salaryDays: periodDays > 0 && periodDays <= 30 ? periodDays : 30,
    totalWorkingDays,
    payableDays,
    presentDays,
    leaveDays: reconciled.leaveDays ?? slip.leaveDays ?? 0,
    unpaidLeaveDays: reconciled.unpaidLeaveDays ?? slip.unpaidLeaveDays ?? 0,
    absentDays: reconciled.absentDays ?? slip.absentDays ?? 0,
    halfDays,
    scheduledWorkingDays: totalWorkingDays > 0 ? totalWorkingDays : scheduledRaw,
    lateCount: reconciled.lateCount ?? slip.lateCount ?? 0,
    lopDays,
    sandwichLopDays: reconciled.sandwichLopDays ?? slip.sandwichLopDays ?? 0,
    weeklyOff: reconciled.weeklyOff ?? slip.weeklyOff ?? 0,
    holidays: reconciled.holidays ?? slip.holidays ?? 0,
    earnings,
    deductions,
    monthlyGross,
    yearlyGross: yearlyGross > 0 ? yearlyGross : fullMonthGross * 12,
    lopAmount: Math.max(0, fullMonthGross - monthlyGross),
    monthlyDeductions,
    yearlyDeductions,
    // Net = Gross − Deduction (B). Prefer that when stored net is 0 / drifted
    // (list used to show ₹0 while View rebuilt from lines).
    net: (() => {
      const expected = Math.max(0, monthlyGross - monthlyDeductions);
      const posted = Math.round(Number(reconciled.net ?? 0));
      if (monthlyGross > 0 && (posted <= 0 || Math.abs(posted - expected) > 1)) {
        return expected;
      }
      return Math.max(0, posted);
    })(),
    employerPf,
    employerEps,
    employerEpf,
    employerEdli,
    employerAdmin,
    employerEsi,
    employerContribution,
    costToCompany: monthlyGross + employerContribution,
    postedGross: gross,
    postedTotalDeductions: Math.round(reconciled.totalDeductions ?? monthlyDeductions),
  };
}

/**
 * Annual projection starts from the joining month, not the full financial year:
 * period = joining month → FY end (June joining in Apr–Mar FY = Jun–Mar).
 * Earnings = YTD (posted + gap-fill for no-slip months) + recurring × remaining FY months.
 * Gap months are already inside ctx.ytdEarnings — do not add them again.
 * A 12-month annualisation is never used for a mid-FY joiner.
 */
export function payslipProjection(
  figures: PayslipFigures,
  ctx: PayslipPdfContext,
  regime: TaxRegime = "new",
): PayslipProjection {
  const factor =
    figures.salaryDays > 0
      ? Math.min(1, Math.max(0, figures.payableDays / figures.salaryDays))
      : 1;
  const earnedRecurring = figures.earnings
    .filter((row) => row.recurring)
    .reduce((sum, row) => sum + row.monthly, 0);
  // If earnings lines are still full-month while posted gross was LOP-scaled, do not unscale again.
  const earningsAlreadyFullMonth =
    factor < 0.999 &&
    figures.postedGross > 0 &&
    earnedRecurring - figures.postedGross > Math.max(50, figures.postedGross * 0.005);
  // Future / missing months use full-month recurring rate, not the LOP-scaled current month.
  const recurringEarnings = Math.round(
    earningsAlreadyFullMonth
      ? earnedRecurring
      : fullMonthRecurringEarnings(
          figures.earnings.map((row) => ({
            label: row.label,
            amount: row.monthly,
            recurring: row.recurring,
          })),
          factor,
        ),
  );
  const oneTimeEarnings = figures.earnings
    .filter((row) => !row.recurring)
    .reduce((sum, row) => sum + row.monthly, 0);
  const earnedRecurringDed = figures.deductions
    .filter((row) => row.recurring && !isTdsLabel(row.label) && !isEmployerLabel(row.label))
    .reduce((sum, row) => sum + row.monthly, 0);
  const needsUnscale = !earningsAlreadyFullMonth && factor > 0 && factor < 0.999;
  // Cap EE PF only when LOP-unscaling — do not rewrite posted full-month PF packages.
  const eePfEarned = deductionAmount(figures, isEmployeePfLabel);
  const otherExTds = Math.max(0, earnedRecurringDed - eePfEarned);
  const eePfCap = statutoryEePfCap((ctx.nextMonths[0] || "2026-09").slice(0, 7));
  const eePfForProjection = needsUnscale
    ? Math.min(Math.round(eePfEarned / factor), eePfCap)
    : eePfEarned;
  const otherForProjection = needsUnscale ? Math.round(otherExTds / factor) : otherExTds;
  const recurringDeductionsExTds = eePfForProjection + otherForProjection;

  // Joining month → FY end: YTD (incl. gap-fill) + remaining FY months only.
  const remaining = Math.max(0, ctx.monthsLeft);
  const missing = Math.max(0, ctx.missingMonths ?? 0);
  const earnings =
    ctx.ytdEarnings == null
      ? recurringEarnings * 12 + oneTimeEarnings
      : ctx.ytdEarnings + recurringEarnings * remaining;

  // Posted Tax only — display-only estimated Tax is added later in buildPayslipView.
  const postedMonthTds = deductionAmount(figures, isTdsLabel);
  const hadTdsLine = postedMonthTds > 0;
  const hintMonthTds = Math.max(0, Math.round(Number(ctx.effectiveMonthTds ?? 0)));
  const provisionalYearTds =
    regime === "old"
      ? oldRegimeTaxOnTaxable(
          Math.max(
            0,
            earnings -
              50000 -
              Math.min(earningYearly(figures, /^hra$/i), Math.round(earningYearly(figures, /^basic$/i) * 0.4)) -
              Math.min(150000, deductionAmount(figures, isEmployeePfLabel) * 12),
          ),
        )
      : tdsForTheYear(earnings);
  // ctx.ytdTds is cumulative through the current slip (pool includes this month) when
  // Tax was labeled/residual/reconstructed; otherwise it is prior-only.
  const ytdCumulative = Math.max(0, Math.round(ctx.ytdTds ?? 0));
  const knownCurrent = hadTdsLine ? postedMonthTds : hintMonthTds;
  // ctx.ytdTds is cumulative through this month when reconstructed/labeled.
  const ytdTdsIncludesCurrent =
    knownCurrent > 0 && ytdCumulative >= knownCurrent;
  const priorYtdTds = ytdTdsIncludesCurrent
    ? Math.max(0, ytdCumulative - knownCurrent)
    : ytdCumulative;
  const balanceBeforeCurrent = Math.max(0, provisionalYearTds - priorYtdTds);
  const computedMonthTds = monthlyTdsByIncomeShare({
    balanceTax: balanceBeforeCurrent,
    currentMonthGross: figures.monthlyGross,
    futureGrossPool: recurringEarnings * remaining,
    mandatoryDeductions:
      deductionAmount(figures, isEmployeePfLabel) +
      deductionAmount(figures, (label) => /professional tax/i.test(label)),
    isLastMonth: remaining === 0,
  });
  const monthTds = hadTdsLine
    ? postedMonthTds
    : hintMonthTds > 0
      ? hintMonthTds
      : computedMonthTds;

  const figuresWithTds = ensurePayslipTds(figures, monthTds);
  const taxBase = buildTaxSummary({
    regime,
    annualGross: earnings,
    figures: figuresWithTds,
    ytdTdsPosted: ytdTdsIncludesCurrent ? ytdCumulative : priorYtdTds,
    ytdPfPosted: ctx.ytdPf,
    monthsLeft: remaining,
    currentMonthTds: monthTds,
    currentMonthHadTds: ytdTdsIncludesCurrent,
  });
  const tax: PayslipTaxSummary = {
    ...taxBase,
    ytdTdsEstimated: Math.max(0, Math.round(Number(ctx.ytdTdsEstimated ?? 0))),
  };

  // Projected deductions = YTD (+ injected current TDS) + remaining recurring EE + balance TDS.
  // Gap-month recurring EE is already inside ctx.ytdDeductions.
  // ctx.ytdDeductions holds prior missing Tax only — current display Tax is added here
  // unless a labeled Tax line already sits in the posted EE pool.
  const ytdDeductionsBase = ctx.ytdDeductions ?? 0;
  const ytdWithCurrentTds = hadTdsLine
    ? ytdDeductionsBase
    : ytdDeductionsBase + monthTds;
  const deductions =
    ctx.ytdDeductions == null
      ? figuresWithTds.yearlyDeductions
      : ytdWithCurrentTds + recurringDeductionsExTds * remaining + tax.balanceTds;

  const displayCount = Math.min(remaining, ctx.nextMonths.length, NEXT_MONTHS_TDS_CAP);
  // Balance TDS distributed across full FY remainder; table shows only next 3 installments.
  const schedule = distributeExactRupees(tax.balanceTds, remaining);
  const avgMonthTds = remaining > 0 ? tax.balanceTds / remaining : 0;
  const remainingNetMonthly = recurringEarnings - recurringDeductionsExTds - avgMonthTds;

  return {
    earnings,
    deductions,
    net: earnings - deductions,
    tdsYear: tax.estimatedAnnualTax,
    monthTds,
    nextTds: remaining > 0 ? tax.balanceTds : 0,
    nextNet: remaining > 0 ? Math.round(remainingNetMonthly * remaining) : null,
    tax,
    nextTdsSchedule: schedule.slice(0, displayCount),
  };
}

function projectionFromApi(
  slip: PayslipRecord,
  figures: PayslipFigures,
  regime: TaxRegime,
): PayslipProjection | null {
  const api = slip.fySummary;
  if (!api?.projection || !api.tax) return null;
  const monthTds = Math.max(0, Math.round(Number(api.projection.month_tds ?? 0)));
  const figuresWithTds = ensurePayslipTds(figures, monthTds);
  const taxRegime = String(api.tax.regime || regime).includes("old") ? "old" : "new";
  const balanceTds = Math.round(Number(api.tax.balance_tds ?? 0));
  const remainingMonths = Math.max(
    0,
    Math.round(Number(api.projection.balance_months ?? 0)),
  );
  // Prefer Balance TDS as canonical remaining total (avoids stale ceil×n remaining_tds_total).
  const nextTds = balanceTds > 0 || api.tax.balance_tds != null
    ? balanceTds
    : Math.round(Number(api.projection.remaining_tds_total ?? 0));
  return {
    earnings: Math.round(Number(api.projection.earnings ?? 0)),
    deductions: Math.round(Number(api.projection.deductions ?? 0)),
    net: Math.round(Number(api.projection.net ?? 0)),
    tdsYear: Math.round(Number(api.projection.tds_year ?? api.tax.estimated_annual_tax ?? 0)),
    monthTds,
    nextTds,
    nextNet:
      api.projection.remaining_net_total == null
        ? null
        : Math.round(Number(api.projection.remaining_net_total)),
    tax: {
      regime: taxRegime,
      annualGross: Math.round(Number(api.tax.annual_gross ?? api.projection.earnings ?? 0)),
      standardDeduction: Math.round(Number(api.tax.standard_deduction ?? 0)),
      hraExemption: Math.round(Number(api.tax.hra_exemption ?? 0)),
      section80C: Math.round(Number(api.tax.section_80c ?? 0)),
      section80D: Math.round(Number(api.tax.section_80d ?? 0)),
      taxableIncome: Math.round(Number(api.tax.taxable_income ?? 0)),
      estimatedAnnualTax: Math.round(Number(api.tax.estimated_annual_tax ?? 0)),
      ytdTds: Math.round(Number(api.tax.ytd_tds ?? 0)),
      ytdTdsEstimated: Math.max(
        0,
        Math.round(
          Number(
            api.tax.ytd_tds_estimated ??
              api.ytd?.tds_estimated ??
              0,
          ),
        ),
      ),
      balanceTds,
    },
    nextTdsSchedule: distributeExactRupees(nextTds, remainingMonths).slice(
      0,
      Math.min(remainingMonths, NEXT_MONTHS_TDS_CAP),
    ),
  };
}

/**
 * Slip view = single source of truth for Deduction (B), Tax, and Net Payable.
 * India default: Tax is always in Deduction (B) and Net = Gross − Total (B).
 * When payroll omitted TDS, inject computed month Tax into (B) and reduce Net.
 * Other/Allowance is labeled "(none)" when unused and never summed.
 */
export function buildPayslipView(slip: PayslipRecord, ctx: PayslipPdfContext) {
  let figures = payslipFigures(slip, ctx.structureParts);
  const regime = (slip.taxRegime === "old" || ctx.taxRegime === "old" ? "old" : "new") as TaxRegime;
  // API-first: valid fy_summary projection is authoritative — no client TDS Math.max override.
  const apiProj = ctx.ytdFromApi === false ? null : projectionFromApi(slip, figures, regime);
  const clientProj = payslipProjection(figures, ctx, regime);
  const projection = apiProj ?? clientProj;
  const hasTaxLine = figures.deductions.some((row) => isTdsLabel(row.label));
  // Prefer API month_tds (via projectionFromApi / ctx.effectiveMonthTds) over heuristic share.
  const displayTax = Math.max(0, Math.round(Number(projection.monthTds ?? 0)));
  // Tax row is always present (₹0.00 when nothing is deducted this month).
  // Fold into Net Payable so Net = Gross − Deduction (B) including Tax.
  if (!hasTaxLine) {
    const nextDed = figures.monthlyDeductions + displayTax;
    figures = {
      ...figures,
      deductions: [...figures.deductions, moneyRow("Tax", displayTax, true)],
      monthlyDeductions: nextDed,
      yearlyDeductions: figures.yearlyDeductions + displayTax,
      // Always Gross − (B incl. display Tax) — never subtract Tax from a stale ₹0 net.
      net: Math.max(0, figures.monthlyGross - nextDed),
    };
  } else {
    // Posted Tax already in (B): reconcile Net to Gross − Total (B) when drift exists.
    const expectedNet = Math.max(0, figures.monthlyGross - figures.monthlyDeductions);
    if (Math.abs(figures.net - expectedNet) > 1) {
      figures = { ...figures, net: expectedNet };
    }
  }
  // Other / Allowance: explicit unused label; never summed into Total (B).
  if (!figures.deductions.some((row) => isEmployerLabel(row.label) && /other/i.test(row.label))) {
    figures = {
      ...figures,
      deductions: [
        ...figures.deductions,
        {
          label: "Other / Allowance (none)",
          monthly: 0,
          yearly: 0,
          recurring: false,
          blank: true,
        },
      ],
    };
  }
  // YTD Total Deductions must include this month's Tax when display-only and client YTD.
  // Net always = Earnings − Deductions so month-to-month roll-forward cannot drift.
  const foldTax = !hasTaxLine && displayTax > 0 && ctx.ytdFromApi === false;
  const ytdDeductions =
    ctx.ytdDeductions == null ? null : ctx.ytdDeductions + (foldTax ? displayTax : 0);
  const ytdNet =
    ctx.ytdEarnings != null && ytdDeductions != null
      ? Math.max(0, Math.round(ctx.ytdEarnings - ytdDeductions))
      : ctx.ytdNet == null
        ? null
        : Math.max(0, ctx.ytdNet - (foldTax ? displayTax : 0));
  return { figures, projection, ytdDeductions, ytdNet };
}

function drawSlipPage(
  doc: jsPDF,
  slip: PayslipRecord,
  ctx: PayslipPdfContext,
  logo: { dataUrl: string; width: number; height: number } | null,
) {
  const margin = 10;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const contentW = pageW - margin * 2;
  let y = margin;
  const border: [number, number, number] = [226, 232, 240];
  const muted: [number, number, number] = [100, 116, 139];
  const ink: [number, number, number] = [15, 23, 42];
  const mintBg: [number, number, number] = [236, 253, 245];
  const mintText: [number, number, number] = [6, 95, 70];
  const headBg: [number, number, number] = [248, 250, 252];

  const hair = (x1: number, y1: number, x2: number, y2: number) => {
    doc.setDrawColor(...border);
    doc.setLineWidth(0.25);
    doc.line(x1, y1, x2, y2);
  };
  const box = (x: number, y0: number, w: number, h: number) => {
    doc.setDrawColor(...border);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, y0, w, h, 1.6, 1.6, "S");
  };
  const ensure = (height: number) => {
    if (y + height > pageH - margin) {
      doc.addPage();
      y = margin;
    }
  };

  const logoBox = 16;
  let logoH = 0;
  if (logo) {
    const scale = Math.min(
      logoBox / Math.max(logo.width, 1),
      logoBox / Math.max(logo.height, 1),
    );
    const drawW = logo.width * scale;
    const drawH = logo.height * scale;
    const format = logo.dataUrl.includes("image/png") ? "PNG" : "JPEG";
    doc.addImage(
      logo.dataUrl,
      format,
      margin + (logoBox - drawW) / 2,
      y + (logoBox - drawH) / 2,
      drawW,
      drawH,
    );
    logoH = logoBox;
  }

  const textX = logo ? margin + logoBox + 3 : margin;
  const textMax = contentW * 0.58;
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(fitText(doc, dash(ctx.entityName), textMax), textX, y + 4.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.2);
  doc.setTextColor(...muted);
  let hy = y + 8;
  const addressLines = ctx.entityAddress.length ? ctx.entityAddress.slice(0, 3) : [];
  for (const line of addressLines) {
    doc.text(fitText(doc, line, textMax), textX, hy);
    hy += 3.1;
  }
  doc.text(`PAN ${dash(ctx.entityPan)}  ·  TAN ${dash(ctx.entityTan)}`, textX, hy);
  hy += 3.1;

  const rightX = pageW - margin;
  doc.setTextColor(...muted);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.4);
  doc.text("Payslip For the Month", rightX, y + 4, { align: "right" });
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(dash(slip.monthLabel), rightX, y + 9.2, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.2);
  doc.setTextColor(...muted);
  doc.text(dash(slip.payslipCode), rightX, y + 13.4, { align: "right" });

  y = Math.max(y + logoH + 4, hy + 3, y + 16);
  hair(margin, y, pageW - margin, y);
  y += 5;

  const { figures, projection, ytdDeductions, ytdNet } = buildPayslipView(slip, ctx);
  // Same locked field set as View. LOP / payable days sit on the net-pay card.
  const summaryRows: Array<[string, string, string, string]> = [
    ["Payslip No.", dash(slip.payslipCode), "UAN", masterFieldOrMissing(ctx.uan)],
    ["Employee Name", capitalizeWords(dash(slip.employeeName)), "PAN", masterFieldOrMissing(ctx.pan)],
    [
      "Employee Code",
      dash(ctx.employeeCode),
      "Bank Account Number",
      masterFieldOrMissing(ctx.bankAccountNumber),
    ],
    ["Designation", dash(ctx.designation), "Bank Name", masterFieldOrMissing(ctx.bankName)],
    ["Department", dash(ctx.department), "IFSC", masterFieldOrMissing(ctx.ifsc)],
    ["Employment Type", dash(ctx.employmentType), "Late Count", fmtDayPdf(figures.lateCount)],
    ["Location", dash(ctx.location), "Total Working Days", fmtDayPdf(figures.totalWorkingDays)],
    ["Date Of Joining", dash(ctx.joiningDate), "Present", fmtDayPdf(figures.presentDays)],
  ];
  const summaryRowH = 4.3;
  const summaryBlockH = 5 + summaryRows.length * summaryRowH;
  const leftLabelW = 32;
  const rightLabelW = 40;
  const summaryMid = margin + contentW / 2;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(...muted);
  doc.text("EMPLOYEE SUMMARY", margin, y + 3.2);

  const summaryTop = y + 5;
  summaryRows.forEach(([l1, v1, l2, v2], index) => {
    const baseline = summaryTop + index * summaryRowH + 3.3;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...muted);
    doc.text(fitText(doc, l1, leftLabelW - 1.2), margin, baseline);
    doc.text(":", margin + leftLabelW, baseline);
    doc.setTextColor(...ink);
    doc.setFont("helvetica", "bold");
    doc.text(fitText(doc, v1, summaryMid - margin - leftLabelW - 6), margin + leftLabelW + 2.4, baseline);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...muted);
    doc.text(fitText(doc, l2, rightLabelW - 1.2), summaryMid, baseline);
    doc.text(":", summaryMid + rightLabelW, baseline);
    doc.setTextColor(...ink);
    doc.setFont("helvetica", "bold");
    doc.text(
      fitText(doc, v2, margin + contentW - (summaryMid + rightLabelW + 4)),
      summaryMid + rightLabelW + 2.4,
      baseline,
    );
  });
  y += summaryBlockH + 2;

  const payH = 14;
  const mintW = 62;
  box(margin, y, contentW, payH);
  doc.setFillColor(...mintBg);
  doc.roundedRect(margin, y, mintW, payH, 1.6, 1.6, "F");
  doc.rect(margin + mintW - 2, y, 2, payH, "F");
  doc.setFillColor(5, 150, 105);
  doc.rect(margin, y + 1.6, 1.3, payH - 3.2, "F");
  doc.setTextColor(...mintText);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(money(figures.net), margin + 4.5, y + 6.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.text("Employee Net Pay", margin + 4.5, y + 10.6);
  doc.setTextColor(...muted);
  doc.setFontSize(7.2);
  doc.text("Net Payable Days", margin + mintW + 6, y + 5.6);
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.text(fmtDayPdf(figures.payableDays), margin + mintW + 48, y + 5.6);
  doc.setTextColor(...muted);
  doc.setFont("helvetica", "normal");
  doc.text("LOP Days", margin + mintW + 6, y + 10.4);
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.text(fmtDayPdf(figures.lopDays), margin + mintW + 48, y + 10.4);
  y += payH + 3;

  const dataRows = Math.max(figures.earnings.length, figures.deductions.length, 1);
  const moneyHeadH = 5.6;
  const moneyRowH = 4.5;
  const tableGap = 3;
  const tableW = (contentW - tableGap) / 2;
  const tableH = moneyHeadH + (dataRows + 1) * moneyRowH;

  function drawMoneyTable(
    x: number,
    title: string,
    lines: PayslipMoneyRow[],
    totalLabel: string,
    totalMonthly: number,
  ) {
    box(x, y, tableW, tableH);
    doc.setFillColor(...headBg);
    doc.rect(x + 0.3, y + 0.3, tableW - 0.6, moneyHeadH - 0.2, "F");
    hair(x, y + moneyHeadH, x + tableW, y + moneyHeadH);
    doc.setTextColor(...muted);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    const headBase = y + moneyHeadH - 1.8;
    doc.text(fitText(doc, title.toUpperCase(), tableW * 0.62), x + 2.2, headBase);
    doc.text("MONTHLY", x + tableW - 2.2, headBase, { align: "right" });

    const body: Array<PayslipMoneyRow | null> = [...lines];
    while (body.length < dataRows) body.push(null);
    body.forEach((line, index) => {
      const top = y + moneyHeadH + index * moneyRowH;
      if (index > 0) hair(x, top, x + tableW, top);
      if (!line) return;
      const baseline = top + moneyRowH - 1.6;
      doc.setTextColor(...ink);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.2);
      doc.text(fitText(doc, line.label, tableW * 0.62), x + 2.2, baseline);
      const amount = payslipRowAmount(line, money);
      if (amount) doc.text(amount, x + tableW - 2.2, baseline, { align: "right" });
    });
    const totalTop = y + moneyHeadH + dataRows * moneyRowH;
    doc.setFillColor(...headBg);
    doc.rect(x + 0.3, totalTop, tableW - 0.6, moneyRowH - 0.25, "F");
    hair(x, totalTop, x + tableW, totalTop);
    doc.setTextColor(...ink);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.2);
    const totalBase = totalTop + moneyRowH - 1.6;
    doc.text(fitText(doc, totalLabel, tableW * 0.62), x + 2.2, totalBase);
    doc.text(money(totalMonthly), x + tableW - 2.2, totalBase, { align: "right" });
  }

  drawMoneyTable(margin, "Earnings (A)", figures.earnings, "Total Earnings (A)", figures.monthlyGross);
  drawMoneyTable(
    margin + tableW + tableGap,
    "Deductions (B)",
    figures.deductions,
    "Total Deductions (B)",
    figures.monthlyDeductions,
  );
  y += tableH + 3;

  const words = wrap(doc, `Amount In Words : ${amountInIndianWords(figures.net)}`, contentW - 8);
  const employerLines: Array<[string, string, ("normal" | "bold")?]> = [
    ["Cost To Company (Monthly)", money(figures.costToCompany)],
  ];
  if (figures.employerEps > 0) {
    employerLines.push(["EPS Employer (8.33%)", money(figures.employerEps)]);
  }
  if (figures.employerEpf > 0) {
    employerLines.push(["EPF Employer (3.67%)", money(figures.employerEpf)]);
  }
  if (figures.employerPf > 0) {
    const pfLabel =
      figures.employerEps + figures.employerEpf > 0
        ? "PF Employer Total (12%)"
        : "PF (Employer)";
    employerLines.push([pfLabel, money(figures.employerPf)]);
  }
  if (figures.employerEsi > 0) {
    employerLines.push(["ESI (Employer)", money(figures.employerEsi)]);
  }
  employerLines.push(["Employer Contribution", money(figures.employerContribution), "bold"]);

  const netBarH = 12;
  const wordsH = Math.max(7, words.length * 3.4 + 3);
  const employerRowH = 4.6;
  const payableH = netBarH + wordsH + employerLines.length * employerRowH;
  ensure(payableH + 2);
  box(margin, y, contentW, payableH);
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.text("NET PAYABLE SALARY", margin + 3, y + 5.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(...muted);
  doc.text("Gross Earnings - Total Deductions", margin + 3, y + 9);
  const mintBlockW = 46;
  doc.setFillColor(...mintBg);
  doc.rect(margin + contentW - mintBlockW, y + 0.4, mintBlockW - 0.4, netBarH - 0.4, "F");
  doc.setTextColor(...mintText);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(money(figures.net), pageW - margin - 3, y + 7.6, { align: "right" });
  hair(margin, y + netBarH, margin + contentW, y + netBarH);
  doc.setTextColor(...muted);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  words.forEach((line, index) => {
    doc.text(line, pageW - margin - 3, y + netBarH + 3.6 + index * 3.2, { align: "right" });
  });
  hair(margin, y + netBarH + wordsH, margin + contentW, y + netBarH + wordsH);
  employerLines.forEach(([label, value, weight], index) => {
    const top = y + netBarH + wordsH + index * employerRowH;
    if (index > 0) hair(margin, top, margin + contentW, top);
    const baseline = top + employerRowH - 1.5;
    doc.setTextColor(...ink);
    doc.setFont("helvetica", weight === "bold" ? "bold" : "normal");
    doc.setFontSize(7.2);
    doc.text(label, margin + 3, baseline);
    doc.text(value, pageW - margin - 3, baseline, { align: "right" });
  });
  y += payableH + 3;

  const estimatedTds = payslipEstimatedTdsCopy(
    Math.max(projection.tax.ytdTdsEstimated, ctx.ytdTdsEstimated ?? 0),
    money,
  );
  const ytdRows: Array<[string, string]> = [
    ["Total Earnings", moneyOrBlank(ctx.ytdEarnings)],
    ["Total Deductions", moneyOrBlank(ytdDeductions)],
    ["Net Salary Paid", moneyOrBlank(ytdNet)],
    [estimatedTds.ytdTaxDeductionLabel, money(projection.tax.ytdTds)],
  ];
  if (estimatedTds.estimatedLineLabel) {
    ytdRows.push([estimatedTds.estimatedLineLabel, money(estimatedTds.estimatedAmount)]);
  }
  ytdRows.push(
    ["PF (Employee)", moneyOrBlank(ctx.ytdPf)],
    ["Professional Tax", moneyOrBlank(ctx.ytdProfessionalTax)],
  );
  const taxRows: Array<[string, string]> = [
    ["Annual Gross Salary", money(projection.tax.annualGross)],
    ["Standard Deduction", money(projection.tax.standardDeduction)],
    ["HRA Exemption", money(projection.tax.hraExemption)],
    ["Section 80C", money(projection.tax.section80C)],
    ["Section 80D", money(projection.tax.section80D)],
    ["Taxable Income", money(projection.tax.taxableIncome)],
    ["Estimated Annual Tax", money(projection.tax.estimatedAnnualTax)],
    [estimatedTds.taxSummaryYtdLabel, money(projection.tax.ytdTds)],
  ];
  if (estimatedTds.estimatedLineLabel) {
    taxRows.push([estimatedTds.estimatedLineLabel, money(estimatedTds.estimatedAmount)]);
  }
  taxRows.push(["Balance TDS", money(projection.tax.balanceTds)]);
  const columns: Array<{ title: string; subtitle: string; rows: Array<[string, string]> }> = [
    {
      title: "Year To Date",
      subtitle: (ctx.ytdLabel || ctx.yearLabel || "").trim(),
      rows: ytdRows,
    },
    {
      title: "Annual Projection",
      subtitle: ctx.projectionLabel || ctx.yearLabel,
      rows: [
        ["Projected Earnings", money(projection.earnings)],
        ["Projected Deductions", money(projection.deductions)],
        ["Projected Net Salary", money(projection.net)],
        ["Projected TDS", money(projection.tdsYear)],
        ["Balance Months", String(ctx.monthsLeft)],
        ["Estimated Remaining TDS", money(projection.nextTds)],
        [
          "Estimated Remaining Net",
          projection.nextNet == null ? "—" : money(projection.nextNet),
        ],
      ],
    },
    {
      title: "Tax Summary",
      subtitle: "",
      rows: taxRows,
    },
  ];
  const columnGap = 3;
  const columnW = (contentW - columnGap * 2) / 3;
  const columnHeadH = 7.4;
  const columnRowH = 3.9;
  const columnRows = Math.max(...columns.map((column) => column.rows.length));
  const columnH = columnHeadH + columnRows * columnRowH + 1.5;
  ensure(columnH + 2);
  columns.forEach((column, index) => {
    const x = margin + index * (columnW + columnGap);
    box(x, y, columnW, columnH);
    doc.setFillColor(...headBg);
    doc.rect(x + 0.3, y + 0.3, columnW - 0.6, columnHeadH - 0.3, "F");
    hair(x, y + columnHeadH, x + columnW, y + columnHeadH);
    doc.setTextColor(...ink);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.text(fitText(doc, column.title, columnW - 4), x + 2, y + 3.4);
    if (column.subtitle) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(5.6);
      doc.setTextColor(...muted);
      doc.text(fitText(doc, column.subtitle, columnW - 4), x + 2, y + 6.6);
    }
    for (let rowIndex = 0; rowIndex < column.rows.length; rowIndex += 1) {
      const top = y + columnHeadH + rowIndex * columnRowH;
      const row = column.rows[rowIndex];
      const baseline = top + columnRowH - 1.3;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6);
      doc.setTextColor(...muted);
      doc.text(fitText(doc, row[0], columnW * 0.58), x + 2, baseline);
      doc.setTextColor(...ink);
      doc.text(fitText(doc, row[1], columnW * 0.4), x + columnW - 2, baseline, { align: "right" });
    }
  });
  y += columnH + 3;

  const nextRows = ctx.nextMonths;
  const nextHeadH = 5.6;
  const nextRowH = 4.2;
  const nextBody = Math.max(nextRows.length, 1) + 1;
  const nextH = nextHeadH + nextBody * nextRowH;
  ensure(nextH + 2);
  box(margin, y, contentW, nextH);
  doc.setFillColor(...headBg);
  doc.rect(margin + 0.3, y + 0.3, contentW - 0.6, nextHeadH - 0.2, "F");
  hair(margin, y + nextHeadH, margin + contentW, y + nextHeadH);
  doc.setTextColor(...ink);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.2);
  doc.text("Next Months TDS", margin + 3, y + nextHeadH - 1.8);
  doc.setTextColor(...muted);
  doc.text("Amount", margin + contentW - 3, y + nextHeadH - 1.8, { align: "right" });
  const nextSchedule =
    projection.nextTdsSchedule && projection.nextTdsSchedule.length === nextRows.length
      ? projection.nextTdsSchedule
      : distributeExactRupees(
          projection.nextTds,
          Math.max(ctx.monthsLeft, nextRows.length || 0),
        ).slice(0, nextRows.length);
  const nextShownTotal = nextSchedule.reduce((sum, amount) => sum + amount, 0);
  if (!nextRows.length) {
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...ink);
    doc.text("—", margin + 3, y + nextHeadH + nextRowH - 1.5);
  } else {
    nextRows.forEach((key, index) => {
      const top = y + nextHeadH + index * nextRowH;
      if (index > 0) hair(margin, top, margin + contentW, top);
      const baseline = top + nextRowH - 1.5;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.2);
      doc.setTextColor(...ink);
      doc.text(monthName(key), margin + 3, baseline);
      doc.text(money(nextSchedule[index] ?? 0), margin + contentW - 3, baseline, {
        align: "right",
      });
    });
  }
  const totalTop = y + nextHeadH + Math.max(nextRows.length, 1) * nextRowH;
  doc.setFillColor(...headBg);
  doc.rect(margin + 0.3, totalTop, contentW - 0.6, nextRowH - 0.25, "F");
  hair(margin, totalTop, margin + contentW, totalTop);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.2);
  doc.setTextColor(...ink);
  doc.text("Total", margin + 3, totalTop + nextRowH - 1.5);
  doc.text(money(nextShownTotal), margin + contentW - 3, totalTop + nextRowH - 1.5, {
    align: "right",
  });
  y += nextH + 3;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  doc.setTextColor(...muted);
  const baseNotes = [
    "This is a system generated payslip and does not require a signature.",
    "Salary is processed based on attendance and company policies.",
    "Tax calculations are based on current declarations and may change subject to actual investments.",
    "For any discrepancies, contact HR within 7 days.",
  ];
  const notes = estimatedTds.auditNote
    ? [...baseNotes.slice(0, 3), estimatedTds.auditNote, baseNotes[3]]
    : baseNotes;
  hair(margin, y, pageW - margin, y);
  y += 3.5;
  for (const note of notes) {
    const lines = doc.splitTextToSize(note, contentW);
    ensure(lines.length * 2.9 + 0.4);
    doc.text(lines, margin, y);
    y += lines.length * 2.9;
  }
  doc.setTextColor(0);
}

type PayslipLogoImage = { dataUrl: string; width: number; height: number };

function readLogoSize(dataUrl: string): Promise<{ width: number; height: number }> {
  if (typeof Image === "undefined") {
    return Promise.resolve({ width: 1, height: 1 });
  }
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () =>
      resolve({
        width: image.naturalWidth || 1,
        height: image.naturalHeight || 1,
      });
    image.onerror = () => resolve({ width: 1, height: 1 });
    image.src = dataUrl;
  });
}

async function resolvePayslipLogo(logoUrl: string): Promise<PayslipLogoImage | null> {
  const source = logoUrl.trim();
  if (!source) return null;
  const dataUrl = source.startsWith("data:image")
    ? source
    : await loadPdfImageDataUrl(source);
  if (!dataUrl) return null;
  const size = await readLogoSize(dataUrl);
  return { dataUrl, width: size.width, height: size.height };
}

export function createPayslipPdf(
  slip: PayslipRecord,
  ctx: PayslipPdfContext,
  logo: PayslipLogoImage | null = null,
): jsPDF {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  drawSlipPage(doc, slip, ctx, logo);
  return doc;
}

export async function downloadPayslipPdf(
  slip: PayslipRecord,
  ctx: PayslipPdfContext,
  fileName?: string,
): Promise<{ slipId: string; monthTds: number }> {
  const { projection } = buildPayslipView(slip, ctx);
  const logo = await resolvePayslipLogo(ctx.logoUrl);
  const doc = createPayslipPdf(slip, ctx, logo);
  doc.save(fileName || `${slip.payslipCode || "salary-slip"}.pdf`);
  return { slipId: slip.id, monthTds: Math.max(0, Math.round(projection.monthTds)) };
}

export async function downloadPayslipsPdf(
  rows: Array<{ slip: PayslipRecord; ctx: PayslipPdfContext }>,
  fileName: string,
): Promise<Array<{ slipId: string; monthTds: number }>> {
  if (!rows.length) return [];
  const taxRows = rows.map(({ slip, ctx }) => {
    const { projection } = buildPayslipView(slip, ctx);
    return { slipId: slip.id, monthTds: Math.max(0, Math.round(projection.monthTds)) };
  });
  const firstLogo = await resolvePayslipLogo(rows[0].ctx.logoUrl);
  const doc = createPayslipPdf(rows[0].slip, rows[0].ctx, firstLogo);
  for (const row of rows.slice(1)) {
    doc.addPage();
    const logo = await resolvePayslipLogo(row.ctx.logoUrl);
    drawSlipPage(doc, row.slip, row.ctx, logo);
  }
  doc.save(fileName);
  return taxRows;
}
