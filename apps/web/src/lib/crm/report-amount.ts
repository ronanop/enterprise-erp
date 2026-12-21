/** Indian rupee display helpers for CRM report amount columns. */

const AMOUNT_HINT =
  /(amount|revenue|price|freight|charges|budget|grand_total|mrr|arr|unit_cost|sale_value|committed)/i;

const NON_AMOUNT_HINT = /(percent|_pct$|probability|rate|qty|quantity|count|days|revision)/i;

const STAGE_COLUMN_RE = /(^|_)(stage|blueprint_state|quote_stage|current_stage)(_|$)/i;

const DATE_COLUMN_RE =
  /(^|_)(date|at|time|until|closure|close|created|updated|assigned|valid|won|lost|shared)(_|$)/i;
const NON_DATE_COLUMN_RE = /(status|state|stage|code|id$|ids$|pct|percent|amount|name|title|notes)/i;

const INR_FULL = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** True when a report column should render as an orange/green stage badge. */
export function isReportStageColumn(key: string): boolean {
  return STAGE_COLUMN_RE.test(key.trim());
}

/** True when a report column key should render as currency. */
export function isReportAmountColumn(key: string): boolean {
  const k = key.trim().toLowerCase();
  if (!k || NON_AMOUNT_HINT.test(k)) return false;
  return AMOUNT_HINT.test(k);
}

/** True when a report column is date/datetime-like for filter inputs. */
export function isReportDateColumn(key: string): boolean {
  const k = key.trim().toLowerCase();
  if (!k || NON_DATE_COLUMN_RE.test(k)) return false;
  if (/(^|_)(created_at|updated_at|deleted_at|followup_at|meeting_date|end_date|document_date|po_date|expected_close_date|expected_closure_date|assigned_date|converted_at|won_at|lost_at|shared_to_scm_at|valid_until)$/i.test(k)) {
    return true;
  }
  return DATE_COLUMN_RE.test(k);
}

/** Parse a cell into a finite number for Excel export / totals. */
export function parseReportAmountNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const cleaned = value.replace(/[₹,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Format amounts as full INR (en-IN), never compact K / L / C / M.
 * Example: ₹12,50,000.00
 */
export function formatReportAmountInr(value: number): string {
  if (!Number.isFinite(value)) return "-";
  return INR_FULL.format(value);
}

/** Alias kept for tooltips / accessibility — same full INR as the cell value. */
export function formatReportAmountInrFull(value: number): string {
  return formatReportAmountInr(value);
}

export function formatReportCellValue(columnKey: string, value: unknown): string {
  if (value == null) return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";

  if (isReportAmountColumn(columnKey)) {
    const n = parseReportAmountNumber(value);
    if (n != null) return formatReportAmountInr(n);
  }

  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value || "-";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function formatReportCellTitle(columnKey: string, value: unknown): string {
  if (isReportAmountColumn(columnKey)) {
    const n = parseReportAmountNumber(value);
    if (n != null) return formatReportAmountInrFull(n);
  }
  return formatReportCellValue(columnKey, value);
}
