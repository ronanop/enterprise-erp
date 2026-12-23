import { listSheetTrackers } from "@/services/sheet-tracker-service";
import { getAccessToken } from "@/lib/auth";
import { cachedFetch, invalidateClientCache, peekCachedValue } from "@/lib/client-cache";
import { isInlineSafeAttachment, triggerBlobDownload } from "@/lib/safe-attachment";
import {
  ApiClientError,
  apiClient,
  apiGetBlob,
  apiUpload,
  downloadApiFile,
  resourceService,
} from "@/services/api-client";
import { env, getApiUrl } from "@/utils/env";
import { normalizeIndianState } from "@/utils/indian-states";

/** Short TTL so tab switches reuse in-flight / recent list responses. */
const PROCUREMENT_LIST_TTL_MS = 300_000;

export const PROCUREMENT_INVENTORY_CACHE_KEY = "erp.procurement.inventory";
export const PROCUREMENT_OVERVIEW_CACHE_KEY = "erp.procurement.overview";
export const PROCUREMENT_SCM_QUEUE_CACHE_KEY = "erp.procurement.scm-queue.v2";
export const PROCUREMENT_ORDERS_CACHE_KEY = "erp.procurement.orders";
export const PROCUREMENT_VENDOR_POS_CACHE_KEY = "erp.procurement.vendor-pos";
export const PROCUREMENT_VENDOR_OPTIONS_CACHE_KEY = "erp.procurement.vendor-options";

export function scmOvfPreviewCacheKey(ovfId: string): string {
  return `erp.procurement.scm-ovf:${ovfId.trim()}`;
}

export function peekScmOvfPreviewFromCache(ovfId: string): ScmOvfPreview | null {
  return peekCachedValue<ScmOvfPreview>(scmOvfPreviewCacheKey(ovfId));
}

export function invalidateScmOvfPreviewCache(ovfId?: string): void {
  if (ovfId?.trim()) {
    invalidateClientCache(scmOvfPreviewCacheKey(ovfId));
    return;
  }
  invalidateClientCache("erp.procurement.scm-ovf:");
}

export function peekProcurementInventoryFromCache(): ProcurementInventoryRow[] | null {
  return peekCachedValue<ProcurementInventoryRow[]>(PROCUREMENT_INVENTORY_CACHE_KEY);
}

export function invalidateProcurementListCache(): void {
  invalidateClientCache("erp.procurement.");
}

/**
 * Warm list APIs before navigation (hover / focus on workspace tabs). Failures are ignored.
 *
 * Prefetches run strictly one at a time (FIFO) and de-duplicate by label. Firing them in
 * parallel starved the real page request: every heavy list (queue, orders, vendor-POs,
 * inventory) competed for the same API workers + DB connections.
 */
const prefetchQueue: Array<{ label: string; run: () => Promise<unknown> }> = [];
const prefetchQueued = new Set<string>();
let prefetchRunning = false;

function drainPrefetchQueue(): void {
  if (prefetchRunning) return;
  const next = prefetchQueue.shift();
  if (!next) return;
  prefetchRunning = true;
  void next
    .run()
    .catch(() => {
      /* Prefetch only; pages show errors when they await the same cached key. */
    })
    .finally(() => {
      prefetchQueued.delete(next.label);
      prefetchRunning = false;
      drainPrefetchQueue();
    });
}

function prefetchQuiet(label: string, run: () => Promise<unknown>): void {
  if (prefetchQueued.has(label)) return;
  prefetchQueued.add(label);
  prefetchQueue.push({ label, run });
  drainPrefetchQueue();
}

export function prefetchProcurementTab(href: string): void {
  const path = (href.split("?")[0] ?? href).replace(/\/$/, "") || "/";
  if (path === "/procurement") {
    prefetchQuiet("overview", () => loadProcurementOverview());
    prefetchQuiet("inventory", () => listProcurementInventory());
    return;
  }
  if (path === "/procurement/scm" || path.startsWith("/procurement/scm/")) {
    prefetchQuiet("scm-queue", () => listScmQueue());
    prefetchQuiet("vendors", () => listVendorOptions());
    return;
  }
  if (path === "/procurement/orders" || path.startsWith("/procurement/orders/")) {
    prefetchQuiet("orders", () => listPurchaseOrders());
    prefetchQuiet("vendors", () => listVendorOptions());
    return;
  }
  if (path === "/procurement/grns") {
    prefetchQuiet("vendor-pos", () => listVendorPos());
    prefetchQuiet("vendors", () => listVendorOptions());
    return;
  }
  if (path === "/procurement/delivery-challan" || path.startsWith("/procurement/delivery-challan/")) {
    prefetchQuiet("vendor-pos", () => listVendorPos());
    prefetchQuiet("orders", () => listPurchaseOrders());
    prefetchQuiet("vendors", () => listVendorOptions());
    return;
  }
  if (path === "/procurement/delivery-status" || path.startsWith("/procurement/delivery-status/")) {
    prefetchQuiet("orders", () => listPurchaseOrders());
    prefetchQuiet("vendors", () => listVendorOptions());
    return;
  }
  if (path === "/procurement/correspondence") {
    prefetchQuiet("correspondence", () => listScmCorrespondence());
    return;
  }
  if (path === "/procurement/vendors") {
    prefetchQuiet("vendors", () => listVendorOptions());
    prefetchQuiet("orders", () => listPurchaseOrders());
    return;
  }
  if (path === "/procurement/inventory") {
    prefetchQuiet("inventory", () => listProcurementInventory());
    prefetchQuiet("vendors", () => listVendorOptions());
    prefetchQuiet("orders", () => listPurchaseOrders());
    return;
  }
  if (path === "/procurement/tracker") {
    prefetchQuiet("trackers", () => listSheetTrackers());
  }
}

export type ProcurementRow = Record<string, unknown>;

export type ProcurementOverview = {
  scmQueue: ProcurementRow[];
  orders: ProcurementRow[];
  grns: ProcurementRow[];
  invoices: ProcurementRow[];
  vendorPos: ProcurementRow[];
  errors: string[];
  statusCodes: number[];
  partial: boolean;
};

function normalizeRows(data: unknown): ProcurementRow[] {
  if (Array.isArray(data)) {
    return data.filter((row): row is ProcurementRow => !!row && typeof row === "object");
  }
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    for (const key of ["items", "results", "records", "data", "lines"]) {
      if (Array.isArray(obj[key])) return normalizeRows(obj[key]);
    }
    return [obj];
  }
  return [];
}

async function safeList(
  apiPath: string,
): Promise<{ rows: ProcurementRow[]; error?: string; status?: number }> {
  try {
    const response = await resourceService.list(apiPath);
    return { rows: normalizeRows(response.data) };
  } catch (err) {
    if (err instanceof ApiClientError) {
      return { rows: [], error: err.message, status: err.status };
    }
    return { rows: [], error: `Failed to load ${apiPath}`, status: 500 };
  }
}

const INR_FORMAT = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export function formatInr(value: number): string {
  return INR_FORMAT.format(value);
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

export function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function asStatus(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase() : "";
}

export function sumField(rows: ProcurementRow[], field: string): number {
  return rows.reduce((sum, row) => sum + asNumber(row[field]), 0);
}

export function countOpenDocs(rows: ProcurementRow[], closedStatuses: string[]): number {
  const closed = new Set(closedStatuses.map((s) => s.toLowerCase()));
  return rows.filter((row) => {
    const status = asStatus(row.status);
    if (!status) return true;
    return !closed.has(status);
  }).length;
}

export function averageScore(rows: ProcurementRow[]): number {
  if (rows.length === 0) return 0;
  const total = rows.reduce((sum, row) => sum + asNumber(row.overall_score), 0);
  return total / rows.length;
}

export function peekProcurementOverviewFromCache(): ProcurementOverview | null {
  return peekCachedValue<ProcurementOverview>(PROCUREMENT_OVERVIEW_CACHE_KEY);
}

export async function loadProcurementOverview(options?: {
  force?: boolean;
}): Promise<ProcurementOverview> {
  return cachedFetch(
    PROCUREMENT_OVERVIEW_CACHE_KEY,
    PROCUREMENT_LIST_TTL_MS,
    async () => {
    // Light, paged lists first (in parallel); the two heavy aggregations (SCM queue builds a
    // handoff per OVF, vendor-pos materialises every order) run one after another so they
    // don't saturate the API workers / DB pool together.
    const [orders, grns, invoices] = await Promise.all([
      safeList("/procurement/orders"),
      safeList("/procurement/grns"),
      safeList("/procurement/invoices"),
    ]);
    const scmQueue = await safeList("/procurement/scm/queue");
    const vendorPos = await safeList("/procurement/scm/vendor-pos");

    const results = [scmQueue, orders, grns, invoices, vendorPos];
    const errors = results.map((r) => r.error).filter((e): e is string => Boolean(e));
    const statusCodes = results
      .map((r) => r.status)
      .filter((s): s is number => typeof s === "number");

    return {
      scmQueue: scmQueue.rows,
      orders: orders.rows,
      grns: grns.rows,
      invoices: invoices.rows,
      vendorPos: vendorPos.rows,
      errors,
      statusCodes,
      partial: errors.length > 0,
    };
    },
    { force: options?.force },
  );
}

export { normalizeRows };

const PROCUREMENT_SCM_QUEUE_IDS_CACHE_KEY = "erp.procurement.scm-queue-ids";

/** Cheap OVF id list for sidebar / bell badges (does not build the full SCM queue). */
export async function listScmQueueIds(): Promise<string[]> {
  return cachedFetch(PROCUREMENT_SCM_QUEUE_IDS_CACHE_KEY, 30_000, async () => {
    const res = await apiClient<string[]>("/procurement/scm/queue/ids");
    const data = unwrapData(res);
    return (Array.isArray(data) ? data : []).map((id) => String(id)).filter(Boolean);
  });
}

export function peekScmQueueIdsFromCache(): string[] | null {
  return peekCachedValue<string[]>(PROCUREMENT_SCM_QUEUE_IDS_CACHE_KEY);
}

/* -------------------------------------------------------------------------- */
/* SCM workflow (CRM OVF → vendor PO → GRN)                                   */
/* -------------------------------------------------------------------------- */

const SCM_API = "/procurement/scm";

export type ScmLinkedPurchaseOrderLine = {
  product_name?: string | null;
  quantity?: number | null;
};

export type ScmLinkedPurchaseOrder = {
  id: string;
  vendor_id?: string | null;
  vendor_name?: string | null;
  document_number?: string | null;
  company_po_number?: string | null;
  status?: string | null;
  fulfillment_stage?: string | null;
  source_of_supply?: string | null;
  /** Sum of active PO line quantities. */
  total_qty?: number | null;
  lines?: ScmLinkedPurchaseOrderLine[] | null;
};

export type ScmPoGroup = {
  distributor_name: string;
  line_count: number;
  has_po: boolean;
  purchase_order_id?: string | null;
  document_number?: string | null;
  company_po_number?: string | null;
  status?: string | null;
  required_qty?: number | null;
  ordered_qty?: number | null;
};

export type ScmQueueItem = {
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  quote_name: string | null;
  account_name: string | null;
  po_number: string | null;
  company_po_number: string | null;
  owner_name: string | null;
  blueprint_state: string;
  company_id: string;
  branch_id: string;
  vendor_line_count: number;
  vendor_qty: number;
  vendor_total: number;
  customer_total?: number;
  customer_total_with_tax?: number;
  margin_amount?: number;
  vendor_payment_days?: number;
  customer_payment_days?: number;
  vendor_name: string | null;
  oem_name: string | null;
  /** CRM distributor (= procurement vendor). OEM is brand only. */
  distributor_name?: string | null;
  /** CRM lead project title. */
  project_title?: string | null;
  /** When the OVF/PO arrived in the SCM queue (shared to SCM). */
  received_at?: string | null;
  delivery_period?: string | null;
  expected_delivery_date?: string | null;
  purchase_order_id: string | null;
  purchase_order_number: string | null;
  purchase_order_status: string | null;
  scm_on_hold?: boolean;
  scm_on_hold_at?: string | null;
  can_create_po: boolean;
  stock_fulfillment_status?: "none" | "partial" | "complete" | string;
  remaining_demand_qty?: number;
  stock_availability?: ScmStockAvailability[];
  open_distributor_names?: string[];
  /** One group per distributor that needs a PO (excludes in-stock lines). */
  po_groups?: ScmPoGroup[];
  purchase_orders?: ScmLinkedPurchaseOrder[];
  /** Non-stock vendor demand qty that needs Create PO coverage. */
  required_po_qty?: number;
  item_plan?: ScmItemPlan;
};

export type ScmVendorLine = {
  line_id: string;
  line_no: number;
  product_name: string;
  /** Optional CRM-entered catalog code (e.g. ITM-001). */
  item_code?: string | null;
  description?: string | null;
  qty: number;
  unit_price: number;
  line_total: number;
  gst_pct?: number;
  gst_amount?: number;
  total_with_gst?: number;
  /** CRM Vendor Charges distributor selection. */
  distributor_name?: string | null;
  /** inventory when distributor is IN STOCK; otherwise purchase_order. */
  fulfillment_source?: "inventory" | "purchase_order" | string | null;
  /** CRM customer PO / ship-to this item belongs to (multi-PO OVFs). */
  customer_po_id?: string | null;
};

/** One customer PO + ship-to under an OVF with its own items and freight. */
export type ScmCustomerPoGroup = {
  id: string;
  seq: number;
  po_number: string | null;
  po_date: string | null;
  shipping_address: string | null;
  shipping_state: string | null;
  shipping_country: string | null;
  shipping_contact_person: string | null;
  ship_to: string | null;
  freight_amount: number | null;
  freight_medium: string | null;
  freight_weight_kg: number | null;
  freight_insurance: boolean;
  freight_requested_at: string | null;
  freight_provided_at: string | null;
  freight_status: "not_requested" | "requested" | "provided" | string;
  customer_total: number;
  customer_lines: ScmVendorLine[];
  vendor_line_ids: string[];
};

export type ScmMarginLine = {
  line_no: number;
  product_name: string;
  description?: string | null;
  qty: number;
  margin_amount: number;
  margin_pct: number;
};

export type ScmStockAvailability = {
  product_name: string;
  required_qty: number;
  on_hand_qty: number;
  allocated_qty: number;
  remaining_qty: number;
};

export type ScmItemPlanLine = {
  product_name: string;
  qty: number;
  distributor_name?: string | null;
  source: "inventory" | "purchase_order" | string;
  on_hand_qty: number;
  allocated_qty: number;
  book_qty: number;
  po_qty: number;
  in_stock: boolean;
  action: "book_stock" | "stock_short" | "create_po" | "no_vendor" | string;
};

export type ScmItemPlan = {
  lines: ScmItemPlanLine[];
  delivery: "together" | "separate" | string;
  delivery_note: string;
};

export type ScmOvfStockAllocation = {
  id: string;
  stock_unit_id: string;
  product_name: string;
  quantity: number;
  serial_number: string;
};

export type ScmOvfStockChallanLine = {
  product_name: string;
  description?: string | null;
  quantity: number;
  serial_number: string;
  rate: number;
  stock_unit_id: string;
};

export type ScmOvfStockChallanPrefill = {
  ovf_id: string;
  ovf_no: string;
  source_key: string;
  customer_name: string | null;
  customer_bill_to: string | null;
  customer_ship_to: string | null;
  customer_gst: string | null;
  po_number: string | null;
  po_date: string | null;
  kind_attn: string | null;
  lines: ScmOvfStockChallanLine[];
};

export type ScmFulfillFromStockResult = {
  ovf_id: string;
  stock_fulfillment_status: string;
  remaining_demand_qty: number;
  stock_availability: ScmStockAvailability[];
  stock_allocations: ScmOvfStockAllocation[];
  challan_prefill: ScmOvfStockChallanPrefill;
};

export type ScmOvfPreview = {
  ovf_id: string;
  ovf_no: string;
  company_id: string;
  branch_id: string;
  quote_id: string;
  opportunity_id: string;
  quote_no: string | null;
  po_number: string | null;
  /** Customer PO date (YYYY-MM-DD). */
  po_date?: string | null;
  /** Customer delivery date / period from OVF (often YYYY-MM-DD). */
  delivery_period?: string | null;
  customer_name: string | null;
  customer_account_number?: string | null;
  quote_name: string | null;
  account_name: string | null;
  owner_name: string | null;
  /** CRM lead project title (auto from Sales). */
  project_title?: string | null;
  oem_name: string | null;
  oem_contact_person: string | null;
  oem_contact_email: string | null;
  oem_contact_number: string | null;
  /** CRM distributor (= procurement vendor). OEM above is brand only. */
  distributor_name?: string | null;
  distributor_contact_person?: string | null;
  distributor_contact?: string | null;
  distributor_contact_email?: string | null;
  blueprint_state: string;
  approval_status: string | null;
  freight: number;
  additional_charges: number;
  vendor_payment_days: number;
  customer_payment_days: number;
  finance_cost_pct: number;
  total_margin_amount: number;
  total_margin_pct: number;
  products_margin_amount: number;
  billing_address: string | null;
  shipping_address: string | null;
  billing_state: string | null;
  shipping_state: string | null;
  billing_contact_person: string | null;
  shipping_contact_person: string | null;
  customer_gst: string | null;
  tax_percentage: number;
  ovf_approver: string | null;
  vendor_name: string | null;
  company_po_number: string | null;
  vendor_lines: ScmVendorLine[];
  customer_lines: ScmVendorLine[];
  /** Customer POs under this OVF (ship-to, items, freight). Length > 1 = multi-PO. */
  customer_pos?: ScmCustomerPoGroup[];
  margin_lines: ScmMarginLine[];
  purchase_order_id: string | null;
  purchase_order_number: string | null;
  can_create_po: boolean;
  open_distributor_names?: string[];
  po_groups?: ScmPoGroup[];
  purchase_orders?: ScmLinkedPurchaseOrder[];
  required_po_qty?: number;
  scm_on_hold?: boolean;
  scm_on_hold_at?: string | null;
  scm_hold_blocked?: boolean;
  scm_last_hold_since?: string | null;
  scm_last_hold_released_at?: string | null;
  scm_hold_history?: ScmOvfHoldHistoryEntry[];
  scm_on_hold_remark?: string | null;
  scm_hold_request_status?: "pending" | "accepted" | "rejected" | string | null;
  scm_hold_request_remark?: string | null;
  scm_hold_requested_at?: string | null;
  scm_charge_request_status?: "pending" | "accepted" | "rejected" | string | null;
  scm_charge_request_freight?: number | null;
  scm_charge_request_finance_pct?: number | null;
  scm_charge_requested_at?: string | null;
  scm_reject_reason?: string | null;
  scm_rejected_at?: string | null;
  purchase_order_status?: string | null;
  stock_fulfillment_status?: "none" | "partial" | "complete" | string;
  remaining_demand_qty?: number;
  stock_availability?: ScmStockAvailability[];
  stock_allocations?: ScmOvfStockAllocation[];
  item_plan?: ScmItemPlan;
};

export type ScmOvfHoldHistoryEntry = {
  started_at: string;
  released_at: string;
  remark?: string | null;
};

export type ScmVendorPoLine = {
  id: string;
  line_number: number;
  product_name: string | null;
  quantity: number;
  quantity_received: number;
  last_receipt_qty?: number;
  last_receipt_batch_id?: string | null;
  last_receipt_billing?: boolean;
  last_receipt_billing_quantity?: number;
  last_receipt_delivery_challan_quantity?: number;
  unit_cost: number;
  rate_currency?: string | null;
  line_total: number;
  status: string;
  grn_status: string;
};

export type ScmVendorPo = {
  id: string;
  document_number: string;
  document_date: string;
  /** When the PO record was created (ISO datetime). */
  created_at?: string | null;
  vendor_id: string;
  status: string;
  currency_code: string;
  /** Vendor PO amount before GST. */
  subtotal_amount?: number;
  /** Vendor PO GST / tax. */
  tax_amount?: number;
  total_amount: number;
  source_module: string | null;
  source_document_type: string | null;
  source_document_id: string | null;
  company_po_number?: string | null;
  entity_code?: string | null;
  billing_address?: string | null;
  shipping_address?: string | null;
  customer_name?: string | null;
  customer_po_number?: string | null;
  vendor_total?: number;
  customer_total?: number;
  margin_amount?: number;
  grn_status: string;
  /** OVF vendor price handed over by Sales, before supply-chain negotiation. */
  baseline_amount?: number;
  negotiated_savings_amount?: number;
  negotiation_status?: "not_required" | "pending" | "approved" | "rejected";
  negotiation_decided_by_name?: string | null;
  /** When receipt qty was last saved on any line (ISO datetime). */
  receipt_saved_at?: string | null;
  current_receipt_batch_id?: string | null;
  /** When the latest GRN batch was recorded (ISO datetime). */
  current_receipt_batch_at?: string | null;
  current_grn_number?: string | null;
  grn_sequence?: number;
  line_count: number;
  lines: ScmVendorPoLine[];
};

export type ProcOrder = {
  id: string;
  document_number: string;
  document_date: string;
  vendor_id: string;
  company_id?: string;
  branch_id?: string;
  status: string;
  workflow_status?: string | null;
  scm_approval_stage?: ScmApprovalStage | null;
  currency_code: string;
  payment_terms: string | null;
  /** Line amounts before GST (excludes tax). */
  subtotal_amount?: number;
  /** GST / tax total on the PO. */
  tax_amount?: number;
  total_amount: number;
  received_amount: number;
  source_module: string | null;
  source_document_type?: string | null;
  source_document_id: string | null;
  /** product | vendor_service | internal_service */
  order_kind?: string | null;
  company_po_number: string | null;
  entity_code?: string | null;
  baseline_amount?: number;
  negotiated_savings_amount?: number;
  negotiation_status?: "not_required" | "pending" | "approved" | "rejected";
  negotiation_decided_by_name?: string | null;
  expected_delivery_date?: string | null;
  awb_number?: string | null;
  delivery_milestone?: string | null;
  actual_delivery_date?: string | null;
  etd_confirmed_at?: string | null;
  customer_ack_sent_at?: string | null;
  etd_reminder_last_sent_at?: string | null;
  fulfillment_stage?: string | null;
  vendor_response_status?: string | null;
  vendor_response_remark?: string | null;
  vendor_responded_at?: string | null;
  customer_promised_delivery_date?: string | null;
  po_sent_to_vendor_at?: string | null;
  customer_order_processed_sent_at?: string | null;
  customer_dispatch_shared_at?: string | null;
  customer_pod_uploaded_at?: string | null;
  customer_delivery_meta?: Record<string, unknown> | null;
  customer_name: string | null;
  vendor_name?: string | null;
  vendor_gstin?: string | null;
  vendor_address?: string | null;
  ovf_no?: string | null;
  approved_by_name?: string | null;
  customer_po_number?: string | null;
  order_ref_cache?: string | null;
  /** Freight charge printed on the PO PDF (INR). */
  freight_amount?: number | null;
  /** GST % applied on freight (0 = not taxed). */
  freight_tax_rate?: number | null;
  /** Vendor GST state (place of supply) chosen on Create PO. */
  source_of_supply?: string | null;
  /** Company bill-to / ship-to printed on the PO PDF. */
  billing_address?: string | null;
  shipping_address?: string | null;
  ovf_date?: string | null;
  customer_payment_days?: number;
  vendor_total?: number;
  customer_total?: number;
  customer_tax_amount?: number;
  customer_total_with_tax?: number;
  vendor_tax_amount?: number;
  vendor_total_with_tax?: number;
  margin_amount?: number;
  margin_pct?: number;
  description?: string | null;
  current_receipt_batch_id?: string | null;
  current_receipt_batch_at?: string | null;
  current_grn_number?: string | null;
  grn_sequence?: number;
  /** When the PO record was created (ISO datetime). */
  created_at?: string | null;
  version: number;
  lines: Array<{
    id: string;
    line_number: number;
    product_id: string;
    product_code: string | null;
    product_name: string | null;
    description?: string | null;
    quantity: number;
    quantity_received: number;
    last_receipt_qty?: number;
    last_receipt_batch_id?: string | null;
    last_receipt_serial_numbers?: string[] | null;
    last_receipt_billing?: boolean;
    last_receipt_billing_quantity?: number;
    last_receipt_delivery_challan_quantity?: number;
    unit_cost: number;
    rate_currency?: string | null;
    tax_rate?: number;
    line_total: number;
    status: string;
  }>;
};

function unwrapData<T>(payload: { data?: T | null }): T {
  if (payload.data === undefined || payload.data === null) {
    throw new ApiClientError("Empty API response", 500);
  }
  return payload.data;
}

export function peekScmQueueFromCache(): ScmQueueItem[] | null {
  return peekCachedValue<ScmQueueItem[]>(PROCUREMENT_SCM_QUEUE_CACHE_KEY);
}

export async function listScmQueue(options?: { force?: boolean }): Promise<ScmQueueItem[]> {
  return cachedFetch(
    PROCUREMENT_SCM_QUEUE_CACHE_KEY,
    PROCUREMENT_LIST_TTL_MS,
    async () => {
      const res = await apiClient<ScmQueueItem[]>(`${SCM_API}/queue`);
      return unwrapData(res);
    },
    { force: options?.force },
  );
}

export type OvfTimelineListItem = {
  ovf_id: string;
  ovf_no: string;
  customer_name?: string | null;
  quote_name?: string | null;
  account_name?: string | null;
  blueprint_state?: string | null;
  shared_to_scm?: boolean;
  deal_won?: boolean;
  timeline_status: "ongoing" | "completed" | string;
  updated_at?: string | null;
  shared_to_scm_at?: string | null;
  company_po_numbers?: string[];
};

export type OvfTimelineEvent = {
  id: string;
  occurred_at: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  entity_label?: string | null;
  title: string;
  summary?: string | null;
  action?: string | null;
  from_state?: string | null;
  to_state?: string | null;
  actor_id?: string | null;
  actor_name?: string | null;
  requested_by_id?: string | null;
  requested_by_name?: string | null;
  decided_by_id?: string | null;
  decided_by_name?: string | null;
  decision?: string | null;
  team_role?: string | null;
  remark?: string | null;
  version?: number | null;
};

export type OvfTimeline = {
  ovf_id: string;
  ovf_no: string;
  customer_name?: string | null;
  quote_name?: string | null;
  timeline_status: string;
  blueprint_state?: string | null;
  linked_order_ids?: string[];
  events: OvfTimelineEvent[];
};

export type RecordOvfTimelineEventInput = {
  action: string;
  title: string;
  summary?: string;
  entity_label?: string;
  occurred_at?: string;
  metadata?: Record<string, unknown>;
};

export async function listOvfTimelineRows(): Promise<OvfTimelineListItem[]> {
  const res = await apiClient<OvfTimelineListItem[]>(`${SCM_API}/timeline/ovfs`);
  return unwrapData(res);
}

export async function getOvfTimeline(ovfId: string): Promise<OvfTimeline> {
  const id = ovfId.trim();
  const res = await apiClient<OvfTimeline>(`${SCM_API}/timeline/ovf/${id}`);
  return unwrapData(res);
}

export async function recordOvfTimelineEvent(
  ovfId: string,
  event: RecordOvfTimelineEventInput,
): Promise<void> {
  const id = ovfId.trim();
  await apiClient(`${SCM_API}/timeline/ovf/${id}/events`, {
    method: "POST",
    body: JSON.stringify(event),
  });
}

export async function getScmOvfPreview(ovfId: string): Promise<ScmOvfPreview> {
  const id = ovfId.trim();
  return cachedFetch(scmOvfPreviewCacheKey(id), PROCUREMENT_LIST_TTL_MS, async () => {
    const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${id}`);
    return unwrapData(res);
  });
}

export async function fulfillOvfFromStock(
  ovfId: string,
  lines: Array<{ product_name: string; stock_unit_ids: string[] }>,
): Promise<ScmFulfillFromStockResult> {
  const res = await apiClient<ScmFulfillFromStockResult>(
    `${SCM_API}/ovf/${ovfId}/fulfill-from-stock`,
    {
      method: "POST",
      body: { lines },
    },
  );
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function holdScmOvf(ovfId: string, remark: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/hold`, {
    method: "POST",
    body: { remark: remark.trim() },
  });
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function releaseScmOvfHold(ovfId: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/release-hold`, {
    method: "POST",
    body: {},
  });
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function rejectScmOvf(ovfId: string, reason: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/reject`, {
    method: "POST",
    body: { reason: reason.trim() },
  });
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function updateScmOvfCharges(
  ovfId: string,
  body: {
    freight: number;
    additional_charges: number;
    finance_cost_pct: number;
  },
): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/charges`, {
    method: "PATCH",
    body,
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function updateScmItemPlanVendor(
  ovfId: string,
  body: {
    product_name: string;
    line_index: number;
    distributor_name: string;
  },
): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/item-plan-vendor`, {
    method: "PATCH",
    body,
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function createPoFromOvf(
  ovfId: string,
  body: {
    vendor_id: string;
    document_date?: string;
    currency_code?: string;
    payment_terms?: string | null;
    expected_delivery_date?: string | null;
    customer_promised_delivery_date?: string | null;
    entity_code: string;
    order_ref_cache?: string | null;
    finalize?: boolean;
    hold?: boolean;
    distributor_name?: string | null;
    force_new?: boolean;
    existing_order_id?: string | null;
    freight_amount?: number;
    freight_tax_rate?: number;
    source_of_supply?: string | null;
    billing_address?: string | null;
    shipping_address?: string | null;
    /** Extra OVFs whose lines are merged into this PO (SCM Queue combine). */
    additional_ovf_ids?: string[];
    lines?: Array<{
      product_name: string;
      qty: number;
      unit_price: number;
      rate_currency?: "INR" | "USD";
      tax_rate?: number;
      description?: string | null;
    }>;
  },
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(`${SCM_API}/ovf/${ovfId}/purchase-orders`, {
    method: "POST",
    body,
  });
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function connectPurchaseOrderToOvf(
  orderId: string,
  ovfId: string,
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${encodeURIComponent(orderId)}/connect-ovf`,
    {
      method: "POST",
      body: { ovf_id: ovfId },
    },
  );
  invalidateProcurementListCache();
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function peekNextCompanyPoNumber(
  entityCode: string,
  companyId?: string,
): Promise<{ entity_code: string; company_po_number: string }> {
  const params = new URLSearchParams({ entity_code: entityCode });
  if (companyId) params.set("company_id", companyId);
  const res = await apiClient<{ entity_code: string; company_po_number: string }>(
    `${SCM_API}/company-po-numbers/next?${params.toString()}`,
  );
  return unwrapData(res);
}

/**
 * Post-negotiation price approval. Supply chain negotiates below the OVF price
 * (baseline) and Management signs off before the PO reaches the distributor.
 */
export type ScmNegotiation = {
  order_id: string;
  document_number: string;
  company_po_number: string | null;
  status: string;
  baseline_amount: number;
  negotiated_amount: number;
  savings_amount: number;
  savings_pct: number;
  negotiation_status: "not_required" | "pending" | "approved" | "rejected";
  negotiation_remark: string | null;
  negotiation_submitted_at: string | null;
  negotiation_decided_at: string | null;
  negotiation_decided_by_name: string | null;
  can_issue: boolean;
};

export async function getScmNegotiation(orderId: string): Promise<ScmNegotiation> {
  return unwrapData(
    await apiClient<ScmNegotiation>(`${SCM_API}/orders/${orderId}/negotiation`),
  );
}

export async function submitScmNegotiation(
  orderId: string,
  remark?: string | null,
): Promise<ScmNegotiation> {
  const res = await apiClient<ScmNegotiation>(
    `${SCM_API}/orders/${orderId}/negotiation/submit`,
    { method: "POST", body: { remark: remark ?? null } },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function decideScmNegotiation(
  orderId: string,
  decision: "approved" | "rejected",
  remark?: string | null,
): Promise<ScmNegotiation> {
  const res = await apiClient<ScmNegotiation>(
    `${SCM_API}/orders/${orderId}/negotiation/decide`,
    { method: "POST", body: { decision, remark: remark ?? null } },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ScmEtdUpdate = {
  order_id: string;
  expected_delivery_date: string | null;
  etd_confirmed_at: string | null;
  customer_notified: boolean;
};

/** Record the delivery date the distributor confirmed, and tell the customer. */
export async function updateScmExpectedDeliveryDate(
  orderId: string,
  body: { expected_delivery_date: string | null; notify_customer?: boolean },
): Promise<ScmEtdUpdate> {
  const res = await apiClient<ScmEtdUpdate>(`${SCM_API}/orders/${orderId}/etd`, {
    method: "PATCH",
    body,
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ScmDeliveryContact = {
  order_id: string;
  email: string | null;
  crm_email: string | null;
  customer_name: string | null;
  customer_ack_sent_at: string | null;
};

export async function getScmDeliveryContact(orderId: string): Promise<ScmDeliveryContact> {
  const res = await apiClient<ScmDeliveryContact>(
    `${SCM_API}/orders/${orderId}/delivery-contact`,
  );
  return unwrapData(res);
}

export type ScmDummyDeliverySend = {
  order_id: string;
  email: string;
  customer_ack_sent_at: string;
  dummy: boolean;
  etd?: string | null;
  message: string;
};

/** Send order acknowledgement over SMTP (includes ETD) and unlock Record GRN. */
export async function sendScmDeliveryAcknowledgement(
  orderId: string,
  body?: { email?: string | null; expected_delivery_date?: string | null },
): Promise<ScmDummyDeliverySend> {
  const res = await apiClient<ScmDummyDeliverySend>(
    `${SCM_API}/orders/${orderId}/delivery-acknowledgement/send`,
    {
      method: "POST",
      body: {
        email: body?.email ?? null,
        expected_delivery_date: body?.expected_delivery_date ?? null,
      },
    },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

/** @deprecated Use sendScmDeliveryAcknowledgement */
export async function dummySendScmDeliveryAcknowledgement(
  orderId: string,
  body?: { email?: string | null },
): Promise<ScmDummyDeliverySend> {
  return sendScmDeliveryAcknowledgement(orderId, body);
}

export type ScmFulfillmentStage =
  | "awaiting_vendor_send"
  | "awaiting_vendor_response"
  | "vendor_rejected"
  | "vendor_accepted"
  | "customer_notified"
  | "vendor_dispatch_recorded"
  | "grn_in_stock"
  | "customer_delivery_ready"
  | "customer_dispatched"
  | "delivered";

export type ScmFulfillmentLineState = {
  order_line_id: string;
  line_number?: number | null;
  product_name?: string | null;
  product_code?: string | null;
  ordered_qty: number;
  dispatched_qty: number;
  remaining_to_dispatch: number;
  received_qty: number;
  grn_cap_qty: number;
};

export type ProcGrnDocSplit = {
  id: string;
  order_line_id: string;
  product_name?: string | null;
  quantity: number;
  invoice_number?: string | null;
  dc_number?: string | null;
  invoice_file_name?: string | null;
  dc_file_name?: string | null;
  invoice_file_names?: string[];
  dc_file_names?: string[];
  billing_invoice_number?: string | null;
  billing_file_names?: string[];
  sequence?: number;
  vendor_dispatch_id?: string | null;
  receipt_batch_id?: string | null;
};

export type ScmVendorDispatch = {
  id: string;
  order_header_id: string;
  sequence: number;
  dc_number?: string | null;
  invoice_number?: string | null;
  lr_awb_number?: string | null;
  dispatch_date?: string | null;
  eway_notes?: string | null;
  transport_notes?: string | null;
  attachment_refs?: Record<string, unknown> | unknown[] | null;
  status: string;
  grn_status?: "pending" | "partial" | "done" | string;
  grn_received_qty?: number;
  grn_dispatch_qty?: number;
  grn_numbers?: string[];
  created_at?: string | null;
  lines: {
    id: string;
    order_line_id: string;
    dispatch_qty: number;
    grn_received_qty?: number;
    grn_remaining_qty?: number;
  }[];
  document_splits?: ProcGrnDocSplit[];
};

export type ScmFulfillmentState = {
  order_id: string;
  fulfillment_stage: ScmFulfillmentStage | string | null;
  vendor_response_status: string;
  vendor_response_remark?: string | null;
  vendor_responded_at?: string | null;
  expected_delivery_date?: string | null;
  customer_promised_delivery_date?: string | null;
  po_sent_to_vendor_at?: string | null;
  customer_order_processed_sent_at?: string | null;
  customer_dispatch_shared_at?: string | null;
  customer_pod_uploaded_at?: string | null;
  customer_delivery_meta: Record<string, unknown>;
  grn_unlocked: boolean;
  vendor_email?: string | null;
  vendor_name?: string | null;
  customer_email?: string | null;
  customer_name?: string | null;
  lines: ScmFulfillmentLineState[];
  dispatches: ScmVendorDispatch[];
};

export async function getScmOrderFulfillment(orderId: string): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment`,
  );
  return unwrapData(res);
}

export async function sendScmPoToVendor(
  orderId: string,
  body?: { email?: string | null; po_pdf_base64?: string | null; po_pdf_filename?: string | null },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/send-to-vendor`,
    {
      method: "POST",
      body: {
        email: body?.email ?? null,
        po_pdf_base64: body?.po_pdf_base64 ?? null,
        po_pdf_filename: body?.po_pdf_filename ?? null,
      },
    },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function recordScmVendorResponse(
  orderId: string,
  body: {
    status: "accepted" | "rejected";
    remark?: string | null;
    expected_delivery_date?: string | null;
  },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/vendor-response`,
    { method: "POST", body },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function sendScmCustomerOrderProcessed(
  orderId: string,
  body?: { email?: string | null },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/send-customer-order-processed`,
    { method: "POST", body: { email: body?.email ?? null } },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function createScmVendorDispatch(
  orderId: string,
  body: {
    dc_number?: string | null;
    invoice_number?: string | null;
    lr_awb_number?: string | null;
    dispatch_date?: string | null;
    eway_notes?: string | null;
    transport_notes?: string | null;
    attachment_refs?: Record<string, unknown> | null;
    lines: { order_line_id: string; dispatch_qty: number }[];
  },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/vendor-dispatches`,
    { method: "POST", body },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function recordScmDispatchGrn(
  orderId: string,
  dispatchId: string,
  body: {
    dispatch_date?: string | null;
    lr_awb_number?: string | null;
    attachment_refs?: Record<string, unknown> | null;
    lines: {
      order_line_id: string;
      receive_qty: number;
      splits: {
        order_line_id: string;
        quantity: number;
        invoice_number?: string | null;
        dc_number?: string | null;
        attachment_refs?: Record<string, unknown> | null;
      }[];
    }[];
  },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/vendor-dispatches/${dispatchId}/grn`,
    { method: "POST", body },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function downloadInvoiceJobSourceDoc(
  taskId: string,
  attachmentId: string,
  fallbackName: string,
): Promise<void> {
  await downloadApiFile(
    `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(taskId)}/source-documents/${encodeURIComponent(attachmentId)}?download=true`,
    undefined,
    fallbackName,
  );
}

export async function downloadInvoiceJobSplitDoc(
  taskId: string,
  splitId: string,
  kind: "invoice" | "dc" | "billing",
  fallbackName: string,
  index = 0,
): Promise<void> {
  const qs = index > 0 ? `?index=${index}` : "";
  await downloadApiFile(
    `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(taskId)}/grn-docs/${encodeURIComponent(splitId)}/${kind}${qs}`,
    undefined,
    fallbackName,
  );
}

export async function upsertScmCustomerDelivery(
  orderId: string,
  body: Record<string, unknown>,
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/customer-delivery`,
    { method: "POST", body },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function shareScmCustomerDispatch(
  orderId: string,
  body?: { email?: string | null },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/share-customer-dispatch`,
    { method: "POST", body: { email: body?.email ?? null } },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function uploadScmCustomerPod(
  orderId: string,
  body?: { pod_file_name?: string | null; pod_content_base64?: string | null; note?: string | null },
): Promise<ScmFulfillmentState> {
  const res = await apiClient<ScmFulfillmentState>(
    `${SCM_API}/orders/${orderId}/fulfillment/customer-pod`,
    {
      method: "POST",
      body: {
        pod_file_name: body?.pod_file_name ?? null,
        pod_content_base64: body?.pod_content_base64 ?? null,
        note: body?.note ?? null,
      },
    },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ScmDeliveryNotificationRun = {
  acknowledged: number;
  etd_chased: number;
  delivery_dates_shared: number;
};

export async function runScmDeliveryNotifications(): Promise<ScmDeliveryNotificationRun> {
  return unwrapData(
    await apiClient<ScmDeliveryNotificationRun>(`${SCM_API}/delivery-notifications/run`, {
      method: "POST",
      body: {},
    }),
  );
}

export type ScmCorrespondenceDelivery = {
  id: string;
  event_id: string;
  channel: string;
  attempt_no: number;
  status: string;
  provider_response: string | null;
  delivered_at: string | null;
  event_type: string | null;
  recipient_address: string | null;
  event_status: string | null;
  created_at: string | null;
  subject: string | null;
  order_id: string | null;
  company_po_number: string | null;
  kind: string | null;
  sent_by_user_id?: string | null;
  sent_by_name?: string | null;
};

export type ScmCorrespondenceTemplate = {
  kind: string;
  scope: "default" | "customer" | string;
  company_account_id: string | null;
  audience: string;
  template_code: string;
  template_name: string;
  subject_template: string | null;
  body_template: string;
  is_override: boolean;
  inherits_default: boolean;
  placeholders: string[];
};

export async function listOrderCorrespondence(
  orderId: string,
): Promise<ScmCorrespondenceDelivery[]> {
  return unwrapData(
    await apiClient<ScmCorrespondenceDelivery[]>(
      `${SCM_API}/orders/${orderId}/correspondence`,
    ),
  );
}

export async function listScmCorrespondence(
  limit = 200,
): Promise<ScmCorrespondenceDelivery[]> {
  return unwrapData(
    await apiClient<ScmCorrespondenceDelivery[]>(
      `${SCM_API}/correspondence?limit=${limit}`,
    ),
  );
}

export async function listCorrespondenceTemplates(params?: {
  orderId?: string;
  companyAccountId?: string;
}): Promise<ScmCorrespondenceTemplate[]> {
  const qs = new URLSearchParams();
  if (params?.orderId) qs.set("order_id", params.orderId);
  if (params?.companyAccountId) qs.set("company_account_id", params.companyAccountId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return unwrapData(
    await apiClient<ScmCorrespondenceTemplate[]>(
      `${SCM_API}/correspondence/templates${suffix}`,
    ),
  );
}

export async function upsertCorrespondenceTemplate(body: {
  kind: string;
  subject_template: string;
  body_template: string;
  company_account_id?: string | null;
}): Promise<ScmCorrespondenceTemplate> {
  return unwrapData(
    await apiClient<ScmCorrespondenceTemplate>(`${SCM_API}/correspondence/templates`, {
      method: "PUT",
      body,
    }),
  );
}

export type ScmApprovalStage = "accept_po" | "management";

export type ScmFinalizeApproval = {
  id: string;
  kind: "finalize";
  order_id: string;
  document_number: string;
  company_po_number: string | null;
  customer_name: string | null;
  vendor_id: string;
  vendor_name: string | null;
  ovf_id: string | null;
  ovf_no: string | null;
  status: "pending" | "accepted" | "rejected";
  requested_at: string | null;
  decided_at: string | null;
  order_status: string;
  workflow_status: string | null;
  scm_approval_stage?: ScmApprovalStage | null;
  stage_label?: string | null;
  requested_by_id?: string | null;
  requested_by_name?: string | null;
};

export type ProcApprovalStepOwnerUser = {
  user_id: string;
  display_name: string;
  email: string;
};

export type ProcApprovalStepOwnersGroup = {
  step_key: string;
  label: string;
  team_role: string;
  owners: ProcApprovalStepOwnerUser[];
};

export type ProcApprovalCapabilities = {
  is_module_admin: boolean;
  steps: string[];
  can_decide_approvals: boolean;
};

export async function listScmFinalizeApprovals(): Promise<ScmFinalizeApproval[]> {
  const res = await apiClient<ScmFinalizeApproval[]>(`${SCM_API}/finalize-approvals`);
  return unwrapData(res);
}

export type ScmHoldApproval = {
  id: string;
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  owner_name: string | null;
  status: "pending" | "accepted" | "rejected";
  remark: string | null;
  requested_at: string | null;
  requested_by_name: string | null;
};

export async function listScmHoldApprovals(): Promise<ScmHoldApproval[]> {
  const res = await apiClient<ScmHoldApproval[]>(`${SCM_API}/hold-approvals`);
  return unwrapData(res);
}

export async function acceptScmOvfHold(ovfId: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/accept-hold`, {
    method: "POST",
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function rejectScmOvfHold(ovfId: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/reject-hold`, {
    method: "POST",
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export type ScmChargeApproval = {
  id: string;
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  owner_name: string | null;
  status: "pending" | "accepted" | "rejected" | "notified";
  freight: number;
  finance_cost_pct: number;
  requested_at: string | null;
  requested_by_name: string | null;
};

export async function listScmChargeApprovals(): Promise<ScmChargeApproval[]> {
  const res = await apiClient<ScmChargeApproval[]>(`${SCM_API}/charge-approvals`);
  return unwrapData(res);
}

export async function acceptScmOvfCharges(ovfId: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/accept-charges`, {
    method: "POST",
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function rejectScmOvfCharges(ovfId: string): Promise<ScmOvfPreview> {
  const res = await apiClient<ScmOvfPreview>(`${SCM_API}/ovf/${ovfId}/reject-charges`, {
    method: "POST",
  });
  invalidateScmOvfPreviewCache(ovfId);
  return unwrapData(res);
}

export async function listProcApprovalStepOwners(): Promise<ProcApprovalStepOwnersGroup[]> {
  const res = await apiClient<ProcApprovalStepOwnersGroup[]>(
    `${SCM_API}/approval-step-owners`,
  );
  return unwrapData(res);
}

export async function replaceProcApprovalStepOwners(
  stepKey: string,
  userIds: string[],
): Promise<ProcApprovalStepOwnersGroup> {
  const res = await apiClient<ProcApprovalStepOwnersGroup>(
    `${SCM_API}/approval-step-owners/${encodeURIComponent(stepKey)}`,
    { method: "PUT", body: { user_ids: userIds } },
  );
  return unwrapData(res);
}

export async function getProcApprovalCapabilities(): Promise<ProcApprovalCapabilities> {
  const res = await apiClient<ProcApprovalCapabilities>(
    `${SCM_API}/approval-capabilities`,
  );
  return unwrapData(res);
}

export type ProcInvoiceGenerationTask = {
  id: string;
  task_code: string;
  title: string;
  status: string;
  order_header_id: string;
  receipt_batch_id: string;
  grn_number: string;
  purchase_order_number: string;
  vendor_name: string;
  customer_name: string;
  items_summary: string;
  assigned_user_id: string;
  company_id?: string | null;
  branch_id?: string | null;
  requested_by_id?: string | null;
  requested_by_name?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  invoice_quantity?: number | null;
  invoice_amount?: number | null;
  /** SCM Billing GRN qty (auto-fetched). */
  suggested_quantity?: number | null;
  /** SCM Billing GRN amount from PO rates (auto-fetched). */
  suggested_amount?: number | null;
  vendor_gstin?: string | null;
  ovf_id?: string | null;
  ovf_no?: string | null;
  grn_doc_split_id?: string | null;
  document_splits?: ProcGrnDocSplit[];
  source_documents?: Array<{
    id: string;
    file_name: string;
    category?: string;
    entity_type: string;
    source?: string;
    external_url?: string | null;
  }>;
  completed_at?: string | null;
  created_at?: string | null;
};

export async function createInvoiceGenerationTasks(input: {
  order_id: string;
  receipt_batch_id: string;
  items_summary?: string;
  vendor_name?: string;
  customer_name?: string;
  /** Combined GRN labels when selection spans multiple receipt waves. */
  grn_number?: string;
  /** Selected billing qty (stock/partial) — drives My Jobs suggested totals. */
  billing_quantity?: number | null;
  billing_amount?: number | null;
  /**
   * Subset of Approvers → Invoice generation. Required so Billing does not
   * notify every configured Accounts owner.
   */
  assignee_user_ids: string[];
}): Promise<ProcInvoiceGenerationTask[]> {
  const res = await apiClient<ProcInvoiceGenerationTask[]>(
    `${SCM_API}/invoice-generation-tasks`,
    {
      method: "POST",
      body: {
        order_id: input.order_id,
        receipt_batch_id: input.receipt_batch_id,
        items_summary: input.items_summary ?? "",
        vendor_name: input.vendor_name ?? "",
        customer_name: input.customer_name ?? "",
        grn_number: input.grn_number ?? "",
        billing_quantity:
          input.billing_quantity == null || Number.isNaN(Number(input.billing_quantity))
            ? null
            : Number(input.billing_quantity),
        billing_amount:
          input.billing_amount == null || Number.isNaN(Number(input.billing_amount))
            ? null
            : Number(input.billing_amount),
        assignee_user_ids: input.assignee_user_ids,
      },
    },
  );
  return unwrapData(res);
}

export async function listMyInvoiceGenerationTasks(
  status: string | null = "pending",
): Promise<ProcInvoiceGenerationTask[]> {
  const qs =
    status === null || status === ""
      ? ""
      : `?status=${encodeURIComponent(status)}`;
  const res = await apiClient<ProcInvoiceGenerationTask[]>(
    `${SCM_API}/invoice-generation-tasks/mine${qs}`,
  );
  return unwrapData(res);
}

/** Tenant-wide invoice tasks (SCM Billing sync — not assignee-scoped). */
export async function listInvoiceGenerationTasks(options?: {
  status?: string | null;
  limit?: number;
}): Promise<ProcInvoiceGenerationTask[]> {
  const params = new URLSearchParams();
  if (options?.status) params.set("status", options.status);
  if (options?.limit != null) params.set("limit", String(options.limit));
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await apiClient<ProcInvoiceGenerationTask[]>(
    `${SCM_API}/invoice-generation-tasks${qs}`,
  );
  return unwrapData(res);
}

export async function getInvoiceGenerationTask(
  taskId: string,
): Promise<ProcInvoiceGenerationTask> {
  const id = taskId.trim();
  const res = await apiClient<ProcInvoiceGenerationTask>(
    `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(id)}`,
  );
  return unwrapData(res);
}

export async function getInvoiceGenerationTaskForBatch(
  receiptBatchId: string,
): Promise<ProcInvoiceGenerationTask | null> {
  const res = await apiClient<ProcInvoiceGenerationTask | null>(
    `${SCM_API}/invoice-generation-tasks/by-batch/${encodeURIComponent(receiptBatchId)}`,
  );
  return res.data ?? null;
}

export async function listInvoiceGenerationTasksForOrder(
  orderId: string,
): Promise<ProcInvoiceGenerationTask[]> {
  const id = orderId.trim();
  if (!id) return [];
  const res = await apiClient<ProcInvoiceGenerationTask[]>(
    `${SCM_API}/invoice-generation-tasks/by-order/${encodeURIComponent(id)}`,
  );
  return unwrapData(res);
}

export async function submitInvoiceGenerationTask(
  taskId: string,
  body: {
    invoice_number: string;
    invoice_date: string;
    invoice_quantity?: number | null;
    invoice_amount?: number | null;
    /** Preferred — multipart upload (fast, reliable through Next rewrite). */
    file?: File | null;
    file_name?: string | null;
    content_base64?: string | null;
    content_type?: string | null;
    splits?: Array<{
      split_id: string;
      invoice_number: string;
      files: Array<{
        file_name: string;
        content_base64: string;
        content_type?: string | null;
      }>;
    }>;
  },
): Promise<ProcInvoiceGenerationTask> {
  if (body.splits && body.splits.length > 0) {
    const res = await apiClient<ProcInvoiceGenerationTask>(
      `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(taskId)}/submit`,
      {
        method: "POST",
        body: {
          invoice_number: body.invoice_number,
          invoice_date: body.invoice_date,
          invoice_quantity: body.invoice_quantity ?? null,
          invoice_amount: body.invoice_amount ?? null,
          splits: body.splits,
        },
      },
    );
    return unwrapData(res);
  }
  if (body.file) {
    const form = new FormData();
    form.append("invoice_number", body.invoice_number);
    form.append("invoice_date", body.invoice_date);
    if (body.invoice_quantity != null && Number.isFinite(Number(body.invoice_quantity))) {
      form.append("invoice_quantity", String(body.invoice_quantity));
    }
    if (body.invoice_amount != null && Number.isFinite(Number(body.invoice_amount))) {
      form.append("invoice_amount", String(body.invoice_amount));
    }
    form.append("file", body.file, body.file.name || body.file_name || "invoice");
    const res = await apiUpload<ProcInvoiceGenerationTask>(
      `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(taskId)}/submit-upload`,
      form,
    );
    return unwrapData(res);
  }
  const res = await apiClient<ProcInvoiceGenerationTask>(
    `${SCM_API}/invoice-generation-tasks/${encodeURIComponent(taskId)}/submit`,
    {
      method: "POST",
      body: {
        invoice_number: body.invoice_number,
        invoice_date: body.invoice_date,
        invoice_quantity: body.invoice_quantity ?? null,
        invoice_amount: body.invoice_amount ?? null,
        file_name: body.file_name ?? null,
        content_base64: body.content_base64 ?? null,
        content_type: body.content_type ?? null,
      },
    },
  );
  return unwrapData(res);
}

export async function updateScmOrderCustomerName(
  orderId: string,
  customerName: string,
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(`${SCM_API}/orders/${orderId}/customer-name`, {
    method: "PATCH",
    body: { customer_name: customerName.trim() },
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function requestScmFinalizeApproval(
  orderId: string,
  body?: {
    po_pdf_base64?: string | null;
    po_pdf_filename?: string | null;
    remarks?: string | null;
  },
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/request-finalize-approval`,
    {
      method: "POST",
      body: {
        po_pdf_base64: body?.po_pdf_base64 ?? null,
        po_pdf_filename: body?.po_pdf_filename ?? null,
        remarks: body?.remarks ?? null,
      },
    },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function acceptScmPoApproval(orderId: string): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/accept-po-approval`,
    { method: "POST", body: {} },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function rejectScmFinalizeApproval(orderId: string): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/reject-finalize-approval`,
    { method: "POST", body: {} },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function withdrawScmFinalizeApproval(orderId: string): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/withdraw-finalize-approval`,
    { method: "POST", body: {} },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function reopenScmFinalizeApproval(orderId: string): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/reopen-finalize-approval`,
    { method: "POST", body: {} },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function finalizeScmOrder(
  orderId: string,
  body?: { po_pdf_base64?: string | null; po_pdf_filename?: string | null },
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(`${SCM_API}/orders/${orderId}/finalize`, {
    method: "POST",
    body: {
      po_pdf_base64: body?.po_pdf_base64 ?? null,
      po_pdf_filename: body?.po_pdf_filename ?? null,
    },
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export function peekVendorPosFromCache(): ScmVendorPo[] | null {
  return peekCachedValue<ScmVendorPo[]>(PROCUREMENT_VENDOR_POS_CACHE_KEY);
}

export async function listVendorPos(options?: { force?: boolean }): Promise<ScmVendorPo[]> {
  return cachedFetch(
    PROCUREMENT_VENDOR_POS_CACHE_KEY,
    PROCUREMENT_LIST_TTL_MS,
    async () => {
      const res = await apiClient<ScmVendorPo[]>(`${SCM_API}/vendor-pos`);
      return unwrapData(res);
    },
    { force: options?.force },
  );
}

export type ProcurementInventoryRow = {
  order_id: string | null;
  order_line_id?: string | null;
  receipt_batch_id?: string | null;
  grn_number: string;
  receipt_at: string | null;
  company_po_number: string;
  vendor_id: string | null;
  vendor_name?: string | null;
  payment_terms?: string | null;
  payment_due_date?: string | null;
  vendor_invoice_number?: string | null;
  vendor_invoice_date?: string | null;
  product_name: string | null;
  part_no?: string | null;
  /** Stable catalog code ITM-001… for the unique product. */
  item_code?: string | null;
  customer_name?: string | null;
  sales_spoc?: string | null;
  line_number: number;
  unit_index: number;
  serial_number: string;
  source: "grn" | "import" | string;
  received_quantity?: number;
  billing_quantity?: number;
  unit_cost?: number;
  tax_rate?: number;
  description?: string | null;
  stock_unit_id?: string | null;
  import_line_id?: string | null;
  /** ISO date (YYYY-MM-DD) when warranty ends; null if not set. */
  warranty_valid_till?: string | null;
  /** Days since vendor invoice date (or receipt date). */
  ageing_days?: number | null;
  /** True when this unit was taken out of on-hand stock (soft-deleted). */
  is_consumed?: boolean;
  /** Company-wide on-hand qty for this product name (GRN warehouse). */
  warehouse_on_hand_qty?: number | null;
};

export async function createPoFromInventory(payload: {
  vendor_id: string;
  entity_code: string;
  document_date?: string;
  payment_terms?: string | null;
  expected_delivery_date?: string | null;
  approved_by_name?: string | null;
  lines?: Array<{
    product_name: string;
    description?: string | null;
    quantity: number;
    unit_cost?: number;
    tax_rate?: number;
  }>;
  stock_unit_ids?: string[];
  import_line_ids?: string[];
  existing_order_id?: string | null;
  freight_amount?: number;
  freight_tax_rate?: number;
  source_of_supply?: string | null;
  billing_address?: string | null;
  shipping_address?: string | null;
  customer_name?: string | null;
}): Promise<ProcOrder> {
  const { ensureSessionBranch } = await import("@/lib/ensure-session-branch");
  const scope = await ensureSessionBranch();
  if (!scope?.branch_id) {
    throw new Error("Select a branch in your session before creating a purchase order");
  }
  const res = await apiClient<ProcOrder>(`${SCM_API}/inventory/purchase-orders`, {
    method: "POST",
    body: {
      vendor_id: payload.vendor_id,
      entity_code: payload.entity_code,
      document_date: payload.document_date || null,
      payment_terms: payload.payment_terms ?? null,
      expected_delivery_date: payload.expected_delivery_date || null,
      approved_by_name: payload.approved_by_name?.trim() || null,
      lines: payload.lines ?? [],
      stock_unit_ids: payload.stock_unit_ids ?? [],
      import_line_ids: payload.import_line_ids ?? [],
      existing_order_id: payload.existing_order_id ?? null,
      freight_amount: payload.freight_amount ?? 0,
      freight_tax_rate: payload.freight_tax_rate ?? 0,
      source_of_supply: payload.source_of_supply ?? null,
      billing_address: payload.billing_address?.trim() || null,
      shipping_address: payload.shipping_address?.trim() || null,
      customer_name: payload.customer_name?.trim() || null,
    },
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function listProcurementInventory(options?: {
  force?: boolean;
  orderId?: string | null;
  onHandOnly?: boolean;
}): Promise<ProcurementInventoryRow[]> {
  const orderId = (options?.orderId || "").trim();
  const onHandOnly = Boolean(options?.onHandOnly);
  const cacheKey = orderId
    ? `${PROCUREMENT_INVENTORY_CACHE_KEY}.order:${orderId}:${onHandOnly ? "onhand" : "all"}`
    : PROCUREMENT_INVENTORY_CACHE_KEY;
  const rows = await cachedFetch(
    cacheKey,
    orderId ? 30_000 : PROCUREMENT_LIST_TTL_MS,
    async () => {
      const res = await apiClient<ProcurementInventoryRow[]>(`${SCM_API}/inventory`, {
        query: {
          ...(orderId ? { order_id: orderId } : {}),
          ...(onHandOnly ? { on_hand_only: true } : {}),
        },
      });
      return unwrapData(res);
    },
    { force: options?.force },
  );
  // Do not keep an empty snapshot warm — stale [] hid real stock after API/scope fixes.
  if (rows.length === 0) {
    invalidateClientCache(cacheKey);
  }
  return rows;
}

export type ProcurementInventoryItemCodeCatalog = {
  codes_by_product: Record<string, string>;
  next_code: string;
  max_sequence: number;
};

/** Company ITM catalog + next code in series (read-only; does not allocate). */
export async function getProcurementInventoryItemCodes(): Promise<ProcurementInventoryItemCodeCatalog> {
  const res = await apiClient<ProcurementInventoryItemCodeCatalog>(
    `${SCM_API}/inventory/item-codes`,
  );
  return unwrapData(res);
}

export async function updateInventoryStockSerial(
  stockUnitId: string,
  serial_number: string,
): Promise<void> {
  await apiClient(`${SCM_API}/inventory/stock-units/${stockUnitId}/serial`, {
    method: "PATCH",
    body: { serial_number },
  });
  invalidateProcurementListCache();
}

export async function updateInventoryImportSerial(
  importLineId: string,
  serial_number: string,
): Promise<void> {
  await apiClient(`${SCM_API}/inventory/import-lines/${importLineId}/serial`, {
    method: "PATCH",
    body: { serial_number },
  });
  invalidateProcurementListCache();
}

export async function updateInventoryOrderLineDescription(
  orderLineId: string,
  description: string,
): Promise<void> {
  await apiClient(`${SCM_API}/inventory/order-lines/${orderLineId}/description`, {
    method: "PATCH",
    body: { description },
  });
  invalidateProcurementListCache();
}

export async function clearProcurementInventoryStock(): Promise<{ removed: number }> {
  const res = await apiClient<{ removed: number }>(`${SCM_API}/inventory/clear-stock`, {
    method: "POST",
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function consumeProcurementInventoryUnits(
  stockUnitIds: string[],
  companyId?: string | null,
): Promise<{ removed: number }> {
  const ids = [...new Set(stockUnitIds.map((id) => String(id || "").trim()).filter(Boolean))];
  if (ids.length === 0) return { removed: 0 };
  const res = await apiClient<{ removed: number }>(`${SCM_API}/inventory/consume-units`, {
    method: "POST",
    body: {
      stock_unit_ids: ids,
      company_id: companyId || null,
    },
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ScmDeliveryChallanRow = {
  id: string;
  order_id?: string | null;
  batch_key: string;
  kind: "delivery_challan" | "billing" | string;
  status: "pending" | "saved" | string;
  source?: string | null;
  challan_number?: string | null;
  challan_date?: string | null;
  purchase_order_number?: string | null;
  vendor_name?: string | null;
  customer_name?: string | null;
  items_summary?: string | null;
  grn_number?: string | null;
  stock_unit_ids?: string[];
  payload?: Record<string, unknown> | null;
  created_at?: string | null;
};

export async function listScmDeliveryChallans(kind?: "delivery_challan" | "billing"): Promise<
  ScmDeliveryChallanRow[]
> {
  const res = await apiClient<ScmDeliveryChallanRow[]>(`${SCM_API}/delivery-challans`, {
    query: kind ? { kind } : undefined,
  });
  return unwrapData(res) ?? [];
}

export async function upsertScmDeliveryChallan(body: {
  batch_key: string;
  kind: "delivery_challan" | "billing";
  status?: "pending" | "saved";
  source?: string | null;
  order_id?: string | null;
  id?: string | null;
  challan_number?: string | null;
  challan_date?: string | null;
  purchase_order_number?: string | null;
  vendor_name?: string | null;
  customer_name?: string | null;
  items_summary?: string | null;
  grn_number?: string | null;
  stock_unit_ids?: string[] | null;
  payload?: Record<string, unknown> | null;
  consume_units?: boolean;
  company_id?: string | null;
}): Promise<ScmDeliveryChallanRow> {
  const res = await apiClient<ScmDeliveryChallanRow>(`${SCM_API}/delivery-challans`, {
    method: "POST",
    body,
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ProcurementInventoryImportLine = {
  product_name: string;
  serial_number: string;
  description?: string | null;
  order_id?: string | null;
  warranty_valid_till?: string | null;
  unit_cost?: number | null;
  received_on?: string | null;
  vendor_name?: string | null;
  vendor_invoice_number?: string | null;
  vendor_invoice_date?: string | null;
  part_no?: string | null;
  customer_name?: string | null;
  sales_spoc?: string | null;
  payment_terms?: string | null;
  payment_due_date?: string | null;
};

/** Larger batches = fewer POSTs (avoids write/upload rate limits on 20k+ unit sheets). */
const INVENTORY_IMPORT_BATCH_SIZE = 2_000;

export async function importProcurementInventory(
  lines: ProcurementInventoryImportLine[],
  options?: {
    batchSize?: number;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<{ imported: number }> {
  if (lines.length === 0) return { imported: 0 };

  const batchSize = Math.max(50, options?.batchSize ?? INVENTORY_IMPORT_BATCH_SIZE);
  let imported = 0;
  const total = lines.length;

  for (let start = 0; start < lines.length; start += batchSize) {
    const chunk = lines.slice(start, start + batchSize);
    const body = {
      lines: chunk.map((line) => ({
        product_name: line.product_name,
        serial_number: line.serial_number,
        description: line.description?.trim() || null,
        order_id: line.order_id || null,
        warranty_valid_till: line.warranty_valid_till?.trim() || null,
        unit_cost: line.unit_cost ?? null,
        received_on: line.received_on?.trim() || null,
        vendor_name: line.vendor_name?.trim() || null,
        vendor_invoice_number: line.vendor_invoice_number?.trim() || null,
        vendor_invoice_date: line.vendor_invoice_date?.trim() || null,
        part_no: line.part_no?.trim() || null,
        customer_name: line.customer_name?.trim() || null,
        sales_spoc: line.sales_spoc?.trim() || null,
        payment_terms: line.payment_terms?.trim() || null,
        payment_due_date: line.payment_due_date?.trim() || null,
      })),
    };
    let attempt = 0;
    for (; ;) {
      try {
        const res = await apiClient<{ imported: number }>(`${SCM_API}/inventory/import`, {
          method: "POST",
          body,
        });
        imported += unwrapData(res).imported;
        options?.onProgress?.(Math.min(imported, total), total);
        break;
      } catch (err) {
        attempt += 1;
        const message = err instanceof Error ? err.message : String(err ?? "");
        const retryable =
          /too many requests|rate limit|429/i.test(message) && attempt <= 5;
        if (!retryable) throw err;
        const waitMs = Math.min(30_000, 1_500 * 2 ** (attempt - 1));
        options?.onProgress?.(imported, total);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  invalidateProcurementListCache();
  return { imported };
}

export type ScmReceiptBatchLine = {
  order_line_id: string;
  line_number: number;
  product_name: string | null;
  quantity: number;
  serial_numbers?: string[] | null;
  billing?: boolean;
  billing_quantity?: number;
  delivery_challan_quantity?: number;
};

export type ScmReceiptBatch = {
  id: string | null;
  sequence: number;
  grn_number: string;
  receipt_at: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  vendor_dispatch_id?: string | null;
  vendor_dispatch_sequence?: number | null;
  vendor_invoice_number?: string | null;
  vendor_invoice_date?: string | null;
  vendor_invoice_quantity?: number | null;
  vendor_invoice_subtotal?: number | null;
  reversed?: boolean;
  reversal_status?: string;
  reversed_at?: string | null;
  reversed_by?: string | null;
  reversal_reason?: string | null;
  lines: ScmReceiptBatchLine[];
  attachments?: ReceiptBatchAttachment[];
};

export type VendorInvoiceExtractResult = {
  vendor_invoice_number: string | null;
  vendor_invoice_date: string | null;
  vendor_invoice_quantity: number | null;
  vendor_invoice_subtotal: number | null;
};

export async function extractVendorInvoiceFromFile(
  file: File,
): Promise<VendorInvoiceExtractResult> {
  const { fileToBase64 } = await import("@/services/sales-crm-service");
  const content_base64 = await fileToBase64(file);
  const res = await apiClient<VendorInvoiceExtractResult>(`${SCM_API}/vendor-invoice/extract`, {
    method: "POST",
    body: { file_name: file.name, content_base64 },
  });
  return unwrapData(res);
}

export async function saveReceiptBatchVendorInvoice(
  batchId: string,
  body: {
    vendor_invoice_number?: string | null;
    vendor_invoice_date?: string | null;
    vendor_invoice_quantity?: number | null;
    vendor_invoice_subtotal?: number | null;
    file_name?: string | null;
    content_base64?: string | null;
    content_type?: string | null;
    branch_id: string;
    company_id?: string | null;
  },
): Promise<ScmReceiptBatch> {
  const res = await apiClient<ScmReceiptBatch>(
    `${SCM_API}/receipt-batches/${batchId}/vendor-invoice`,
    { method: "PATCH", body },
  );
  return unwrapData(res);
}

export async function listOrderReceiptBatches(orderId: string): Promise<ScmReceiptBatch[]> {
  const res = await apiClient<ScmReceiptBatch[]>(
    `${SCM_API}/orders/${orderId}/receipt-batches`,
  );
  return unwrapData(res);
}

export async function reverseReceiptBatch(
  batchId: string,
  reason: string,
): Promise<ScmReceiptBatch> {
  const res = await apiClient<ScmReceiptBatch>(
    `${SCM_API}/receipt-batches/${batchId}/reverse`,
    { method: "POST", body: { reason } },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export type ReceiptBatchAttachment = {
  id: string;
  file_name: string;
  content_type: string | null;
  size: number | null;
  category?: string | null;
};

export async function listReceiptBatchAttachments(
  batchId: string,
): Promise<ReceiptBatchAttachment[]> {
  const res = await apiClient<ReceiptBatchAttachment[]>(
    `${SCM_API}/receipt-batches/${batchId}/attachments`,
  );
  return unwrapData(res);
}

/** Prefer the My Jobs vendor-invoice upload over older GRN/PO PDFs on the same batch. */
export function pickVendorInvoiceAttachment(
  attachments: ReceiptBatchAttachment[],
): ReceiptBatchAttachment | null {
  if (!attachments.length) return null;
  const byCategory = attachments.find(
    (file) => (file.category || "").toLowerCase() === "vendor_invoice",
  );
  if (byCategory) return byCategory;
  const byName = [...attachments]
    .reverse()
    .find((file) => /invoice|bill|tax/i.test(file.file_name || ""));
  if (byName) return byName;
  const pdf = [...attachments].reverse().find((file) => /\.pdf$/i.test(file.file_name || ""));
  return pdf || attachments[attachments.length - 1] || attachments[0] || null;
}

/**
 * Download (and optionally open) a receipt-batch attachment.
 * Uses the shared API blob client so auth / same-origin rewrite match the rest of the app.
 */
export async function openReceiptBatchAttachment(
  attachmentId: string,
  options?: {
    download?: boolean;
    fileName?: string | null;
    /** Window opened synchronously on click (survives popup blockers after await). */
    pendingWindow?: Window | null;
    /** Override blob fetch timeout (default 90s for invoice documents). */
    timeoutMs?: number;
  },
): Promise<void> {
  const forceDownload = options?.download !== false;
  const pending = options?.pendingWindow ?? null;
  // Prefer absolute API origin for binary downloads when configured — avoids Next
  // rewrite buffering hangs on attachment content (same approach as asset documents).
  const configured = (process.env.NEXT_PUBLIC_API_URL || "").trim().replace(/\/+$/, "");
  const binaryBase = /^https?:\/\//i.test(configured)
    ? configured
    : /^https?:\/\//i.test(env.apiUrlFallback)
      ? env.apiUrlFallback
      : undefined;
  const result = await apiGetBlob(
    `${SCM_API}/receipt-batch-attachments/${encodeURIComponent(attachmentId)}/content`,
    undefined,
    {
      ...(binaryBase ? { baseUrl: binaryBase } : {}),
      timeoutMs: options?.timeoutMs ?? 90_000,
    },
  );
  if (result.kind === "legacy") {
    if (pending && !pending.closed) {
      pending.location.href = result.externalUrl;
      return;
    }
    window.open(result.externalUrl, "_blank", "noopener,noreferrer");
    return;
  }
  if (!result.blob || result.blob.size <= 0) {
    pending?.close();
    throw new Error("Invoice document is empty or could not be loaded.");
  }
  const fileName =
    (options?.fileName || "").trim() || result.filename || "invoice.pdf";
  if (forceDownload) {
    triggerBlobDownload(result.blob, fileName);
  }
  const url = URL.createObjectURL(result.blob);
  if (pending && !pending.closed) {
    pending.location.href = url;
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  if (!forceDownload && isInlineSafeAttachment(fileName, result.contentType || result.blob.type)) {
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (opened) return;
  }
  if (!forceDownload) {
    triggerBlobDownload(result.blob, fileName);
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

export type ScmCommercialAttachment = {
  id: string;
  file_name: string;
  content_type: string | null;
  size: number | null;
  category: string;
  remarks: string | null;
  entity_type: string;
  entity_id: string;
  source?: string;
  external_url?: string | null;
};

async function fetchScmCommercialAttachmentBlob(
  attachmentId: string,
  options?: { download?: boolean },
): Promise<{ blob: Blob; fileName: string | null }> {
  const download = options?.download ?? false;
  const token = getAccessToken();
  const qs = download ? "?download=true" : "";
  const response = await fetch(
    `${env.apiUrl}${SCM_API}/commercial-attachments/${attachmentId}/content${qs}`,
    {
      headers: {
        Accept: "*/*",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      cache: "no-store",
      redirect: "follow",
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to ${download ? "download" : "open"} attachment (${response.status})`);
  }
  const headerType = response.headers.get("content-type") || "";
  const raw = await response.blob();
  const blob =
    raw.type && raw.type !== "application/octet-stream"
      ? raw
      : new Blob([raw], { type: headerType || raw.type || "application/octet-stream" });
  const disposition = response.headers.get("content-disposition") || "";
  const match = /filename\*?=(?:UTF-8''|")?([^\";]+)/i.exec(disposition);
  const fileName = match ? decodeURIComponent(match[1].replace(/"/g, "")) : null;
  return { blob, fileName };
}

/** Open CRM/OVF/PO commercial attachment inline (PDF/images) or via external URL. */
export async function openScmCommercialAttachment(
  attachmentId: string,
  attachment?: Pick<ScmCommercialAttachment, "source" | "external_url" | "file_name">,
): Promise<void> {
  const external = attachment?.external_url?.trim();
  const source = (attachment?.source || "upload").toLowerCase();
  if (external && (source !== "upload" || /^https?:\/\//i.test(external))) {
    window.open(external, "_blank", "noopener,noreferrer");
    return;
  }

  const { blob } = await fetchScmCommercialAttachmentBlob(attachmentId, { download: false });
  const name = attachment?.file_name || "document";
  if (!isInlineSafeAttachment(name, blob.type)) {
    triggerBlobDownload(blob, name);
    return;
  }
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Download commercial attachment with original file name. */
export async function downloadScmCommercialAttachment(
  attachmentId: string,
  fileName: string,
  attachment?: Pick<ScmCommercialAttachment, "source" | "external_url">,
): Promise<void> {
  const external = attachment?.external_url?.trim();
  const source = (attachment?.source || "upload").toLowerCase();
  if (external && (source !== "upload" || /^https?:\/\//i.test(external))) {
    const a = document.createElement("a");
    a.href = external;
    a.download = fileName;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
    return;
  }

  const { blob, fileName: headerName } = await fetchScmCommercialAttachmentBlob(attachmentId, {
    download: true,
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = headerName || fileName || "download";
  a.click();
  URL.revokeObjectURL(url);
}

export async function listScmOvfAttachments(ovfId: string): Promise<ScmCommercialAttachment[]> {
  const res = await apiClient<ScmCommercialAttachment[]>(
    `${SCM_API}/ovf/${ovfId}/attachments`,
  );
  return unwrapData(res);
}

export async function uploadScmOvfAttachment(
  ovfId: string,
  body: {
    file_name: string;
    content_base64: string;
    content_type?: string | null;
    branch_id: string;
    company_id?: string | null;
    category?: string;
    remarks?: string | null;
  },
): Promise<ScmCommercialAttachment> {
  const res = await apiClient<ScmCommercialAttachment>(`${SCM_API}/ovf/${ovfId}/attachments`, {
    method: "POST",
    body,
  });
  return unwrapData(res);
}

export async function listScmPoAttachments(orderId: string): Promise<ScmCommercialAttachment[]> {
  const res = await apiClient<ScmCommercialAttachment[]>(
    `${SCM_API}/orders/${orderId}/attachments`,
  );
  return unwrapData(res);
}

export async function listScmOrderCommercialDocuments(
  orderId: string,
): Promise<ScmCommercialAttachment[]> {
  const res = await apiClient<ScmCommercialAttachment[]>(
    `${SCM_API}/orders/${orderId}/commercial-documents`,
  );
  return unwrapData(res);
}

export async function uploadScmPoAttachment(
  orderId: string,
  body: {
    file_name: string;
    content_base64: string;
    content_type?: string | null;
    branch_id: string;
    company_id?: string | null;
    category?: string;
    remarks?: string | null;
  },
): Promise<ScmCommercialAttachment> {
  const res = await apiClient<ScmCommercialAttachment>(
    `${SCM_API}/orders/${orderId}/attachments`,
    {
      method: "POST",
      body,
    },
  );
  return unwrapData(res);
}

/** OVF + PO commercial pack used when sending a PO for admin approval. */
export async function collectPoApprovalDocuments(input: {
  orderId: string;
  ovfId?: string | null;
}): Promise<
  Array<{
    id: string;
    fileName: string;
    category: string;
    remarks: string | null;
    entityType: string;
    source: "ovf" | "po";
    attachmentSource?: string;
    externalUrl?: string | null;
  }>
> {
  const docs = await listScmOrderCommercialDocuments(input.orderId).catch(async () => {
    const [ovfDocs, poDocs] = await Promise.all([
      input.ovfId
        ? listScmOvfAttachments(input.ovfId).catch(() => [] as ScmCommercialAttachment[])
        : Promise.resolve([] as ScmCommercialAttachment[]),
      listScmPoAttachments(input.orderId).catch(() => [] as ScmCommercialAttachment[]),
    ]);
    return [...ovfDocs, ...poDocs];
  });
  return docs.map((row) => ({
    id: row.id,
    fileName: row.file_name,
    category: row.category || "other",
    remarks: row.remarks || null,
    entityType: row.entity_type,
    source: row.entity_type === "purchase_order" ? ("po" as const) : ("ovf" as const),
    attachmentSource: row.source || "upload",
    externalUrl: row.external_url || null,
  }));
}

export async function getPurchaseOrder(
  orderId: string,
  options?: { includeCommercial?: boolean },
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(`/procurement/orders/${orderId}`, {
    method: "GET",
    query: options?.includeCommercial ? { include_commercial: true } : undefined,
  });
  return unwrapData(res);
}

export async function cancelPurchaseOrder(orderId: string): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(`/procurement/orders/${orderId}/cancel`, {
    method: "POST",
  });
  invalidateProcurementListCache();
  return unwrapData(res);
}

async function fetchPurchaseOrders(options?: {
  includeCommercial?: boolean;
}): Promise<ProcOrder[]> {
  const res = await resourceService.list<ProcOrder>("/procurement/orders", {
    page: 1,
    page_size: 200,
    ...(options?.includeCommercial ? { include_commercial: true } : {}),
  });
  return normalizeRows(res.data) as unknown as ProcOrder[];
}

export async function listPurchaseOrders(options?: {
  includeCommercial?: boolean;
  force?: boolean;
}): Promise<ProcOrder[]> {
  if (options?.includeCommercial) {
    return fetchPurchaseOrders({ includeCommercial: true });
  }
  return cachedFetch(
    PROCUREMENT_ORDERS_CACHE_KEY,
    PROCUREMENT_LIST_TTL_MS,
    async () => {
      try {
        return await fetchPurchaseOrders();
      } catch (err) {
        // One short retry - API is often briefly unreachable right after Docker recreate.
        if (err instanceof ApiClientError && err.status === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          return fetchPurchaseOrders();
        }
        throw err;
      }
    },
    { force: options?.force },
  );
}

export function peekPurchaseOrdersFromCache(): ProcOrder[] | null {
  return peekCachedValue<ProcOrder[]>(PROCUREMENT_ORDERS_CACHE_KEY);
}

export type ProcGrn = {
  id: string;
  document_number: string;
  document_date: string;
  order_header_id: string;
  vendor_id: string;
  status: string;
  subtotal_amount: number;
  version: number;
  lines: Array<{
    id: string;
    order_line_id: string;
    line_number: number;
    product_id: string;
    quantity: number;
    quantity_rejected: number;
    status: string;
  }>;
};

export async function listGoodsReceipts(): Promise<ProcGrn[]> {
  const res = await resourceService.list<ProcGrn>("/procurement/grns");
  return normalizeRows(res.data) as unknown as ProcGrn[];
}

export async function getGoodsReceipt(grnId: string): Promise<ProcGrn> {
  const res = await resourceService.get<ProcGrn>("/procurement/grns", grnId);
  return unwrapData(res);
}

export async function updateLineReceipt(
  orderId: string,
  lineId: string,
  body: {
    quantity_received: number;
    grn_status?: string | null;
    serial_numbers?: string[] | null;
    billing?: boolean;
    billing_quantity?: number;
    delivery_challan_quantity?: number;
    vendor_dispatch_id?: string | null;
  },
): Promise<ProcOrder> {
  const res = await apiClient<ProcOrder>(
    `${SCM_API}/orders/${orderId}/lines/${lineId}/receipt`,
    { method: "PATCH", body },
  );
  invalidateProcurementListCache();
  return unwrapData(res);
}

export async function uploadReceiptBatchAttachment(
  batchId: string,
  body: {
    file_name: string;
    content_base64: string;
    content_type?: string | null;
    branch_id: string;
    company_id?: string | null;
  },
): Promise<{ id: string; file_name: string }> {
  const res = await apiClient<{ id: string; file_name: string }>(
    `${SCM_API}/receipt-batches/${batchId}/attachments`,
    { method: "POST", body },
  );
  return unwrapData(res);
}

export type VendorPostalAddress = {
  country: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
};

export type VendorAddressEntry = {
  address: string;
  gstNumber: string;
  sourceOfSupply: string;
  destinationOfSupply: string;
  billing?: VendorPostalAddress;
  shipping?: VendorPostalAddress;
};

export type VendorDocument = {
  doc_type: string;
  file_name: string;
  mime_type?: string | null;
  content_base64?: string | null;
};

export type VendorOption = {
  id: string;
  label: string;
  /** Primary / selected display address */
  address: string;
  /** Address lines only (for display / legacy) */
  addresses: string[];
  /** Full address book: each GST registration can have its own supply states */
  addressEntries: VendorAddressEntry[];
  taxNumber: string;
  vendorCode?: string;
  vendorType?: string;
  status?: string;
  version?: number;
  companyId?: string;
  branchId?: string;
  email?: string;
  mobile?: string;
  contactFirstName?: string;
  contactLastName?: string;
  documents?: VendorDocument[];
};

export function emptyPostalAddress(
  partial?: Partial<VendorPostalAddress>,
): VendorPostalAddress {
  return {
    country: partial?.country?.trim() || "India",
    street: partial?.street?.trim() || "",
    city: partial?.city?.trim() || "",
    state: partial?.state?.trim() || "",
    pincode: partial?.pincode?.trim() || "",
  };
}

export function composePostalAddress(addr?: VendorPostalAddress | null): string {
  if (!addr) return "";
  return [addr.street, addr.city, addr.state, addr.country, addr.pincode]
    .map((part) => (part || "").trim())
    .filter(Boolean)
    .join(", ");
}

function parsePostalAddress(value: unknown): VendorPostalAddress | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const street =
    (typeof row.street === "string" && row.street) ||
    (typeof row.line1 === "string" && row.line1) ||
    (typeof row.address === "string" && row.address) ||
    "";
  const city = typeof row.city === "string" ? row.city : "";
  const state = typeof row.state === "string" ? row.state : "";
  const pincode =
    (typeof row.pincode === "string" && row.pincode) ||
    (typeof row.postal_code === "string" && row.postal_code) ||
    "";
  const country =
    (typeof row.country === "string" && row.country) ||
    (typeof row.country_code === "string" && row.country_code === "IN" ? "India" : "") ||
    "India";
  if (!street && !city && !state && !pincode) return undefined;
  return emptyPostalAddress({ country, street, city, state, pincode });
}

function formatAddressJson(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const addr = value as Record<string, unknown>;
  if (typeof addr.address === "string" && addr.address.trim()) {
    return addr.address.trim();
  }
  if (typeof addr.line1 === "string" && addr.line1.trim() && !addr.city) {
    return addr.line1.trim();
  }
  const structured = [addr.line1, addr.city, addr.state, addr.country_code, addr.postal_code]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
  return structured;
}

function emptyAddressEntry(partial?: Partial<VendorAddressEntry>): VendorAddressEntry {
  const billing = partial?.billing
    ? emptyPostalAddress(partial.billing)
    : undefined;
  const shipping = partial?.shipping
    ? emptyPostalAddress(partial.shipping)
    : undefined;
  const composed =
    partial?.address?.trim() ||
    composePostalAddress(billing) ||
    composePostalAddress(shipping) ||
    "";
  return {
    address: composed,
    gstNumber: partial?.gstNumber?.trim() || "",
    sourceOfSupply: partial?.sourceOfSupply?.trim() || "",
    destinationOfSupply: partial?.destinationOfSupply?.trim() || "",
    billing,
    shipping,
  };
}

function parseAddressEntry(entry: unknown, fallbackGst = ""): VendorAddressEntry | null {
  if (typeof entry === "string") {
    const address = entry.trim();
    if (!address) return null;
    return emptyAddressEntry({ address, gstNumber: fallbackGst });
  }
  if (!entry || typeof entry !== "object") return null;
  const row = entry as Record<string, unknown>;
  const billing = parsePostalAddress(row.billing) || parsePostalAddress(row);
  const shipping = parsePostalAddress(row.shipping);
  const address =
    formatAddressJson(row) ||
    (typeof row.address === "string" ? row.address.trim() : "") ||
    composePostalAddress(billing) ||
    composePostalAddress(shipping);
  if (!address) return null;
  return emptyAddressEntry({
    address,
    gstNumber:
      (typeof row.gst_number === "string" && row.gst_number) ||
      (typeof row.gstNumber === "string" && row.gstNumber) ||
      (typeof row.tax_number === "string" && row.tax_number) ||
      fallbackGst,
    sourceOfSupply: normalizeIndianState(
      (typeof row.source_of_supply === "string" && row.source_of_supply) ||
        (typeof row.sourceOfSupply === "string" && row.sourceOfSupply) ||
        "",
    ),
    destinationOfSupply:
      (typeof row.destination_of_supply === "string" && row.destination_of_supply) ||
      (typeof row.destinationOfSupply === "string" && row.destinationOfSupply) ||
      "",
    billing,
    shipping,
  });
}

export function parseVendorAddressEntries(
  value: unknown,
  fallbackGst = "",
): VendorAddressEntry[] {
  if (!value || typeof value !== "object") return [];
  const addr = value as Record<string, unknown>;
  const entries: VendorAddressEntry[] = [];
  if (Array.isArray(addr.addresses)) {
    for (const entry of addr.addresses) {
      const parsed = parseAddressEntry(entry, entries.length === 0 ? fallbackGst : "");
      if (parsed) entries.push(parsed);
    }
  }
  if (entries.length === 0) {
    const primary = parseAddressEntry(addr, fallbackGst);
    if (primary) entries.push(primary);
  }
  const parentState = typeof addr.state === "string" ? addr.state : "";
  return entries.map((entry) => applyResolvedVendorState(entry, parentState));
}

/** Address State is the saved place of supply. Codes like HR become Haryana. */
function applyResolvedVendorState(
  entry: VendorAddressEntry,
  parentState = "",
): VendorAddressEntry {
  const state = normalizeIndianState(
    entry.billing?.state ||
      entry.shipping?.state ||
      entry.sourceOfSupply ||
      parentState,
  );
  if (!state) return entry;
  const billing = emptyPostalAddress({
    country: entry.billing?.country,
    street: entry.billing?.street || entry.address,
    city: entry.billing?.city,
    state,
    pincode: entry.billing?.pincode,
  });
  return {
    ...entry,
    sourceOfSupply: state,
    billing,
    shipping: entry.shipping
      ? emptyPostalAddress({
          ...entry.shipping,
          state: normalizeIndianState(entry.shipping.state) || state,
        })
      : emptyPostalAddress(billing),
  };
}

function parseVendorAddresses(value: unknown): string[] {
  return parseVendorAddressEntries(value).map((entry) => entry.address);
}

export function buildVendorAddressJson(
  addresses: Array<string | VendorAddressEntry>,
  extras?: {
    contactFirstName?: string;
    contactLastName?: string;
    documents?: VendorDocument[];
  },
): Record<string, unknown> | null {
  const entries = addresses
    .map((entry) =>
      typeof entry === "string"
        ? emptyAddressEntry({ address: entry })
        : emptyAddressEntry(entry),
    )
    .filter((entry) => entry.address || entry.gstNumber)
    .map((entry) => applyResolvedVendorState(entry));
  if (entries.length === 0) return null;
  const primary = entries[0];
  const billing =
    primary.billing ||
    emptyPostalAddress({
      street: primary.address || "",
    });
  // Free-form Excel address often lands only on `address` — keep it on street/line1.
  if (!billing.street.trim() && primary.address.trim()) {
    billing.street = primary.address.trim();
  }
  const documents = (extras?.documents || [])
    .map((doc) => ({
      doc_type: (doc.doc_type || "").trim(),
      file_name: (doc.file_name || "").trim(),
      mime_type: (doc.mime_type || "").trim() || null,
      content_base64: (doc.content_base64 || "").trim() || null,
    }))
    .filter((doc) => doc.file_name);
  return {
    line1: billing.street || primary.address || "",
    city: billing.city || "",
    country_code: billing.country === "India" || !billing.country ? "IN" : billing.country.slice(0, 3).toUpperCase(),
    postal_code: billing.pincode || null,
    // Address State is the saved place of supply (HR → Haryana). Legacy rows
    // that only stored Source of supply are copied onto State when saving.
    state: billing.state || null,
    contact: {
      first_name: extras?.contactFirstName?.trim() || null,
      last_name: extras?.contactLastName?.trim() || null,
    },
    documents,
    billing: {
      country: billing.country,
      street: billing.street,
      city: billing.city,
      state: billing.state,
      pincode: billing.pincode,
    },
    shipping: primary.shipping
      ? {
        country: primary.shipping.country,
        street: primary.shipping.street,
        city: primary.shipping.city,
        state: primary.shipping.state,
        pincode: primary.shipping.pincode,
      }
      : null,
    addresses: entries.map((entry) => ({
      address: entry.address,
      gst_number: entry.gstNumber || null,
      source_of_supply: entry.sourceOfSupply || null,
      destination_of_supply: entry.destinationOfSupply || null,
      billing: entry.billing
        ? {
          country: entry.billing.country,
          street: entry.billing.street,
          city: entry.billing.city,
          state: entry.billing.state,
          pincode: entry.billing.pincode,
        }
        : null,
      shipping: entry.shipping
        ? {
          country: entry.shipping.country,
          street: entry.shipping.street,
          city: entry.shipping.city,
          state: entry.shipping.state,
          pincode: entry.shipping.pincode,
        }
        : null,
    })),
  };
}

function toVendorOption(
  row: Record<string, unknown>,
  fallback?: {
    vendor_name?: string;
    vendor_type?: string;
    company_id?: string;
    branch_id?: string;
    addressEntries?: VendorAddressEntry[];
    email?: string;
    mobile?: string;
    contactFirstName?: string;
    contactLastName?: string;
    documents?: VendorDocument[];
  },
): VendorOption {
  const id = String(row.id ?? "");
  const taxNumber = typeof row.tax_number === "string" ? row.tax_number : "";
  const parsed = parseVendorAddressEntries(row.address_json, taxNumber);
  const fallbackEntries = fallback?.addressEntries?.filter((e) => e.address.trim()) || [];
  const addressEntries =
    fallbackEntries.length > parsed.length
      ? fallbackEntries
      : parsed.length > 0
        ? parsed
        : fallbackEntries;
  const addresses = addressEntries.map((e) => e.address);
  const addrJson =
    row.address_json && typeof row.address_json === "object"
      ? (row.address_json as Record<string, unknown>)
      : {};
  const contact =
    addrJson.contact && typeof addrJson.contact === "object"
      ? (addrJson.contact as Record<string, unknown>)
      : {};
  const rawDocs = Array.isArray(addrJson.documents) ? addrJson.documents : [];
  const documentsFromRow: VendorDocument[] = rawDocs
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const doc = item as Record<string, unknown>;
      const fileName = typeof doc.file_name === "string" ? doc.file_name.trim() : "";
      if (!fileName) return null;
      return {
        doc_type: typeof doc.doc_type === "string" ? doc.doc_type : "Other",
        file_name: fileName,
        mime_type: typeof doc.mime_type === "string" ? doc.mime_type : null,
        content_base64:
          typeof doc.content_base64 === "string" ? doc.content_base64 : null,
      } satisfies VendorDocument;
    })
    .filter((doc): doc is VendorDocument => Boolean(doc));
  return {
    id,
    label: String(row.vendor_name ?? fallback?.vendor_name ?? id).trim(),
    address: addresses[0] ?? "",
    addresses,
    addressEntries,
    taxNumber: taxNumber || addressEntries[0]?.gstNumber || "",
    vendorCode: typeof row.vendor_code === "string" ? row.vendor_code : undefined,
    vendorType:
      typeof row.vendor_type === "string" ? row.vendor_type : fallback?.vendor_type,
    status: typeof row.status === "string" ? row.status : undefined,
    version: typeof row.version === "number" ? row.version : undefined,
    companyId:
      row.company_id != null
        ? String(row.company_id)
        : fallback?.company_id,
    branchId:
      row.branch_id != null ? String(row.branch_id) : fallback?.branch_id,
    email:
      (typeof row.email === "string" && row.email) ||
      fallback?.email ||
      undefined,
    mobile:
      (typeof row.mobile === "string" && row.mobile) ||
      fallback?.mobile ||
      undefined,
    contactFirstName:
      (typeof contact.first_name === "string" && contact.first_name) ||
      fallback?.contactFirstName ||
      undefined,
    contactLastName:
      (typeof contact.last_name === "string" && contact.last_name) ||
      fallback?.contactLastName ||
      undefined,
    documents:
      documentsFromRow.length > 0 ? documentsFromRow : fallback?.documents || [],
  };
}

export function peekVendorOptionsFromCache(): VendorOption[] | null {
  return peekCachedValue<VendorOption[]>(PROCUREMENT_VENDOR_OPTIONS_CACHE_KEY);
}

export async function listVendorOptions(): Promise<VendorOption[]> {
  return cachedFetch(PROCUREMENT_VENDOR_OPTIONS_CACHE_KEY, 5 * 60_000, async () => {
    const pageSize = 200;
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= 50; page += 1) {
      const res = await resourceService.list<Record<string, unknown>>("/vendors", {
        page,
        page_size: pageSize,
      });
      const batch = normalizeRows(res.data);
      rows.push(...batch);
      if (batch.length < pageSize) break;
    }
    return rows.map((row) => toVendorOption(row)).filter((v) => v.id);
  });
}

export type VendorOptionInput = {
  vendor_name: string;
  company_id: string;
  branch_id: string;
  addresses?: string[];
  addressEntries?: VendorAddressEntry[];
  vendor_type?: string;
  email?: string | null;
  mobile?: string | null;
  contactFirstName?: string;
  contactLastName?: string;
  tax_number?: string | null;
  documents?: VendorDocument[];
};

function vendorCreateBody(input: VendorOptionInput) {
  // Keep rows that have either a postal address or a GST — GST-only must still persist.
  const addressEntries =
    input.addressEntries?.filter((e) => e.address.trim() || e.gstNumber.trim()) ||
    (input.addresses || []).map((address) => emptyAddressEntry({ address }));
  return {
    addressEntries,
    body: {
      vendor_name: input.vendor_name.trim(),
      vendor_type: input.vendor_type || "domestic",
      company_id: input.company_id,
      branch_id: input.branch_id,
      tax_number: input.tax_number?.trim() || addressEntries[0]?.gstNumber || null,
      email: input.email?.trim() || null,
      mobile: input.mobile?.trim() || null,
      address_json: buildVendorAddressJson(addressEntries, {
        contactFirstName: input.contactFirstName,
        contactLastName: input.contactLastName,
        documents: input.documents,
      }),
    },
  };
}

export async function createVendorOption(input: VendorOptionInput): Promise<VendorOption> {
  const { addressEntries, body } = vendorCreateBody(input);
  const res = await resourceService.create<Record<string, unknown>>("/vendors", body);
  invalidateClientCache("erp.procurement.vendor-options");
  const row = (res.data ?? res) as Record<string, unknown>;
  return toVendorOption(row, {
    vendor_name: input.vendor_name,
    vendor_type: input.vendor_type,
    company_id: input.company_id,
    branch_id: input.branch_id,
    addressEntries,
    email: input.email || undefined,
    mobile: input.mobile || undefined,
    contactFirstName: input.contactFirstName,
    contactLastName: input.contactLastName,
    documents: input.documents,
  });
}

/** One request for the whole file so the per-minute write limit does not stop halfway. */
export async function importVendorOptions(inputs: VendorOptionInput[]): Promise<VendorOption[]> {
  if (inputs.length === 0) return [];
  const prepared = inputs.map((input) => ({ input, ...vendorCreateBody(input) }));
  const res = await apiClient<Record<string, unknown>[]>("/vendors/import", {
    method: "POST",
    body: { vendors: prepared.map((item) => item.body) },
  });
  invalidateClientCache("erp.procurement.vendor-options");
  const rows = Array.isArray(res.data) ? res.data : [];
  return rows.map((row, index) => {
    const item = prepared[index];
    return toVendorOption(row, {
      vendor_name: item?.input.vendor_name,
      vendor_type: item?.input.vendor_type,
      company_id: item?.input.company_id,
      branch_id: item?.input.branch_id,
      addressEntries: item?.addressEntries,
      email: item?.input.email || undefined,
      mobile: item?.input.mobile || undefined,
      contactFirstName: item?.input.contactFirstName,
      contactLastName: item?.input.contactLastName,
      documents: item?.input.documents,
    });
  });
}

export async function resolveVendorOrgScope(): Promise<{
  company_id: string;
  branch_id: string;
} | null> {
  const vendors = await listVendorOptions().catch(() => [] as VendorOption[]);
  const fromVendor = vendors.find((v) => v.companyId && v.branchId);
  if (fromVendor?.companyId && fromVendor.branchId) {
    return { company_id: fromVendor.companyId, branch_id: fromVendor.branchId };
  }

  const queue = await listScmQueue().catch(() => []);
  const fromQueue = queue.find((row) => row.company_id && row.branch_id);
  if (fromQueue?.company_id && fromQueue.branch_id) {
    return { company_id: fromQueue.company_id, branch_id: fromQueue.branch_id };
  }

  const res = await resourceService.list<Record<string, unknown>>("/branches").catch(() => null);
  if (!res) return null;
  const rows = normalizeRows(res.data);
  const branch = rows.find((row) => row.id && row.company_id);
  if (!branch?.id || !branch.company_id) return null;
  return { company_id: String(branch.company_id), branch_id: String(branch.id) };
}

export async function updateVendorOption(input: {
  vendor_id: string;
  version: number;
  vendor_name: string;
  vendor_type?: string;
  tax_number?: string | null;
  addresses?: string[];
  addressEntries?: VendorAddressEntry[];
  email?: string | null;
  mobile?: string | null;
  contactFirstName?: string;
  contactLastName?: string;
  documents?: VendorDocument[];
}): Promise<VendorOption> {
  const addressEntries =
    input.addressEntries?.filter((e) => e.address.trim() || e.gstNumber.trim()) ||
    (input.addresses || []).map((address) => emptyAddressEntry({ address }));
  const res = await apiClient<Record<string, unknown>>(`/vendors/${input.vendor_id}`, {
    method: "PUT",
    body: {
      version: input.version,
      vendor_name: input.vendor_name.trim(),
      vendor_type: input.vendor_type || undefined,
      tax_number:
        input.tax_number?.trim() ||
        addressEntries[0]?.gstNumber ||
        null,
      email: input.email?.trim() || null,
      mobile: input.mobile?.trim() || null,
      address_json: buildVendorAddressJson(addressEntries, {
        contactFirstName: input.contactFirstName,
        contactLastName: input.contactLastName,
        documents: input.documents,
      }),
    },
  });
  invalidateClientCache("erp.procurement.vendor-options");
  const row = (res.data ?? res) as Record<string, unknown>;
  return toVendorOption(row, {
    vendor_name: input.vendor_name,
    vendor_type: input.vendor_type,
    addressEntries,
    email: input.email || undefined,
    mobile: input.mobile || undefined,
    contactFirstName: input.contactFirstName,
    contactLastName: input.contactLastName,
    documents: input.documents,
  });
}

export async function updateVendorAddresses(input: {
  vendor_id: string;
  version: number;
  addresses: Array<string | VendorAddressEntry>;
}): Promise<VendorOption> {
  const addressEntries = input.addresses
    .map((entry) =>
      typeof entry === "string"
        ? emptyAddressEntry({ address: entry })
        : emptyAddressEntry(entry),
    )
    .filter((entry) => entry.address);
  const res = await apiClient<Record<string, unknown>>(`/vendors/${input.vendor_id}`, {
    method: "PUT",
    body: {
      version: input.version,
      tax_number: addressEntries[0]?.gstNumber || null,
      address_json: buildVendorAddressJson(addressEntries),
    },
  });
  invalidateClientCache("erp.procurement.vendor-options");
  const row = (res.data ?? res) as Record<string, unknown>;
  return toVendorOption(row, { addressEntries });
}

export async function deleteVendorOption(vendorId: string): Promise<void> {
  await apiClient(`/vendors/${vendorId}`, { method: "DELETE" });
  invalidateClientCache("erp.procurement.vendor-options");
}

/** One request for the whole selection so the per-minute write limit does not stop halfway. */
export async function deleteVendorOptions(vendorIds: string[]): Promise<void> {
  if (vendorIds.length === 0) return;
  if (vendorIds.length === 1) {
    await deleteVendorOption(vendorIds[0]);
    return;
  }
  await apiClient("/vendors/bulk-delete", {
    method: "POST",
    body: { vendor_ids: vendorIds },
  });
  invalidateClientCache("erp.procurement.vendor-options");
}
