"use client";

/** Delivery challan queue - pending + saved DCs with generated GRN numbers. */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileDown, FileText, Receipt, RefreshCw, Truck } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { BillingInvoiceSplitsDialog } from "@/components/procurement/billing-invoice-splits-dialog";
import { InvoiceGenerationAssigneesDialog } from "@/components/procurement/invoice-generation-assignees-dialog";
import { procurementUi } from "@/components/procurement/procurement-ui";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  createInvoiceGenerationTasks,
  getInvoiceGenerationTaskForBatch,
  getPurchaseOrder,
  listInvoiceGenerationTasks,
  listInvoiceGenerationTasksForOrder,
  listOrderReceiptBatches,
  listProcurementInventory,
  listScmDeliveryChallans,
  type ScmDeliveryChallanRow,
  listReceiptBatchAttachments,
  openReceiptBatchAttachment,
  pickVendorInvoiceAttachment,
  type ProcGrnDocSplit,
  type ProcInvoiceGenerationTask,
  type ProcurementInventoryRow,
  type ReceiptBatchAttachment,
} from "@/services/procurement-service";
import { ApiClientError } from "@/services/api-client";
import {
  buildDeliveryChallanPdfInputFromRecordResolved,
  downloadDeliveryChallanPdf,
} from "@/utils/delivery-challan-pdf";
import {
  challanBillingTotals,
  emptyChallanLine,
  formatChallanItemsSummary,
  getDeliveryChallan,
  listDeliveryChallansByOrderId,
  peekNextDeliveryChallanNumber,
  upsertDeliveryChallan,
  type DeliveryChallanRecord,
  type GrnChallanKind,
} from "@/utils/delivery-challan-storage";
import {
  billingQueueRowsFromInvoiceTasks,
  listAllGrnChallansByKind,
  listDeliveryChallanQueueByKind,
  mergeBillingQueueWithApiRows,
  patchCustomerNameForOrder,
  patchPendingGrnChallan,
  pendingGrnChallanHref,
  rememberBillingReceiptBatch,
  invoiceAlreadyCreatedForChallan,
  upsertBillingQueueForOrder,
  upsertPendingGrnChallan,
  type PendingGrnChallan,
} from "@/utils/grn-challan-pending";
import { deliveryStatusUpdateHref } from "@/utils/delivery-status-routes";
import {
  deliveryStatusUiMode,
  ensureDeliveryStatusForChallan,
  getDeliveryStatus,
  upsertDeliveryChallanBilling,
} from "@/utils/delivery-status-storage";
import {
  formatGeneratedGrnNumbers,
  isGeneratedGrnNumber,
  resolveDisplayGrnNumbers,
  uniqueGeneratedGrnNumbers,
} from "@/utils/grn-number-display";
import { formatUniquePoLabels } from "@/utils/format-po-labels";

type QueueTab = GrnChallanKind;

/** Pending billing row id -> Accounts invoice task details for the list. */
type BillingInvoiceReadyMap = Record<
  string,
  {
    ready: boolean;
    invoiceNumber?: string;
    invoiceDate?: string;
    itemsSummary?: string;
    quantity?: number;
    amount?: number;
    /** Customer-side taxable amount (excl. tax). */
    customerAmount?: number;
    /** Customer-side tax. */
    customerTaxAmount?: number;
    /** Customer-side total with tax. */
    customerTotalAmount?: number;
    grnNumber?: string;
    status?: string;
    receiptBatchId?: string;
    attachmentId?: string;
    attachmentFileName?: string;
    taskId?: string;
    documentSplits?: ProcGrnDocSplit[];
  }
>;

function dcInvoiceBatchKey(challanId: string): string {
  return `dc-invoice:${challanId}`;
}

function challanWasDispatched(challanId: string): boolean {
  const status = getDeliveryStatus(challanId);
  if (!status) return false;
  return deliveryStatusUiMode(status) === "tracking";
}

function stripQuoteTag(value: string | null | undefined): string {
  return (value || "").replace(/\[quote:[^\]]+\]\s*/gi, "").trim();
}

async function resolveReceiptBatchId(row: PendingGrnChallan): Promise<string | null> {
  const key = (row.batchKey || "").trim();
  if (looksLikeUuid(key)) return key;
  const orderId = (row.orderId || "").trim();
  if (!looksLikeUuid(orderId)) return null;
  try {
    const batches = await listOrderReceiptBatches(orderId);
    const withId = batches.filter((batch) => looksLikeUuid(String(batch.id || "")));
    const latest = withId[withId.length - 1];
    return latest ? String(latest.id) : null;
  } catch {
    return null;
  }
}

function hydrateLocalChallanFromApi(row: ScmDeliveryChallanRow): void {
  const payload = row.payload;
  if (payload && typeof payload === "object" && typeof payload.id === "string") {
    upsertDeliveryChallan(payload as unknown as DeliveryChallanRecord);
  }
  const source = row.source;
  upsertPendingGrnChallan({
    orderId: String(row.order_id || row.id),
    batchKey: row.batch_key,
    grnNumber: row.grn_number || "-",
    purchaseOrderNumber: row.purchase_order_number || "",
    vendorName: row.vendor_name || "",
    customerName: row.customer_name || "",
    itemsSummary: row.items_summary || "-",
    kind: row.kind === "billing" ? "billing" : "delivery_challan",
    status: row.status === "saved" ? "saved" : "pending",
    docNumber: row.challan_number || undefined,
    docDate: row.challan_date || undefined,
    savedRecordId:
      payload && typeof payload.id === "string" ? payload.id : String(row.id),
    source:
      source === "ovf_stock" ||
      source === "ovf_grn_stock" ||
      source === "po_grn_stock" ||
      source === "grn"
        ? source
        : "po_grn_stock",
    stockUnitIds: row.stock_unit_ids || [],
    createdAt: row.created_at || undefined,
  });
}

function looksLikeUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value.trim(),
  );
}

function billingSplitInvoiceLabel(splits: ProcGrnDocSplit[] | undefined): string {
  const numbers = [
    ...new Set(
      (splits || [])
        .map((split) => (split.billing_invoice_number || "").trim())
        .filter(Boolean),
    ),
  ];
  if (numbers.length === 0) return "";
  if (numbers.length === 1) return numbers[0]!;
  return `${numbers[0]} +${numbers.length - 1}`;
}

function formatBillingQty(value: number | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "-";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e4) / 1e4);
}

function formatBillingAmount(value: number | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "-";
  return value.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function positiveAmount(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Customer OVF sale totals when present; otherwise the PO’s own amount/tax/total. */
function billingAmountsFromOrder(order: {
  customer_total?: number;
  customer_tax_amount?: number;
  customer_total_with_tax?: number;
  subtotal_amount?: number;
  tax_amount?: number;
  total_amount?: number;
  vendor_total?: number;
  vendor_tax_amount?: number;
  vendor_total_with_tax?: number;
}): { amount?: number; tax?: number; total?: number } {
  const customerAmount = positiveAmount(order.customer_total);
  const customerTax = positiveAmount(order.customer_tax_amount);
  const customerTotal = positiveAmount(order.customer_total_with_tax);
  if (customerAmount != null || customerTotal != null) {
    const amount =
      customerAmount ??
      (customerTotal != null && customerTax != null
        ? Math.max(0, customerTotal - customerTax)
        : customerTotal);
    const total =
      customerTotal ??
      (amount != null ? amount + (customerTax ?? 0) : undefined);
    const tax =
      customerTax ??
      (total != null && amount != null ? Math.max(0, total - amount) : undefined);
    return { amount, tax, total };
  }

  const poTax =
    positiveAmount(order.tax_amount) ?? positiveAmount(order.vendor_tax_amount);
  const poTotal =
    positiveAmount(order.total_amount) ??
    positiveAmount(order.vendor_total_with_tax) ??
    positiveAmount(order.vendor_total);
  const poAmount =
    positiveAmount(order.subtotal_amount) ??
    (poTotal != null && poTax != null ? Math.max(0, poTotal - poTax) : poTotal);
  return {
    amount: poAmount,
    tax:
      poTax ??
      (poTotal != null && poAmount != null ? Math.max(0, poTotal - poAmount) : undefined),
    total: poTotal ?? (poAmount != null ? poAmount + (poTax ?? 0) : undefined),
  };
}

/** Prefer a completed task that has invoice fields over a newer pending re-bill. */
function preferInvoiceTask(
  tasks: ProcInvoiceGenerationTask[],
): ProcInvoiceGenerationTask | null {
  if (tasks.length === 0) return null;
  const withInvoice = tasks.filter((t) => (t.invoice_number || "").trim());
  const completedWithInvoice = withInvoice.filter(
    (t) => String(t.status || "").toLowerCase() === "completed",
  );
  if (completedWithInvoice.length > 0) {
    return [...completedWithInvoice].sort((a, b) =>
      String(b.created_at || "").localeCompare(String(a.created_at || "")),
    )[0]!;
  }
  if (withInvoice.length > 0) {
    return [...withInvoice].sort((a, b) =>
      String(b.created_at || "").localeCompare(String(a.created_at || "")),
    )[0]!;
  }
  const completed = tasks.filter(
    (t) => String(t.status || "").toLowerCase() === "completed",
  );
  if (completed.length > 0) {
    return [...completed].sort((a, b) =>
      String(b.created_at || "").localeCompare(String(a.created_at || "")),
    )[0]!;
  }
  return [...tasks].sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || "")),
  )[0]!;
}

function pickInvoiceTaskForRow(
  row: PendingGrnChallan,
  tasks: ProcInvoiceGenerationTask[],
): ProcInvoiceGenerationTask | null {
  if (tasks.length === 0) return null;
  const batchId = row.batchKey?.trim() || "";
  if (looksLikeUuid(batchId)) {
    const byBatch = tasks.filter((t) => String(t.receipt_batch_id) === batchId);
    const preferred = preferInvoiceTask(byBatch);
    if (preferred) return preferred;
  }
  const docNumber = (row.docNumber || "").trim().toLowerCase();
  if (docNumber && docNumber !== "-") {
    const byInvoice = tasks.filter(
      (t) => (t.invoice_number || "").trim().toLowerCase() === docNumber,
    );
    const preferred = preferInvoiceTask(byInvoice);
    if (preferred) return preferred;
  }
  const summary = stripQuoteTag(row.itemsSummary || "").toLowerCase();
  if (summary && summary !== "-") {
    const bySummary = tasks.filter(
      (t) => stripQuoteTag(t.items_summary || "").toLowerCase() === summary,
    );
    const preferred = preferInvoiceTask(bySummary);
    if (preferred) return preferred;
  }
  // Only fall back to a lone task for this order — never stamp one completed
  // invoice onto every unmatched billing row (that duplicates invoice numbers).
  if (tasks.length === 1) return tasks[0];
  const pendingOnly = tasks.filter((t) => t.status === "pending");
  if (pendingOnly.length === 1) return pendingOnly[0];
  return null;
}

/**
 * Mirror open / recent invoice-generation tasks into the Billing queue.
 * GRN save creates server tasks without always writing localStorage rows.
 * Every procurement user gets the same rows via tenant task list + this sync.
 */
function syncBillingQueueFromInvoiceTasks(tasks: ProcInvoiceGenerationTask[]): void {
  const byBatch = new Map<string, ProcInvoiceGenerationTask[]>();
  for (const task of tasks) {
    const orderId = String(task.order_header_id || "").trim();
    if (!looksLikeUuid(orderId)) continue;
    const batchId = String(task.receipt_batch_id || "").trim();
    const batchKey = looksLikeUuid(batchId) ? batchId : `invoice-task:${task.id}`;
    const list = byBatch.get(batchKey) ?? [];
    list.push(task);
    byBatch.set(batchKey, list);
  }
  for (const [batchKey, batchTasks] of byBatch.entries()) {
    const task = preferInvoiceTask(batchTasks);
    if (!task) continue;
    const orderId = String(task.order_header_id || "").trim();
    if (!looksLikeUuid(orderId)) continue;
    const companyPo = (task.purchase_order_number || "").trim();
    const invoiceNumber = (task.invoice_number || "").trim();
    const invoiceDate = (task.invoice_date || "").trim().slice(0, 10);
    const completed = String(task.status || "").toLowerCase() === "completed";
    // Never wipe a known invoice with a pending re-bill that has blank fields.
    const patch: Parameters<typeof upsertBillingQueueForOrder>[0] = {
      orderId,
      batchKey,
      grnNumber: (task.grn_number || "").trim() || "-",
      purchaseOrderNumber: companyPo,
      vendorName: (task.vendor_name || "").trim(),
      customerName: (task.customer_name || "").trim(),
      itemsSummary: stripQuoteTag(task.items_summary) || "-",
      kind: "billing",
      source: "grn",
      createdAt: task.created_at || undefined,
    };
    if (invoiceNumber) patch.docNumber = invoiceNumber;
    if (invoiceDate) patch.docDate = invoiceDate;
    if (completed && invoiceNumber) patch.status = "saved";
    upsertBillingQueueForOrder(patch);
    if (looksLikeUuid(batchKey)) {
      rememberBillingReceiptBatch(
        {
          id: batchKey,
          orderId,
          batchKey,
          kind: "billing",
        },
        batchKey,
      );
    }
  }
}

/** One billing row per invoice; pending (no invoice yet) → one per PO/order. */
function collapseBillingQueueRows(
  rows: PendingGrnChallan[],
  readiness: BillingInvoiceReadyMap,
): PendingGrnChallan[] {
  const groups = new Map<string, PendingGrnChallan>();
  const rank = (row: PendingGrnChallan) => {
    const meta = readiness[row.id];
    const invoice = (meta?.invoiceNumber || row.docNumber || "").trim();
    const date = (meta?.invoiceDate || row.docDate || row.createdAt || "").trim();
    const uuidBatch = looksLikeUuid(row.batchKey || "") ? "1" : "0";
    return `${date}\0${uuidBatch}\0${row.createdAt}\0${invoice}`;
  };
  for (const row of rows) {
    const meta = readiness[row.id];
    const invoice = (meta?.invoiceNumber || row.docNumber || "").trim().toLowerCase();
    const order = (row.orderId || "").trim().toLowerCase();
    const po = (row.purchaseOrderNumber || "").trim().toLowerCase();
    const key =
      invoice && invoice !== "-"
        ? `inv:${order || po}:${invoice}`
        : `pending:${order || po || row.savedRecordId || row.id}`;
    const existing = groups.get(key);
    if (!existing || rank(row) > rank(existing)) {
      groups.set(key, row);
    }
  }
  return [...groups.values()];
}

function quantityFromItemsSummary(summary: string | undefined): number | undefined {
  const parsed = [...(summary || "").matchAll(/\((\d+(?:\.\d+)?)\)/g)].map((m) => Number(m[1]));
  const sum = parsed.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  return sum > 0 ? sum : undefined;
}

function groupInvoiceTasksByOrder(
  tasks: ProcInvoiceGenerationTask[],
): Map<string, ProcInvoiceGenerationTask[]> {
  const map = new Map<string, ProcInvoiceGenerationTask[]>();
  for (const task of tasks) {
    const orderId = String(task.order_header_id || "").trim();
    if (!orderId) continue;
    const list = map.get(orderId) ?? [];
    list.push(task);
    map.set(orderId, list);
  }
  return map;
}

function enrichBillingMeta(
  meta: BillingInvoiceReadyMap[string],
  row: PendingGrnChallan,
  customerTotals?: { amount?: number; tax?: number; total?: number },
): BillingInvoiceReadyMap[string] {
  const next = { ...meta };
  if (customerTotals?.amount != null) next.customerAmount = customerTotals.amount;
  if (customerTotals?.tax != null) next.customerTaxAmount = customerTotals.tax;
  if (customerTotals?.total != null) next.customerTotalAmount = customerTotals.total;
  if (!next.itemsSummary && row.itemsSummary?.trim()) {
    next.itemsSummary = stripQuoteTag(row.itemsSummary);
  }
  if (!next.grnNumber && row.grnNumber?.trim() && row.grnNumber !== "-") {
    next.grnNumber = row.grnNumber.trim();
  }
  if (next.quantity == null || next.quantity <= 0) {
    const fromSummary = quantityFromItemsSummary(next.itemsSummary || row.itemsSummary);
    if (fromSummary) next.quantity = fromSummary;
  }
  const batchId = row.batchKey?.trim() || "";
  if (!next.receiptBatchId && looksLikeUuid(batchId)) {
    next.receiptBatchId = batchId;
  }
  return next;
}

function readinessFromInvoiceTasks(
  rows: PendingGrnChallan[],
  tasksByOrder: Map<string, ProcInvoiceGenerationTask[]>,
  customerTotalsByOrder?: Map<string, { amount?: number; tax?: number; total?: number }>,
): BillingInvoiceReadyMap {
  const readiness: BillingInvoiceReadyMap = {};
  for (const row of rows) {
    const orderId = row.orderId?.trim() || "";
    const task = pickInvoiceTaskForRow(row, tasksByOrder.get(orderId) || []);
    readiness[row.id] = enrichBillingMeta(
      taskBillingMeta(task),
      row,
      orderId ? customerTotalsByOrder?.get(orderId) : undefined,
    );
  }
  return readiness;
}

function taskBillingMeta(task: ProcInvoiceGenerationTask | null): BillingInvoiceReadyMap[string] {
  if (!task) return { ready: false };
  const qty =
    Number(task.suggested_quantity) > 0
      ? Number(task.suggested_quantity)
      : Number(task.invoice_quantity) > 0
        ? Number(task.invoice_quantity)
        : undefined;
  const amount =
    Number(task.suggested_amount) > 0
      ? Number(task.suggested_amount)
      : Number(task.invoice_amount) > 0
        ? Number(task.invoice_amount)
        : undefined;
  const invoiceNumber = task.invoice_number?.trim() || undefined;
  const invoiceDate = task.invoice_date?.slice(0, 10) || undefined;
  const ready = task.status === "completed" && Boolean(invoiceNumber || invoiceDate);
  const receiptBatchId = String(task.receipt_batch_id || "").trim() || undefined;
  return {
    ready,
    invoiceNumber,
    invoiceDate,
    itemsSummary: task.items_summary?.trim() || undefined,
    quantity: qty,
    amount,
    grnNumber: task.grn_number?.trim() || undefined,
    status: task.status,
    receiptBatchId: receiptBatchId && looksLikeUuid(receiptBatchId) ? receiptBatchId : undefined,
    taskId: task.id,
    documentSplits: task.document_splits || [],
  };
}

function pickInvoiceAttachment(
  attachments: ReceiptBatchAttachment[],
): ReceiptBatchAttachment | null {
  return pickVendorInvoiceAttachment(attachments);
}

/** Prefer the delivery challan for Set dispatch; fall back to a billing record. */
function resolveBillingDispatchChallanId(
  row: PendingGrnChallan,
  invoiceNumber?: string,
): string | null {
  if (row.sourceChallanId && getDeliveryChallan(row.sourceChallanId)) {
    return row.sourceChallanId;
  }
  if (row.savedRecordId) {
    const saved = getDeliveryChallan(row.savedRecordId);
    if (saved?.sourceChallanId && getDeliveryChallan(saved.sourceChallanId)) {
      return saved.sourceChallanId;
    }
  }
  const orderId = (row.orderId || "").trim();
  if (orderId) {
    const delivery = listDeliveryChallansByOrderId(orderId).find(
      (challan) => (challan.grnKind || "delivery_challan") !== "billing",
    );
    if (delivery) return delivery.id;
  }
  if (row.savedRecordId && getDeliveryChallan(row.savedRecordId)) {
    return row.savedRecordId;
  }
  const invoice = (invoiceNumber || row.docNumber || "").trim().toLowerCase();
  if (invoice && invoice !== "-") {
    const byInvoice = listDeliveryChallansByOrderId(orderId || row.orderId || "").find(
      (challan) =>
        challan.grnKind === "billing" &&
        (challan.invoiceNumber || challan.challanNumber || "").trim().toLowerCase() ===
        invoice,
    );
    if (byInvoice) return byInvoice.id;
  }
  if (orderId) {
    const billing = listDeliveryChallansByOrderId(orderId).find(
      (challan) => challan.grnKind === "billing",
    );
    if (billing) return billing.id;
  }
  return null;
}

/** Ensure a challan exists so Billing Open can land on Delivery Status Set dispatch. */
function ensureBillingDispatchChallan(
  row: PendingGrnChallan,
  meta: BillingInvoiceReadyMap[string],
): string {
  const invoiceNumber = (meta.invoiceNumber || row.docNumber || "").trim();
  const existingId = resolveBillingDispatchChallanId(row, invoiceNumber);
  const invoiceDate =
    (meta.invoiceDate || row.docDate || "").trim().slice(0, 10) ||
    new Date().toISOString().slice(0, 10);

  if (existingId) {
    if (meta.ready && invoiceNumber) {
      upsertDeliveryChallanBilling({
        challanId: existingId,
        billStatus: "fully_billed",
        billedQuantity:
          meta.quantity != null && meta.quantity > 0 ? String(meta.quantity) : "0",
        billInvoiceNumber: invoiceNumber,
        billInvoiceDate: invoiceDate,
      });
    }
    const existing = getDeliveryChallan(existingId);
    const isDelivery =
      Boolean(existing) && (existing!.grnKind || "delivery_challan") !== "billing";
    patchPendingGrnChallan(row.orderId, row.batchKey, "billing", {
      status: "saved",
      ...(isDelivery
        ? { sourceChallanId: existingId }
        : { savedRecordId: existingId }),
      docNumber: invoiceNumber || row.docNumber,
      docDate: invoiceDate || row.docDate,
    });
    return existingId;
  }

  const batchKey = looksLikeUuid(row.batchKey || "") ? (row.batchKey || "").trim() : "";
  const qtyLabel =
    meta.quantity != null && meta.quantity > 0 ? String(meta.quantity) : "";
  const line = emptyChallanLine();
  const summary = stripQuoteTag(meta.itemsSummary || row.itemsSummary || "");
  if (summary && summary !== "-") {
    line.itemName = summary.replace(/\s*\(\d+(?:\.\d+)?\)/g, "").trim() || summary;
    line.quantitySent = qtyLabel;
  } else if (qtyLabel) {
    line.itemName = "Item";
    line.quantitySent = qtyLabel;
  }

  const saved = upsertDeliveryChallan({
    id: crypto.randomUUID(),
    orderId: looksLikeUuid(row.orderId || "") ? row.orderId : null,
    challanNumber: invoiceNumber || peekNextDeliveryChallanNumber(),
    challanDate: invoiceDate,
    entityName: "",
    entityAddressBlock: "",
    entityGstBlock: "",
    documentType: "TAX INVOICE",
    copyLabel: "ORIGINAL FOR CONSIGNEE",
    customerName: row.customerName?.trim() || "Customer",
    customerBillTo: "",
    customerShipTo: "",
    customerGstNo: "",
    kindAttn: "",
    purchaseOrderNumber: row.purchaseOrderNumber || "",
    poDate: "",
    poNumberDate: "",
    shipFromAddress: "",
    billingState: "",
    shippingState: "",
    taxPercentage: "18",
    remarks: "",
    taxRemarks: "",
    preparedBy: "",
    deliveredBy: "",
    vendorName: row.vendorName || "",
    itemsSourceMode: "selected_grns",
    selectedGrnKeys: batchKey ? [batchKey] : [],
    selectedGrnNumbers:
      row.grnNumber && row.grnNumber !== "-"
        ? [row.grnNumber]
        : meta.grnNumber
          ? [meta.grnNumber]
          : [],
    grnKind: "billing",
    invoiceNumber: invoiceNumber || undefined,
    invoiceDate,
    sourceChallanId: row.sourceChallanId,
    companyPoNumber: row.purchaseOrderNumber || "",
    lines: [line],
    deliveryMode: "NRGP",
    transportDetails: "",
    driverVehicleDetails: "",
    senderSignature: "",
    receiverSignature: "",
  });
  ensureDeliveryStatusForChallan(saved, {
    billStatus: invoiceNumber ? "fully_billed" : "unbilled",
    billInvoiceNumber: invoiceNumber || undefined,
    billInvoiceDate: invoiceNumber ? invoiceDate : undefined,
    billedQuantity:
      meta.quantity != null && meta.quantity > 0 ? String(meta.quantity) : undefined,
  });
  patchPendingGrnChallan(row.orderId, row.batchKey, "billing", {
    status: "saved",
    savedRecordId: saved.id,
    docNumber: invoiceNumber || row.docNumber,
    docDate: invoiceDate || row.docDate,
  });
  return saved.id;
}

function enrichQueueRowsWithGeneratedGrns(
  rows: PendingGrnChallan[],
  inventory: ProcurementInventoryRow[],
): PendingGrnChallan[] {
  return rows.map((row) => {
    const saved =
      row.savedRecordId ? getDeliveryChallan(row.savedRecordId) : null;
    const numbers = resolveDisplayGrnNumbers({
      stored: [row.grnNumber, ...(saved?.selectedGrnNumbers || [])],
      orderId: row.orderId || saved?.orderId,
      inventory,
    });
    const label = formatGeneratedGrnNumbers(numbers);

    if (numbers.length > 0) {
      if (!isGeneratedGrnNumber(row.grnNumber) || row.grnNumber !== label) {
        patchPendingGrnChallan(row.orderId, row.batchKey, row.kind, {
          grnNumber: label,
        });
      }
      if (
        saved &&
        uniqueGeneratedGrnNumbers(saved.selectedGrnNumbers).join("\0") !== numbers.join("\0")
      ) {
        upsertDeliveryChallan({
          ...saved,
          selectedGrnNumbers: numbers,
        });
      }
    }

    return { ...row, grnNumber: label };
  });
}

export function DeliveryChallanListPage() {
  const [tab, setTab] = useState<QueueTab>("delivery_challan");
  const [pendingBilling, setPendingBilling] = useState<PendingGrnChallan[]>([]);
  const [pendingDc, setPendingDc] = useState<PendingGrnChallan[]>([]);
  const [billingInvoiceReady, setBillingInvoiceReady] = useState<BillingInvoiceReadyMap>({});
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [invoiceBusyId, setInvoiceBusyId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [accountsNotice, setAccountsNotice] = useState<string | null>(null);
  const [invoiceAssigneesOpen, setInvoiceAssigneesOpen] = useState(false);
  const [pendingInvoiceChallan, setPendingInvoiceChallan] =
    useState<DeliveryChallanRecord | null>(null);
  const [billingDetailRow, setBillingDetailRow] = useState<PendingGrnChallan | null>(null);

  async function onDownloadPdf(challan: DeliveryChallanRecord) {
    setPdfBusyId(challan.id);
    setPdfError(null);
    try {
      const input = await buildDeliveryChallanPdfInputFromRecordResolved(challan);
      await downloadDeliveryChallanPdf(input);
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : "Failed to download PDF",
      );
    } finally {
      setPdfBusyId(null);
    }
  }

  async function onDownloadBillingInvoicePdf(
    row: PendingGrnChallan,
    meta: BillingInvoiceReadyMap[string] | undefined,
  ) {
    const busyKey = `billing:${row.id}`;
    setPdfBusyId(busyKey);
    setPdfError(null);
    try {
      let attachmentId = (meta?.attachmentId || "").trim();
      let fileName = (meta?.attachmentFileName || "").trim();
      let batchId =
        meta?.receiptBatchId?.trim() ||
        (looksLikeUuid(row.batchKey || "") ? (row.batchKey || "").trim() : "");

      if (!attachmentId) {
        if (!batchId) {
          batchId = (await resolveReceiptBatchId(row)) || "";
        }
        if (!batchId) {
          throw new Error(
            "No invoice document is attached for this billing row yet. Complete the My Jobs invoice with a file first.",
          );
        }
        const attachments = await listReceiptBatchAttachments(batchId);
        const file = pickInvoiceAttachment(attachments);
        attachmentId = String(file?.id || "").trim();
        fileName = (file?.file_name || fileName || "").trim();
      }
      if (!attachmentId) {
        throw new Error(
          "No invoice document is attached for this billing row yet. Complete the My Jobs invoice with a file first.",
        );
      }
      // Force-download the My Jobs vendor-invoice attach (not a generated billing PDF).
      await openReceiptBatchAttachment(attachmentId, {
        download: true,
        fileName: fileName || "invoice.pdf",
        timeoutMs: 90_000,
      });
    } catch (err) {
      setPdfError(
        err instanceof Error ? err.message : "Failed to download billing invoice PDF",
      );
    } finally {
      setPdfBusyId(null);
    }
  }

  useEffect(() => {
    try {
      const msg = sessionStorage.getItem("erp.procurement.accounts-invoice-notified");
      if (msg) {
        sessionStorage.removeItem("erp.procurement.accounts-invoice-notified");
        setAccountsNotice(msg);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const load = useCallback(async () => {
    // Tenant-wide invoice tasks are the shared source of truth for Billing.
    // localStorage alone only shows rows on the browser that queued billing.
    let apiBillingRows: PendingGrnChallan[] = [];
    let openTasks: ProcInvoiceGenerationTask[] = [];
    try {
      openTasks = await listInvoiceGenerationTasks({ limit: 500 });
      syncBillingQueueFromInvoiceTasks(openTasks);
      apiBillingRows = billingQueueRowsFromInvoiceTasks(openTasks);
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? [err.message, ...err.errors].filter(Boolean).join(" - ")
          : err instanceof Error && err.message.trim()
            ? err.message
            : "Could not load shared billing documents";
      setAccountsNotice(
        `Billing list could not sync from the server (${detail}). Showing this browser’s local queue only.`,
      );
    }

    const localBilling = listDeliveryChallanQueueByKind("billing");
    let nextBilling = mergeBillingQueueWithApiRows(localBilling, apiBillingRows);
    let nextDc = listDeliveryChallanQueueByKind("delivery_challan");
    setPendingBilling(nextBilling);
    setPendingDc(nextDc);

    const tasksByOrder = groupInvoiceTasksByOrder(openTasks);
    const customerTotalsByOrder = new Map<
      string,
      { amount?: number; tax?: number; total?: number }
    >();
    const paintBillingMeta = (rows: PendingGrnChallan[]) => {
      const billingRows = rows.filter(
        (r) => !r.status || r.status === "pending" || r.status === "saved",
      );
      setBillingInvoiceReady(
        readinessFromInvoiceTasks(billingRows, tasksByOrder, customerTotalsByOrder),
      );
      return billingRows;
    };
    let billingRowsForMeta = paintBillingMeta(nextBilling);
    const customerNameByOrder = new Map<string, string>();

    const dcPromise = (async () => {
      try {
        const remote = await listScmDeliveryChallans("delivery_challan");
        for (const row of remote) {
          hydrateLocalChallanFromApi(row);
        }
        nextDc = listDeliveryChallanQueueByKind("delivery_challan");
        setPendingDc(nextDc);
      } catch {
        /* keep local DC queue if the shared list is unavailable */
      }
    })();

    const inventoryPromise = (async () => {
      try {
        const inventory = await listProcurementInventory();
        nextBilling = enrichQueueRowsWithGeneratedGrns(nextBilling, inventory);
        nextDc = enrichQueueRowsWithGeneratedGrns(nextDc, inventory);
        setPendingBilling(nextBilling);
        setPendingDc(nextDc);
        billingRowsForMeta = paintBillingMeta(nextBilling);
      } catch {
        /* keep local queue rows if inventory is unavailable */
      }
    })();

    const billingOrderIds = [
      ...new Set(
        billingRowsForMeta
          .map((row) => row.orderId?.trim())
          .filter((id): id is string => Boolean(id) && looksLikeUuid(id)),
      ),
    ];
    const commercialPromise = Promise.all(
      billingOrderIds.map(async (orderId) => {
        try {
          const order = await getPurchaseOrder(orderId, { includeCommercial: true });
          const customerName = (order.customer_name || "").trim();
          if (customerName) customerNameByOrder.set(orderId, customerName);
          customerTotalsByOrder.set(orderId, billingAmountsFromOrder(order));
          billingRowsForMeta = paintBillingMeta(nextBilling);
        } catch {
          /* customer totals optional when PO commercial is unavailable */
        }
      }),
    );

    const extraTasksPromise = (async () => {
      const missingTaskOrderIds = [
        ...new Set(
          billingRowsForMeta
            .map((row) => row.orderId?.trim())
            .filter(
              (id): id is string => Boolean(id) && looksLikeUuid(id) && !tasksByOrder.has(id),
            ),
        ),
      ];
      if (missingTaskOrderIds.length > 0) {
        await Promise.all(
          missingTaskOrderIds.map(async (orderId) => {
            try {
              tasksByOrder.set(orderId, await listInvoiceGenerationTasksForOrder(orderId));
            } catch {
              tasksByOrder.set(orderId, []);
            }
          }),
        );
        billingRowsForMeta = paintBillingMeta(nextBilling);
      }
      await Promise.all(
        billingRowsForMeta.map(async (row) => {
          const orderId = row.orderId?.trim() || "";
          if (pickInvoiceTaskForRow(row, tasksByOrder.get(orderId) || [])) return;
          const batchId = row.batchKey?.trim() || "";
          if (!looksLikeUuid(batchId)) return;
          try {
            const task = await getInvoiceGenerationTaskForBatch(batchId);
            if (!task) return;
            const list = tasksByOrder.get(orderId) ?? [];
            list.push(task);
            if (orderId) tasksByOrder.set(orderId, list);
          } catch {
            /* batch lookup optional */
          }
        }),
      );
      billingRowsForMeta = paintBillingMeta(nextBilling);
    })();

    await Promise.all([dcPromise, inventoryPromise, commercialPromise, extraTasksPromise]);
    if (customerNameByOrder.size > 0) {
      for (const [orderId, name] of customerNameByOrder) {
        patchCustomerNameForOrder(orderId, name);
      }
      nextBilling = nextBilling.map((row) => {
        const name = customerNameByOrder.get(row.orderId);
        return name ? { ...row, customerName: name } : row;
      });
      nextDc = nextDc.map((row) => {
        const name = customerNameByOrder.get(row.orderId);
        return name ? { ...row, customerName: name } : row;
      });
      setPendingBilling(nextBilling);
      setPendingDc(nextDc);
    }
    billingRowsForMeta = paintBillingMeta(nextBilling);

    for (const row of billingRowsForMeta) {
      const meta = readinessFromInvoiceTasks(
        [row],
        tasksByOrder,
        customerTotalsByOrder,
      )[row.id];
      if (!meta) continue;
      const companyPo = (
        pickInvoiceTaskForRow(row, tasksByOrder.get(row.orderId?.trim() || "") || [])
          ?.purchase_order_number || ""
      ).trim();
      if (companyPo && companyPo !== (row.purchaseOrderNumber || "").trim()) {
        patchPendingGrnChallan(row.orderId, row.batchKey, "billing", {
          purchaseOrderNumber: companyPo,
        });
      }
      if (meta.ready && (meta.invoiceNumber || meta.invoiceDate)) {
        patchPendingGrnChallan(row.orderId, row.batchKey, "billing", {
          docNumber: meta.invoiceNumber || row.docNumber,
          docDate: meta.invoiceDate || row.docDate,
        });
        ensureBillingDispatchChallan(row, meta);
      }
    }

    void Promise.all(
      billingRowsForMeta.map(async (row) => {
        const current = readinessFromInvoiceTasks(
          [row],
          tasksByOrder,
          customerTotalsByOrder,
        )[row.id];
        if (!current?.ready || !current.receiptBatchId || current.attachmentId) return;
        try {
          const attachments = await listReceiptBatchAttachments(current.receiptBatchId);
          const file = pickInvoiceAttachment(attachments);
          if (!file?.id) return;
          setBillingInvoiceReady((prev) => ({
            ...prev,
            [row.id]: {
              ...(prev[row.id] || current),
              attachmentId: String(file.id),
              attachmentFileName: file.file_name || undefined,
            },
          }));
        } catch {
          /* attachment optional until Accounts file is readable */
        }
      }),
    );

    setPendingBilling(listDeliveryChallanQueueByKind("billing"));
  }, []);

  useEffect(() => {
    const tabParam = new URLSearchParams(window.location.search).get("tab");
    if (tabParam === "billing" || tabParam === "delivery_challan") {
      setTab(tabParam);
    }
  }, []);

  function createInvoiceFromChallan(challan: DeliveryChallanRecord) {
    if (invoiceBusyId) return;
    setPdfError(null);
    setPendingInvoiceChallan(challan);
    setInvoiceAssigneesOpen(true);
  }

  async function runCreateInvoiceFromChallan(
    challan: DeliveryChallanRecord,
    assigneeUserIds: string[],
  ) {
    if (invoiceBusyId) return;
    setInvoiceBusyId(challan.id);
    setPdfError(null);
    try {
      const receiptBatchId = await resolveReceiptBatchId({
        id: dcInvoiceBatchKey(challan.id),
        orderId: challan.orderId || challan.id,
        batchKey: challan.selectedGrnKeys.find((key) => looksLikeUuid(key)) || "",
        grnNumber: "",
        purchaseOrderNumber: "",
        vendorName: "",
        kind: "billing",
        createdAt: "",
      });
      if (!challan.orderId || !receiptBatchId) {
        setPdfError(
          "This delivery challan has no GRN receipt, so invoice generation was not sent to My Jobs.",
        );
        setTab("billing");
        await load();
        return;
      }
      const summary = stripQuoteTag(formatChallanItemsSummary(challan.lines));
      const totals = challanBillingTotals(challan.lines);
      await createInvoiceGenerationTasks({
        order_id: challan.orderId,
        receipt_batch_id: receiptBatchId,
        items_summary: summary,
        vendor_name: challan.vendorName,
        customer_name: challan.customerName,
        grn_number: challan.selectedGrnNumbers.join(", ") || undefined,
        billing_quantity: totals.quantity > 0 ? totals.quantity : undefined,
        billing_amount: totals.amount > 0 ? totals.amount : undefined,
        assignee_user_ids: assigneeUserIds,
      });
      // Reuse the GRN billing row for this PO — do not insert a dc-invoice twin.
      upsertBillingQueueForOrder({
        orderId: challan.orderId,
        batchKey: receiptBatchId,
        grnNumber: challan.selectedGrnNumbers.join(", ") || "-",
        purchaseOrderNumber: challan.purchaseOrderNumber,
        vendorName: challan.vendorName,
        customerName: challan.customerName,
        itemsSummary: formatChallanItemsSummary(challan.lines),
        kind: "billing",
        sourceChallanId: challan.id,
        source: challan.selectedGrnKeys[0]?.startsWith("ovf-stock:")
          ? "ovf_stock"
          : "grn",
      });
      rememberBillingReceiptBatch(
        {
          id: receiptBatchId,
          orderId: challan.orderId,
          batchKey: receiptBatchId,
          kind: "billing",
        },
        receiptBatchId,
      );
      try {
        sessionStorage.setItem(
          "erp.procurement.accounts-invoice-notified",
          "Selected Accounts users were notified to fill invoice details in My Jobs.",
        );
      } catch {
        /* ignore */
      }
      setAccountsNotice(
        "Selected Accounts users were notified to fill invoice details in My Jobs.",
      );
      setTab("billing");
      await load();
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? [err.message, ...err.errors].filter(Boolean).join(" - ")
          : err instanceof Error && err.message.trim()
            ? err.message
            : "Could not create the invoice";
      setPdfError(detail);
    } finally {
      setInvoiceBusyId(null);
    }
  }

  useEffect(() => {
    void load();
  }, [load]);

  const pendingForTab =
    tab === "billing"
      ? collapseBillingQueueRows(pendingBilling, billingInvoiceReady)
      : pendingDc;
  const tableRows = [...pendingForTab].sort((a, b) => {
    if (tab === "billing") {
      const aMeta = billingInvoiceReady[a.id];
      const bMeta = billingInvoiceReady[b.id];
      const aStamp = `${aMeta?.invoiceDate || a.docDate || ""}\0${a.createdAt}`;
      const bStamp = `${bMeta?.invoiceDate || b.docDate || ""}\0${b.createdAt}`;
      const byStamp = bStamp.localeCompare(aStamp);
      if (byStamp !== 0) return byStamp;
      return b.createdAt.localeCompare(a.createdAt);
    }
    const aPending = !a.status || a.status === "pending";
    const bPending = !b.status || b.status === "pending";
    if (aPending !== bPending) return aPending ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
  const pendingDcCount = pendingDc.filter((r) => !r.status || r.status === "pending").length;
  const pendingBillingCount = collapseBillingQueueRows(
    pendingBilling,
    billingInvoiceReady,
  ).filter((r) => !r.status || r.status === "pending").length;

  return (
    <div className={procurementUi.page}>
      <PageHeader
        title="Delivery"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load()}
            >
              <RefreshCw className="mr-1.5 size-3.5" />
              Refresh
            </Button>
          </div>
        }
      />

      <div
        className="flex flex-wrap gap-2"
        role="tablist"
        aria-label="Delivery challan or billing"
      >
        <Button
          type="button"
          role="tab"
          aria-selected={tab === "delivery_challan"}
          size="sm"
          variant={tab === "delivery_challan" ? "default" : "outline"}
          className="cursor-pointer transition-colors duration-200"
          onClick={() => setTab("delivery_challan")}
        >
          <Truck className="mr-1.5 size-3.5" />
          Delivery challan
          {pendingDcCount > 0 ? (
            <span className="ml-1.5 rounded-md bg-background/20 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
              {pendingDcCount}
            </span>
          ) : null}
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={tab === "billing"}
          size="sm"
          variant={tab === "billing" ? "default" : "outline"}
          className="cursor-pointer transition-colors duration-200"
          onClick={() => setTab("billing")}
        >
          <FileText className="mr-1.5 size-3.5" />
          Billing
          {pendingBillingCount > 0 ? (
            <span className="ml-1.5 rounded-md bg-background/20 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
              {pendingBillingCount}
            </span>
          ) : null}
        </Button>
      </div>

      {accountsNotice ? (
        <div
          role="status"
          className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950"
        >
          {accountsNotice}
        </div>
      ) : null}

      <p className="text-sm text-muted-foreground">
        Delivery challan = item delivered without taking a bill.
        {tab === "billing" ? (
          <>
            {" "}
            Billing stays <span className="font-medium text-foreground">Pending</span> until
            Accounts completes invoice details in My Jobs.
          </>
        ) : null}
      </p>

      {pdfError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {pdfError}
        </div>
      ) : null}

      <PendingGrnQueueCard
        label={tab === "billing" ? "Billing" : "Delivery challans"}
        rows={tableRows}
        isBilling={tab === "billing"}
        billingInvoiceReady={billingInvoiceReady}
        pdfBusyId={pdfBusyId}
        invoiceBusyId={invoiceBusyId}
        onDownloadPdf={onDownloadPdf}
        onDownloadBillingPdf={onDownloadBillingInvoicePdf}
        onCreateInvoice={createInvoiceFromChallan}
        emptyLabel={
          tab === "billing" ? "No billing documents." : "No delivery challans."
        }
        onOpenBillingDetail={setBillingDetailRow}
      />

      <BillingInvoiceSplitsDialog
        open={Boolean(billingDetailRow)}
        row={billingDetailRow}
        taskId={billingDetailRow ? billingInvoiceReady[billingDetailRow.id]?.taskId : undefined}
        splits={
          billingDetailRow ? billingInvoiceReady[billingDetailRow.id]?.documentSplits : undefined
        }
        onClose={() => setBillingDetailRow(null)}
      />

      <InvoiceGenerationAssigneesDialog
        open={invoiceAssigneesOpen}
        busy={Boolean(invoiceBusyId)}
        onCancel={() => {
          if (invoiceBusyId) return;
          setInvoiceAssigneesOpen(false);
          setPendingInvoiceChallan(null);
        }}
        onConfirm={(ids) => {
          const challan = pendingInvoiceChallan;
          setInvoiceAssigneesOpen(false);
          setPendingInvoiceChallan(null);
          if (!challan) return;
          void runCreateInvoiceFromChallan(challan, ids);
        }}
      />
    </div>
  );
}

function PendingGrnQueueCard({
  label,
  rows,
  isBilling,
  emptyLabel,
  billingInvoiceReady,
  pdfBusyId,
  invoiceBusyId,
  onDownloadPdf,
  onDownloadBillingPdf,
  onCreateInvoice,
  onOpenBillingDetail,
}: {
  label: string;
  rows: PendingGrnChallan[];
  isBilling: boolean;
  emptyLabel: string;
  billingInvoiceReady: BillingInvoiceReadyMap;
  pdfBusyId: string | null;
  invoiceBusyId: string | null;
  onDownloadPdf: (challan: DeliveryChallanRecord) => void | Promise<void>;
  onDownloadBillingPdf: (
    row: PendingGrnChallan,
    meta: BillingInvoiceReadyMap[string] | undefined,
  ) => void | Promise<void>;
  onCreateInvoice: (challan: DeliveryChallanRecord) => void | Promise<void>;
  onOpenBillingDetail?: (row: PendingGrnChallan) => void;
}) {
  const router = useRouter();

  return (
    <div className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </h2>
      <div className={procurementUi.tableShell} aria-label={label}>
        <div className={procurementUi.tableScroll}>
          <table className={cn(procurementUi.table, isBilling ? "min-w-[1280px]" : "min-w-[980px]")}>
            <thead className={procurementUi.thead}>
              <tr>
                {isBilling ? <th className={procurementUi.th}>Customer name</th> : null}
                <th className={procurementUi.th}>{isBilling ? "Invoice number" : "Challan number"}</th>
                <th className={procurementUi.th}>{isBilling ? "Invoice date" : "Challan date"}</th>
                <th className={procurementUi.th}>
                  {isBilling ? "Company PO number" : "PO number"}
                </th>
                {isBilling ? (
                  <>
                    <th className={procurementUi.th}>Items</th>
                    <th className={procurementUi.th}>Qty</th>
                    <th className={procurementUi.th}>Amount</th>
                    <th className={procurementUi.th}>Tax amount</th>
                    <th className={procurementUi.th}>Total amount</th>
                  </>
                ) : null}
                <th className={procurementUi.th}>Vendor name</th>
                {isBilling ? null : <th className={procurementUi.th}>Customer name</th>}
                <th className={procurementUi.th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={isBilling ? 11 : 6} className={procurementUi.empty}>
                    {emptyLabel}
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const isSaved = row.status === "saved";
                  const invoiceMeta = billingInvoiceReady[row.id];
                  const canOpen = isSaved || !isBilling || Boolean(invoiceMeta?.ready);
                  const savedChallan =
                    isSaved && row.savedRecordId ? getDeliveryChallan(row.savedRecordId) : null;
                  const openDispatch = Boolean(savedChallan) && !isBilling;
                  const billingDispatchId = isBilling
                    ? resolveBillingDispatchChallanId(
                      row,
                      invoiceMeta?.invoiceNumber || row.docNumber,
                    )
                    : null;
                  const href = isBilling
                    ? billingDispatchId
                      ? deliveryStatusUpdateHref(billingDispatchId)
                      : "/procurement/delivery-status"
                    : openDispatch && savedChallan
                      ? deliveryStatusUpdateHref(savedChallan.id)
                      : isSaved && row.savedRecordId
                        ? `/procurement/delivery-challan/${row.savedRecordId}`
                        : pendingGrnChallanHref(row);
                  // Prefer API task meta over local queue — pending re-bills can blank docNumber.
                  const displayInvoiceNumber =
                    billingSplitInvoiceLabel(invoiceMeta?.documentSplits) ||
                    (invoiceMeta?.invoiceNumber || "").trim() ||
                    ((row.docNumber || "").trim() !== "-"
                      ? (row.docNumber || "").trim()
                      : "") ||
                    "-";
                  const displayInvoiceDate =
                    (invoiceMeta?.invoiceDate || "").trim().slice(0, 10) ||
                    ((row.docDate || "").trim() !== "-"
                      ? (row.docDate || "").trim().slice(0, 10)
                      : "") ||
                    "-";
                  const rawItems =
                    invoiceMeta?.itemsSummary ||
                    row.itemsSummary?.trim() ||
                    "-";
                  const displayItems =
                    rawItems === "-"
                      ? "-"
                      : stripQuoteTag(rawItems.replace(/\s*\(\d+(?:\.\d+)?\)/g, "")) || rawItems;
                  const billingPdfBusy = pdfBusyId === `billing:${row.id}`;
                  const pdfBusy = Boolean(savedChallan && pdfBusyId === savedChallan.id);
                  const billingDispatched = Boolean(
                    billingDispatchId && challanWasDispatched(billingDispatchId),
                  );
                  const goBillingDispatch = () => {
                    if (!canOpen || !isBilling) return;
                    const challanId = ensureBillingDispatchChallan(
                      row,
                      invoiceMeta || { ready: true },
                    );
                    router.push(deliveryStatusUpdateHref(challanId));
                  };
                  return (
                    <tr
                      key={row.id}
                      className={cn(
                        procurementUi.tr,
                        isBilling || canOpen
                          ? "cursor-pointer"
                          : "cursor-default opacity-95",
                      )}
                      role={isBilling || canOpen ? "link" : undefined}
                      tabIndex={isBilling || canOpen ? 0 : undefined}
                      onClick={() => {
                        if (isBilling) {
                          onOpenBillingDetail?.(row);
                          return;
                        }
                        if (!canOpen) return;
                        router.push(href);
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        if (isBilling) {
                          e.preventDefault();
                          onOpenBillingDetail?.(row);
                          return;
                        }
                        if (!canOpen) return;
                        e.preventDefault();
                        router.push(href);
                      }}
                    >
                      {isBilling ? (
                        <td className={procurementUi.td}>{row.customerName?.trim() || "-"}</td>
                      ) : null}
                      <td className={cn(procurementUi.td, "font-medium tabular-nums", isSaved || canOpen ? "text-foreground" : "text-muted-foreground")}>
                        {isBilling ? displayInvoiceNumber : row.docNumber || "-"}
                      </td>
                      <td className={cn(procurementUi.tdNumeric, "text-muted-foreground")}>
                        {isBilling ? displayInvoiceDate : row.docDate || "-"}
                      </td>
                      <td className={cn(procurementUi.td, "max-w-[180px] font-medium tabular-nums")}>
                        {formatUniquePoLabels(row.purchaseOrderNumber)}
                      </td>
                      {isBilling ? (
                        <>
                          <td className={cn(procurementUi.td, "max-w-[220px]")}>
                            <span className="line-clamp-2" title={displayItems}>
                              {displayItems}
                            </span>
                          </td>
                          <td className={cn(procurementUi.tdNumeric, "tabular-nums")}>
                            {formatBillingQty(invoiceMeta?.quantity)}
                          </td>
                          <td className={cn(procurementUi.tdNumeric, "tabular-nums")}>
                            {formatBillingAmount(invoiceMeta?.customerAmount)}
                          </td>
                          <td className={cn(procurementUi.tdNumeric, "tabular-nums")}>
                            {formatBillingAmount(invoiceMeta?.customerTaxAmount)}
                          </td>
                          <td className={cn(procurementUi.tdNumeric, "tabular-nums")}>
                            {formatBillingAmount(invoiceMeta?.customerTotalAmount)}
                          </td>
                        </>
                      ) : null}
                      <td className={procurementUi.tdMuted}>{row.vendorName || "-"}</td>
                      {isBilling ? null : (
                        <td className={procurementUi.td}>{row.customerName?.trim() || "-"}</td>
                      )}
                      <td className={procurementUi.td} onClick={(e) => e.stopPropagation()}>
                        <div className={procurementUi.rowActions}>
                          {canOpen ? (
                            isBilling ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className={cn(
                                  procurementUi.actionBtn,
                                  "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                                )}
                                title="Open Delivery Status to set dispatch"
                                onClick={goBillingDispatch}
                              >
                                {billingDispatched ? "Update status" : "Open"}
                              </Button>
                            ) : (
                              <Link
                                href={href}
                                className={cn(
                                  buttonVariants({ size: "sm", variant: "ghost" }),
                                  procurementUi.actionBtn,
                                  "text-[#0369A1] hover:text-[#0369A1]",
                                )}
                              >
                                {openDispatch
                                  ? savedChallan && challanWasDispatched(savedChallan.id)
                                    ? "Update status"
                                    : "Set dispatch"
                                  : "Open"}
                              </Link>
                            )
                          ) : (
                            <span
                              className="inline-flex h-8 items-center px-2 text-xs font-medium text-muted-foreground"
                              title="Waiting for Accounts to submit invoice details in My Jobs"
                            >
                              Pending
                            </span>
                          )}
                          {savedChallan &&
                            !isBilling &&
                            challanWasDispatched(savedChallan.id) &&
                            !invoiceAlreadyCreatedForChallan(savedChallan) ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={invoiceBusyId === savedChallan.id}
                              className={cn(
                                procurementUi.actionBtn,
                                "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                              )}
                              title="Create an invoice for this dispatched delivery challan"
                              onClick={() => void onCreateInvoice(savedChallan)}
                            >
                              <Receipt className="mr-1 size-3.5" />
                              {invoiceBusyId === savedChallan.id ? "Creating…" : "Create invoice"}
                            </Button>
                          ) : null}
                          {isBilling && canOpen ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={billingPdfBusy}
                              className={cn(
                                procurementUi.actionBtn,
                                "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                              )}
                              title="Download the invoice document attached in My Jobs"
                              aria-label={`Download invoice document for ${displayInvoiceNumber}`}
                              onClick={() => void onDownloadBillingPdf(row, invoiceMeta)}
                            >
                              <FileDown className="mr-1 size-3.5" />
                              {billingPdfBusy ? "…" : "Billing PDF"}
                            </Button>
                          ) : null}
                          {!isBilling && savedChallan ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={pdfBusy}
                              className={cn(
                                procurementUi.actionBtn,
                                "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                              )}
                              title="Download DC PDF"
                              aria-label={`Download DC PDF for ${row.docNumber || savedChallan.challanNumber}`}
                              onClick={() => void onDownloadPdf(savedChallan)}
                            >
                              <FileDown className="mr-1 size-3.5" />
                              {pdfBusy ? "…" : "DC PDF"}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
