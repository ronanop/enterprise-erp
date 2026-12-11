import { triggerBlobDownload } from "@/lib/safe-attachment";
import { apiClient, apiGetBlob, apiUpload } from "@/services/api-client";

/**
 * Finance payables / receivables derived from procurement:
 * - payable: a PO with a posted GRN (due = GRN date + PO payment terms)
 * - receivable: Accounts invoice generation (due = invoice date + customer payment terms)
 *
 * Finance records payments (to vendors) and receipts (from customers) against them, each
 * with proof document(s). Cash + TDS together close a document.
 */
const OBLIGATIONS_API = "/finance/obligations";

export type ObligationKind = "payable" | "receivable";
export type ObligationStatus = "overdue" | "due_soon" | "upcoming" | "received" | "paid";
export type SettlementStatus = "pending" | "partial" | "settled";
export type PartyKind = "customer" | "vendor";

export const SETTLEMENT_BANK_OPTIONS = ["ICICI-428", "ICICI-427", "BOB-006"] as const;
export type SettlementBankCode = (typeof SETTLEMENT_BANK_OPTIONS)[number];

export type ObligationRow = {
  id: string;
  kind: ObligationKind;
  /** Company PO for payables; customer PO for receivables. */
  po_number: string;
  /** GRN number for payables; customer invoice number for receivables. */
  document_number: string;
  /** Vendor invoice for payables; unused for receivables. */
  secondary_reference: string | null;
  /** Our company PO. */
  company_po_number?: string | null;
  /** Customer invoice date (AR) or vendor invoice date (AP). */
  invoice_date?: string | null;
  party_name: string;
  sales_employee_name?: string | null;
  /** Issuing company entity code (CDT / CT / CMT). */
  entity_code?: string | null;
  /** Human-readable company entity from Create PO. */
  company_entity?: string | null;
  party_key: string;
  reference_date: string;
  delivered_on?: string | null;
  terms_label: string | null;
  terms_days: number | null;
  due_date: string | null;
  days_to_due: number | null;
  status: ObligationStatus;
  amount: number | null;
  amount_base: number | null;
  currency_code: string;
  settled_amount: number;
  settled_amount_base: number;
  tds_amount?: number;
  tds_amount_base?: number;
  outstanding_amount: number | null;
  outstanding_amount_base: number | null;
  settlement_status: SettlementStatus;
  settlement_count: number;
  last_settled_on: string | null;
  /** Proof file names on settlements for this document. */
  proof_document_names?: string[];
  /** Banks used when paid / received. */
  bank_codes?: string[];
};

export type ObligationSideSummary = {
  count: number;
  total_amount: number;
  settled_amount: number;
  settled_count: number;
  outstanding_amount: number;
  overdue_count: number;
  overdue_amount: number;
  due_soon_count: number;
  due_soon_amount: number;
  no_terms_count: number;
  no_terms_amount: number;
  not_due_amount: number;
  overdue_0_30_amount: number;
  overdue_31_60_amount: number;
  overdue_60_plus_amount: number;
  unvalued_count: number;
};

export type MonthlyFlow = { month: string; paid: number; received: number };

export type ObligationSummary = {
  as_of: string;
  payables: ObligationSideSummary;
  receivables: ObligationSideSummary;
  net_position: number;
  monthly: MonthlyFlow[];
};

export type SettlementRow = {
  id: string;
  kind: ObligationKind;
  obligation_id: string;
  po_number: string;
  document_number: string;
  party_name: string;
  party_key: string;
  amount: number;
  amount_base: number;
  tds_amount?: number;
  tds_amount_base?: number;
  bank_code?: string | null;
  currency_code: string;
  settled_on: string;
  reference: string | null;
  remarks: string | null;
  document_name: string;
  created_at: string | null;
};

export type PartySummary = {
  key: string;
  kind: PartyKind;
  name: string;
  document_count: number;
  open_count: number;
  total_amount: number;
  settled_amount: number;
  tds_amount?: number;
  outstanding_amount: number;
  overdue_count: number;
  overdue_amount: number;
  unvalued_count: number;
  sales_employee_name?: string | null;
  entity_code?: string | null;
  company_entity?: string | null;
  last_settled_on: string | null;
  next_due_date: string | null;
};

export type PartyDetail = {
  party: PartySummary;
  obligations: ObligationRow[];
  settlements: SettlementRow[];
};

export async function listPayables(): Promise<ObligationRow[]> {
  const res = await apiClient<ObligationRow[]>(`${OBLIGATIONS_API}/payables`);
  return res.data ?? [];
}

export async function listReceivables(): Promise<ObligationRow[]> {
  const res = await apiClient<ObligationRow[]>(`${OBLIGATIONS_API}/receivables`);
  return res.data ?? [];
}

export async function listObligations(): Promise<ObligationRow[]> {
  const res = await apiClient<ObligationRow[]>(`${OBLIGATIONS_API}/list`);
  return res.data ?? [];
}

export type ObligationDateRange = {
  /** YYYY-MM-DD inclusive start (optional). */
  fromDate?: string;
  /** YYYY-MM-DD inclusive end / as-of (optional). */
  toDate?: string;
};

function dateRangeQuery(range?: ObligationDateRange): Record<string, string> | undefined {
  if (!range) return undefined;
  const query: Record<string, string> = {};
  if (range.fromDate) query.from_date = range.fromDate;
  if (range.toDate) query.to_date = range.toDate;
  return Object.keys(query).length ? query : undefined;
}

export async function getObligationSummary(
  range?: ObligationDateRange,
): Promise<ObligationSummary> {
  const res = await apiClient<ObligationSummary>(`${OBLIGATIONS_API}/summary`, {
    query: dateRangeQuery(range),
  });
  if (!res.data) throw new Error("Summary is not available");
  return res.data;
}

const KIND_PATH: Record<ObligationKind, string> = {
  payable: "payables",
  receivable: "receivables",
};

export async function listSettlements(kind: ObligationKind): Promise<SettlementRow[]> {
  const res = await apiClient<SettlementRow[]>(`${OBLIGATIONS_API}/${KIND_PATH[kind]}/settlements`);
  return res.data ?? [];
}

export type RecordSettlementInput = {
  /** YYYY-MM-DD */
  settledOn: string;
  /** Cash paid / received. Omit to settle remaining after TDS. */
  amount?: number | null;
  /** TDS withheld — counts toward closing the document with cash. */
  tdsAmount?: number | null;
  bankCode?: string | null;
  reference?: string;
  remarks?: string;
  /** One or more proof documents. */
  files: File[];
};

/** Mark (part of) a payable as paid / a receivable as received, with proof document(s). */
export async function recordSettlement(
  kind: ObligationKind,
  obligationId: string,
  input: RecordSettlementInput,
): Promise<ObligationRow> {
  const form = new FormData();
  form.append("settled_on", input.settledOn);
  if (input.amount != null && Number.isFinite(input.amount)) {
    form.append("amount", String(input.amount));
  }
  if (input.tdsAmount != null && Number.isFinite(input.tdsAmount) && input.tdsAmount > 0) {
    form.append("tds_amount", String(input.tdsAmount));
  }
  if (input.bankCode?.trim()) form.append("bank_code", input.bankCode.trim());
  if (input.reference?.trim()) form.append("reference", input.reference.trim());
  if (input.remarks?.trim()) form.append("remarks", input.remarks.trim());
  for (const file of input.files) {
    form.append("files", file, file.name || "proof");
  }
  const res = await apiUpload<ObligationRow>(
    `${OBLIGATIONS_API}/${KIND_PATH[kind]}/${encodeURIComponent(obligationId)}/settlements`,
    form,
  );
  if (!res.data) throw new Error("The server did not return the updated record");
  return res.data;
}

export async function downloadSettlementDocument(
  kind: ObligationKind,
  settlement: Pick<SettlementRow, "id" | "document_name">,
): Promise<void> {
  const result = await apiGetBlob(
    `${OBLIGATIONS_API}/${KIND_PATH[kind]}/settlements/${encodeURIComponent(settlement.id)}/document`,
    undefined,
    { timeoutMs: 90_000 },
  );
  if (result.kind === "legacy") {
    window.open(result.externalUrl, "_blank", "noopener,noreferrer");
    return;
  }
  if (!result.blob || result.blob.size <= 0) {
    throw new Error("The document is empty or could not be loaded.");
  }
  triggerBlobDownload(result.blob, settlement.document_name || result.filename || "document");
}

const PARTY_PATH: Record<PartyKind, string> = { customer: "customers", vendor: "vendors" };

export async function listParties(
  kind: PartyKind,
  range?: ObligationDateRange,
): Promise<PartySummary[]> {
  const res = await apiClient<PartySummary[]>(`${OBLIGATIONS_API}/${PARTY_PATH[kind]}`, {
    query: dateRangeQuery(range),
  });
  return res.data ?? [];
}

export async function getParty(
  kind: PartyKind,
  key: string,
  range?: ObligationDateRange,
): Promise<PartyDetail> {
  const res = await apiClient<PartyDetail>(
    `${OBLIGATIONS_API}/${PARTY_PATH[kind]}/${encodeURIComponent(key)}`,
    { query: dateRangeQuery(range) },
  );
  if (!res.data) throw new Error("Not found");
  return res.data;
}

export type ObligationImportResult = {
  imported: number;
  created?: number;
  updated?: number;
  matched?: number;
  settlements?: number;
  errors: string[];
  seen_keys?: string[];
};

/** Rows per request — keeps each call well under the web proxy timeout (~30s). */
const IMPORT_BATCH_SIZE = 60;

/**
 * Upload spreadsheet rows into AR / AP (headers match the on-screen table columns).
 * Large sheets are sent in batches; totals are summed and progress is reported.
 */
export async function importObligations(
  kind: ObligationKind,
  rows: Record<string, string | number | boolean | null | undefined>[],
  onProgress?: (done: number, total: number) => void,
): Promise<ObligationImportResult> {
  const total: ObligationImportResult = {
    imported: 0,
    created: 0,
    updated: 0,
    matched: 0,
    settlements: 0,
    errors: [],
  };
  let seenKeys: string[] = [];
  for (let offset = 0; offset < rows.length; offset += IMPORT_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + IMPORT_BATCH_SIZE);
    onProgress?.(offset, rows.length);
    let res;
    try {
      res = await apiClient<ObligationImportResult>(
        `${OBLIGATIONS_API}/${KIND_PATH[kind]}/import`,
        { method: "POST", body: { rows: batch, row_offset: offset, seen_keys: seenKeys } },
      );
    } catch (err) {
      if (offset === 0) throw err;
      const msg = err instanceof Error ? err.message : "request failed";
      throw new Error(
        `Imported ${total.imported} of ${rows.length} rows, then stopped at sheet row ${offset + 2} (${msg}). Re-import the same file to continue — it updates existing rows instead of duplicating them.`,
      );
    }
    const data = res.data;
    if (!data) throw new Error("Import did not return a result");
    total.imported += data.imported ?? 0;
    total.created = (total.created ?? 0) + (data.created ?? 0);
    total.updated = (total.updated ?? 0) + (data.updated ?? 0);
    total.matched = (total.matched ?? 0) + (data.matched ?? 0);
    total.settlements = (total.settlements ?? 0) + (data.settlements ?? 0);
    total.errors.push(...(data.errors ?? []));
    if (data.seen_keys) seenKeys = data.seen_keys;
  }
  onProgress?.(rows.length, rows.length);
  return total;
}

export type ObligationResetResult = {
  deleted_deliveries?: number;
  deleted_settlements?: number;
  cleared_batches?: number;
};

/** Soft-delete AR/AP table data so a fresh Excel import can replace it. */
export async function resetObligations(kind: ObligationKind): Promise<ObligationResetResult> {
  const res = await apiClient<ObligationResetResult>(
    `${OBLIGATIONS_API}/${KIND_PATH[kind]}/reset`,
    { method: "POST" },
  );
  return res.data ?? {};
}
