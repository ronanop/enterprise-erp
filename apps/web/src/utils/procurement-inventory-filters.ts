import type { InventoryStockLedgerRow } from "@/utils/procurement-inventory-report";

/** Filters for the "Stock by product" table. An empty string means "no filter". */
export type StockFilters = {
  vendor: string;
  customer: string;
  salesSpoc: string;
  paymentTerms: string;
  aging: string;
  paymentDue: string;
  invoiceFrom: string;
  invoiceTo: string;
};

export const EMPTY_STOCK_FILTERS: StockFilters = {
  vendor: "",
  customer: "",
  salesSpoc: "",
  paymentTerms: "",
  aging: "",
  paymentDue: "",
  invoiceFrom: "",
  invoiceTo: "",
};

export const AGING_FILTER_OPTIONS = [
  { value: "0-30", label: "0 – 30 days" },
  { value: "31-60", label: "31 – 60 days" },
  { value: "61-90", label: "61 – 90 days" },
  { value: "90+", label: "Over 90 days" },
  { value: "unknown", label: "Aging not known" },
] as const;

export const PAYMENT_DUE_FILTER_OPTIONS = [
  { value: "overdue", label: "Overdue" },
  { value: "next7", label: "Due in next 7 days" },
  { value: "later", label: "Due later" },
  { value: "none", label: "No due date" },
] as const;

export function countActiveStockFilters(filters: StockFilters): number {
  return Object.values(filters).filter((value) => value.trim() !== "").length;
}

/** Local calendar day as YYYY-MM-DD (the format the ledger rows use for dates). */
export function localIsoDay(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(isoDay: string, days: number): string {
  const [year, month, day] = isoDay.split("-").map(Number);
  return localIsoDay(new Date(year, month - 1, day + days));
}

/** Distinct, sorted, non-empty values of one text column (the "-" placeholder is skipped). */
export function distinctStockValues(
  rows: readonly InventoryStockLedgerRow[],
  pick: (row: InventoryStockLedgerRow) => string,
): string[] {
  const values = new Set<string>();
  for (const row of rows) {
    const value = pick(row).trim();
    if (value && value !== "-") values.add(value);
  }
  return [...values].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

function matchesAging(ageingDays: number | null, bucket: string): boolean {
  if (bucket === "unknown") return ageingDays == null;
  if (ageingDays == null) return false;
  if (bucket === "0-30") return ageingDays <= 30;
  if (bucket === "31-60") return ageingDays > 30 && ageingDays <= 60;
  if (bucket === "61-90") return ageingDays > 60 && ageingDays <= 90;
  if (bucket === "90+") return ageingDays > 90;
  return true;
}

function matchesPaymentDue(dueDay: string | null, mode: string, today: string): boolean {
  if (mode === "none") return !dueDay;
  if (!dueDay) return false;
  if (mode === "overdue") return dueDay < today;
  if (mode === "next7") return dueDay >= today && dueDay <= addDays(today, 7);
  if (mode === "later") return dueDay > addDays(today, 7);
  return true;
}

export function filterStockLedgerRows(
  rows: readonly InventoryStockLedgerRow[],
  filters: StockFilters,
  today: string = localIsoDay(),
): InventoryStockLedgerRow[] {
  if (countActiveStockFilters(filters) === 0) return [...rows];
  return rows.filter((row) => {
    if (filters.vendor && row.vendorName !== filters.vendor) return false;
    if (filters.customer && row.customerName !== filters.customer) return false;
    if (filters.salesSpoc && row.salesSpoc !== filters.salesSpoc) return false;
    if (filters.paymentTerms && row.paymentTerms !== filters.paymentTerms) return false;
    if (filters.aging && !matchesAging(row.ageingDays, filters.aging)) return false;
    if (filters.paymentDue && !matchesPaymentDue(row.paymentDueDate, filters.paymentDue, today)) {
      return false;
    }
    if (filters.invoiceFrom && (!row.invoiceDate || row.invoiceDate < filters.invoiceFrom)) {
      return false;
    }
    if (filters.invoiceTo && (!row.invoiceDate || row.invoiceDate > filters.invoiceTo)) {
      return false;
    }
    return true;
  });
}

/** Sum of the finance cost column; rows without a known aging count as 0. */
export function totalStockFinanceCost(rows: readonly InventoryStockLedgerRow[]): number {
  const total = rows.reduce((sum, row) => sum + (row.financeCost ?? 0), 0);
  return Math.round(total * 100) / 100;
}
