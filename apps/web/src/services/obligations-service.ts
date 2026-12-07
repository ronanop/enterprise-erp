import { triggerBlobDownload } from "@/lib/safe-attachment";
import { apiClient, apiGetBlob, apiUpload } from "@/services/api-client";

/**
 * Finance payables / receivables derived from procurement:
 * - payable: a PO with a posted GRN (due = GRN date + PO payment terms)
 * - receivable: a delivery marked Delivered (due = delivered date + customer payment terms)
 *
 * Finance records payments (to vendors) and receipts (from customers) against them, each
 * with a proof document. Procurement's Delivery Status screen only reads the result.
 */
const OBLIGATIONS_API = "/finance/obligations";

export type ObligationKind = "payable" | "receivable";
export type ObligationStatus = "overdue" | "due_soon" | "upcoming" | "no_terms" | "settled";
export type SettlementStatus = "pending" | "partial" | "settled";
export type PartyKind = "customer" | "vendor";

export type ObligationRow = {
  id: string;
  kind: ObligationKind;
  po_number: string;
  document_number: string;
  secondary_reference: string | null;
  party_name: string;
  party_key: string;
  reference_date: string;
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
  outstanding_amount: number | null;
  outstanding_amount_base: number | null;
  settlement_status: SettlementStatus;
  settlement_count: number;
  last_settled_on: string | null;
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
  outstanding_amount: number;
  overdue_count: number;
  overdue_amount: number;
  unvalued_count: number;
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

export async function getObligationSummary(): Promise<ObligationSummary> {
  const res = await apiClient<ObligationSummary>(`${OBLIGATIONS_API}/summary`);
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
  /** Omit to settle whatever is still outstanding. */
  amount?: number | null;
  reference?: string;
  remarks?: string;
  /** Proof of payment / receipt (required). */
  file: File;
};

/** Mark (part of) a payable as paid / a receivable as received, with the proof document. */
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
  if (input.reference?.trim()) form.append("reference", input.reference.trim());
  if (input.remarks?.trim()) form.append("remarks", input.remarks.trim());
  form.append("file", input.file, input.file.name || "proof");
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

export async function listParties(kind: PartyKind): Promise<PartySummary[]> {
  const res = await apiClient<PartySummary[]>(`${OBLIGATIONS_API}/${PARTY_PATH[kind]}`);
  return res.data ?? [];
}

export async function getParty(kind: PartyKind, key: string): Promise<PartyDetail> {
  const res = await apiClient<PartyDetail>(
    `${OBLIGATIONS_API}/${PARTY_PATH[kind]}/${encodeURIComponent(key)}`,
  );
  if (!res.data) throw new Error("Not found");
  return res.data;
}
