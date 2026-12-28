/** Client-side CRM report runtime: filters, search, sort, pagination. */

import { formatReportCellValue } from "@/lib/crm/report-amount";
import type { CrmReportFilter } from "@/services/crm-reports-service";

export type ReportFilterOp =
  | "eq"
  | "neq"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "is_empty"
  | "is_not_empty"
  | "in"
  | "gte"
  | "lte"
  | "in_month"
  | "in_year";

export type ReportFilterDraft = {
  id: string;
  field: string;
  op: ReportFilterOp;
  value: string;
};

export const REPORT_FILTER_OPS: { value: ReportFilterOp; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "is", needsValue: true },
  { value: "neq", label: "isn't", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "not_contains", label: "doesn't contain", needsValue: true },
  { value: "starts_with", label: "starts with", needsValue: true },
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "is_not_empty", label: "is not empty", needsValue: false },
  { value: "gte", label: "on/after (≥)", needsValue: true },
  { value: "lte", label: "on/before (≤)", needsValue: true },
  { value: "in_month", label: "in month (YYYY-MM)", needsValue: true },
  { value: "in_year", label: "in year (YYYY)", needsValue: true },
];

export const REPORT_DATE_FILTER_OPS: { value: ReportFilterOp; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "on day", needsValue: true },
  { value: "gte", label: "on/after", needsValue: true },
  { value: "lte", label: "on/before", needsValue: true },
  { value: "in_month", label: "in month", needsValue: true },
  { value: "in_year", label: "in year", needsValue: true },
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "is_not_empty", label: "is not empty", needsValue: false },
];

export const REPORT_PAGE_SIZES = [50, 100, 200, 500, 2000] as const;

export function newReportFilterDraft(partial?: Partial<ReportFilterDraft>): ReportFilterDraft {
  return {
    id: `f_${Math.random().toString(36).slice(2, 10)}`,
    field: partial?.field ?? "",
    op: partial?.op ?? "contains",
    value: partial?.value ?? "",
  };
}

export function draftsToFilters(drafts: ReportFilterDraft[]): CrmReportFilter[] {
  const out: CrmReportFilter[] = [];
  for (const d of drafts) {
    if (!d.field.trim()) continue;
    const needsValue = REPORT_FILTER_OPS.find((o) => o.value === d.op)?.needsValue ?? true;
    if (needsValue && !String(d.value ?? "").trim()) continue;
    out.push({
      field: d.field.trim(),
      op: d.op,
      value: needsValue ? d.value.trim() : null,
    });
  }
  return out;
}

export function filtersToDrafts(filters: CrmReportFilter[] | undefined | null): ReportFilterDraft[] {
  if (!filters?.length) return [newReportFilterDraft()];
  return filters.map((f) =>
    newReportFilterDraft({
      field: f.field,
      op: (f.op as ReportFilterOp) || "eq",
      value:
        f.value == null
          ? ""
          : Array.isArray(f.value)
            ? f.value.join(", ")
            : typeof f.value === "boolean"
              ? f.value
                ? "true"
                : "false"
              : String(f.value),
    }),
  );
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value).trim();
}

function isEmpty(value: unknown): boolean {
  return cellText(value) === "";
}

function parseComparable(raw: unknown): number | Date | string | null {
  if (raw == null) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  const text = cellText(raw);
  if (!text) return null;
  const asNum = Number(text.replaceAll(",", ""));
  if (Number.isFinite(asNum) && /^-?\d+(\.\d+)?$/.test(text.replaceAll(",", ""))) return asNum;
  const asDate = Date.parse(text);
  if (!Number.isNaN(asDate)) return new Date(asDate);
  return text.toLowerCase();
}

function compareValues(a: unknown, b: unknown): number {
  const left = parseComparable(a);
  const right = parseComparable(b);
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" });
}

function rowMatchesFilter(row: Record<string, unknown>, filter: CrmReportFilter): boolean {
  const actual = row[filter.field];
  const op = filter.op;
  const expected = filter.value;

  if (op === "is_empty") return isEmpty(actual);
  if (op === "is_not_empty") return !isEmpty(actual);

  const left = cellText(actual).toLowerCase();
  const right = Array.isArray(expected)
    ? expected.map((v) => cellText(v).toLowerCase()).filter(Boolean)
    : cellText(expected).toLowerCase();

  if (op === "in") {
    const set = Array.isArray(right) ? new Set(right) : new Set(String(right).split(",").map((s) => s.trim()).filter(Boolean));
    return set.has(left);
  }
  if (op === "contains") return Boolean(right) && left.includes(String(right));
  if (op === "not_contains") return !right || !left.includes(String(right));
  if (op === "starts_with") return Boolean(right) && left.startsWith(String(right));
  if (op === "neq") return left !== String(right);
  if (op === "gte") return compareValues(actual, expected) >= 0;
  if (op === "lte") return compareValues(actual, expected) <= 0;
  if (op === "in_month" || op === "in_year") {
    const actualDate = parseComparable(actual);
    if (!(actualDate instanceof Date) && typeof actualDate !== "string") return false;
    const iso =
      actualDate instanceof Date
        ? actualDate.toISOString().slice(0, 10)
        : cellText(actualDate).slice(0, 10);
    const needle = cellText(expected);
    if (op === "in_year") {
      const year = needle.slice(0, 4);
      return Boolean(year) && iso.startsWith(year);
    }
    const month = needle.slice(0, 7);
    return Boolean(month) && iso.startsWith(month);
  }
  return left === String(right);
}

export function applyReportFilters(
  rows: Record<string, unknown>[],
  filters: CrmReportFilter[],
): Record<string, unknown>[] {
  if (!filters.length) return rows;
  return rows.filter((row) => filters.every((f) => rowMatchesFilter(row, f)));
}

export function applyReportSearch(
  rows: Record<string, unknown>[],
  columns: { key: string }[],
  query: string,
): Record<string, unknown>[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) =>
    columns.some((col) => {
      const raw = row[col.key];
      const display = formatReportCellValue(col.key, raw).toLowerCase();
      return display.includes(q) || cellText(raw).toLowerCase().includes(q);
    }),
  );
}

export function sortReportRows(
  rows: Record<string, unknown>[],
  sortKey: string | null,
  sortDir: "asc" | "desc",
): Record<string, unknown>[] {
  if (!sortKey) return rows;
  const sorted = [...rows].sort((a, b) => compareValues(a[sortKey], b[sortKey]));
  return sortDir === "desc" ? sorted.reverse() : sorted;
}

export function paginateReportRows<T>(
  rows: T[],
  page: number,
  pageSize: number,
): { pageRows: T[]; page: number; pageCount: number; from: number; to: number } {
  const size = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const start = (safePage - 1) * size;
  const pageRows = rows.slice(start, start + size);
  const from = rows.length === 0 ? 0 : start + 1;
  const to = start + pageRows.length;
  return { pageRows, page: safePage, pageCount, from, to };
}

export function formatRelativeUpdated(iso: string | Date | null | undefined, now = new Date()): string {
  if (!iso) return "Not updated yet";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not updated yet";
  const diffSec = Math.max(0, Math.floor((now.getTime() - d.getTime()) / 1000));
  if (diffSec < 45) return "Updated less than a minute ago";
  if (diffSec < 3600) {
    const m = Math.floor(diffSec / 60);
    return `Updated ${m} minute${m === 1 ? "" : "s"} ago`;
  }
  if (diffSec < 86400) {
    const h = Math.floor(diffSec / 3600);
    return `Updated ${h} hour${h === 1 ? "" : "s"} ago`;
  }
  const days = Math.floor(diffSec / 86400);
  return `Updated ${days} day${days === 1 ? "" : "s"} ago`;
}

const DETAIL_HREF: Record<string, (id: string) => string> = {
  companies: (id) => `/crm/companies/${id}`,
  leads: (id) => `/crm/leads/${id}`,
  opportunities: (id) => `/crm/opportunities/${id}`,
  quotes: (id) => `/crm/quotes/${id}`,
  ovf: (id) => `/crm/ovf/${id}`,
  contacts: (id) => `/crm/contacts/${id}`,
  meetings: (id) => `/crm/meetings/${id}`,
  customer_followups: (id) => `/crm/followups/${id}`,
  products: (id) => `/crm/products/${id}`,
};

export function reportRecordHref(moduleKey: string, row: Record<string, unknown>): string | null {
  const id = cellText(row._record_id || row.id);
  if (!id) return null;
  const build = DETAIL_HREF[moduleKey];
  return build ? build(id) : null;
}

/** Stable id for report row selection / drag reorder. */
export function reportRowId(row: Record<string, unknown>, fallbackIndex: number): string {
  const id = cellText(row._record_id || row.id);
  return id || `row:${fallbackIndex}`;
}

/** Keep prior order for ids that still exist; append newcomers at the end. */
export function mergePreservedOrder(preferred: string[], available: string[]): string[] {
  const avail = new Set(available);
  const kept = preferred.filter((id) => avail.has(id));
  const keptSet = new Set(kept);
  for (const id of available) {
    if (!keptSet.has(id)) kept.push(id);
  }
  return kept;
}

/** Move one item in a list (columns or rows). */
export function moveListItem<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex || fromIndex >= items.length) {
    return items;
  }
  const next = [...items];
  const [item] = next.splice(fromIndex, 1);
  if (item === undefined) return items;
  const clampedTo = Math.min(Math.max(0, toIndex), next.length);
  next.splice(clampedTo, 0, item);
  return next;
}

/**
 * Move a block of selected ids so they land starting at ``targetId``.
 * Used for multi-select row drag.
 */
export function moveListBlock(order: string[], movingIds: readonly string[], targetId: string): string[] {
  const movingSet = new Set(movingIds);
  if (movingSet.size === 0 || !order.includes(targetId)) return order;
  const moving = order.filter((id) => movingSet.has(id));
  if (moving.length === 0) return order;
  const rest = order.filter((id) => !movingSet.has(id));
  let insertAt = rest.indexOf(targetId);
  if (insertAt < 0) {
    // Target was part of the moving block — insert where it sat among remaining.
    const originalIndex = order.indexOf(targetId);
    insertAt = order.slice(0, originalIndex).filter((id) => !movingSet.has(id)).length;
  }
  return [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
}
