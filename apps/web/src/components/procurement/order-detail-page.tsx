"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Eye,
  FileDown,
  RefreshCw,
} from "lucide-react";

import { DeliveryChallanFormPage } from "@/components/procurement/delivery-challan-form-page";
import { GrnPdfPickDialog } from "@/components/procurement/grn-pdf-pick-dialog";
import {
  ConnectPoOvfDialog,
  purchaseOrderNeedsOvfConnect,
} from "@/components/procurement/connect-po-ovf-dialog";
import { InvoiceGenerationAssigneesDialog } from "@/components/procurement/invoice-generation-assignees-dialog";
import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { PoFulfillmentPanel } from "@/components/procurement/po-fulfillment-panel";
import {
  ReceiptSerialsDialog,
  type ReceiptSerialDialogLine,
} from "@/components/procurement/receipt-serials-dialog";
import { PoOrderDocumentsCard } from "@/components/procurement/po-order-documents-card";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useProcurementApprovalAccess } from "@/hooks/use-procurement-approval-access";
import { useProcurementRole } from "@/hooks/use-procurement-role";
import {
  listUnreadPoApprovalDecisionNotifications,
  markPoApprovalDecisionNotificationsReadForOrder,
  PROCUREMENT_APPROVAL_NOTIFICATIONS_EVENT,
  type PoApprovalDecisionNotification,
} from "@/lib/procurement-approval-notifications";
import { setPoApprovalCustomerName } from "@/lib/procurement-approvals";
import { ApiClientError } from "@/services/api-client";
import {
  cancelPurchaseOrder,
  formatInr,
  formatUsd,
  getPurchaseOrder,
  getScmOrderFulfillment,
  getScmOvfPreview,
  listOrderReceiptBatches,
  listVendorOptions,
  requestScmFinalizeApproval,
  updateScmOrderCustomerName,
  reopenScmFinalizeApproval,
  withdrawScmFinalizeApproval,
  listVendorPos,
  updateLineReceipt,
  createInvoiceGenerationTasks,
  type ProcOrder,
  type ScmReceiptBatch,
  type ScmVendorDispatch,
} from "@/services/procurement-service";
import {
  isIssuedPoReopenable,
  poLifecycleBadgeClass,
  poNeedsDraftWatermark,
  resolvePoLifecycleStatus,
} from "@/utils/procurement-po-lifecycle-status";
import { deriveGrnStatus } from "@/utils/procurement-po-buckets";
import type { GrnReceiptPdfContext } from "@/utils/grn-batch-pdf-download";
import { resolveReceiptBatchId } from "@/utils/resolve-receipt-batch-id";
import {
  buildDeliveryChallanPdfInputFromRecordResolved,
  downloadDeliveryChallanPdf,
} from "@/utils/delivery-challan-pdf";
import { ensureScmOvfPdfAttached } from "@/utils/scm-ovf-pdf-attach";
import { buildScmPoPrintPdfAttachment } from "@/utils/scm-po-pdf-attach";
import {
  formatChallanGrnSummary,
  listDeliveryChallansByOrderId,
  patchCustomerNameForOrder as patchDeliveryChallanCustomerNameForOrder,
  type DeliveryChallanRecord,
} from "@/utils/delivery-challan-storage";
import { downloadOrderPdf } from "@/utils/purchase-order-pdf";
import { vendorAddressForState } from "@/utils/vendor-oem-match";
import {
  getDeliveryStatus,
  shipmentStatusBadgeVariant,
} from "@/utils/delivery-status-storage";
import { receiptBatchKey } from "@/utils/delivery-challan-grn";
import {
  addPendingGrnChallan,
  patchCustomerNameForOrder as patchPendingCustomerNameForOrder,
  upsertBillingQueueForOrder,
} from "@/utils/grn-challan-pending";
import { parseVendorQuoteNo } from "@/components/crm/sales/ovf-order-lines-section";
import { splitPoProductFields } from "@/utils/po-fulfillment-metrics";
import { ovfProductKey, ovfVendorDescriptionByProduct } from "@/utils/ovf-stock";
import {
  quantitiesFromLineDisposition,
  resizeUnitKinds,
} from "@/components/procurement/receipt-line-serials";
import { receiptGrnLabelForOrder } from "@/utils/receipt-grn-label";
import { devError, devWarn } from "@/lib/dev-log";
import {
  resizeSerialSlots,
  receiptSerialSlotsWithNaDefaults,
  serialSlotsForSave,
  serialUnitCount,
  validateSerialSlots,
} from "@/utils/receipt-serial-numbers";

type ReceiptStatus = "pending" | "partial" | "delivered";
type PoDetailView = "po" | "grn";

function DetailItem({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <dt className="text-[11px] font-bold uppercase tracking-wide text-foreground">
        {label}
      </dt>
      <dd className="text-sm font-normal break-words text-slate-600">{children}</dd>
    </div>
  );
}

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-lg border border-border/80 bg-card p-4 shadow-sm">
      <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

/** Derive update status from received vs ordered qty. */
function receiptStatusFromQty(ordered: number, received: number): ReceiptStatus {
  if (!Number.isFinite(received) || received <= 0) return "pending";
  if (ordered > 0 && received >= ordered) return "delivered";
  return "partial";
}

function receiptBadgeVariant(
  status: ReceiptStatus,
): "default" | "secondary" | "outline" {
  if (status === "delivered") return "default";
  if (status === "partial") return "secondary";
  return "outline";
}

function isReceiptLocked(ordered: number, quantityReceived: number): boolean {
  if (!Number.isFinite(quantityReceived) || quantityReceived <= 0) return false;
  if (!Number.isFinite(ordered) || ordered <= 0) return quantityReceived > 0;
  return quantityReceived >= ordered;
}

/** Keep typed qty without a leading zero; optionally clamp to maxAllowed. */
function normalizeQtyInput(raw: string, maxAllowed?: number): string {
  const value = raw.trim();
  if (value === "" || value === ".") return value;
  if (!/^\d*\.?\d*$/.test(value)) return value;
  let next = value;
  if (value.includes(".")) {
    const [intPart = "", frac = ""] = value.split(".");
    const normalizedInt = intPart.replace(/^0+(?=\d)/, "") || "0";
    next = `${normalizedInt}.${frac}`;
  } else {
    next = value.replace(/^0+(?=\d)/, "");
  }
  if (maxAllowed == null || next === "" || next === ".") return next;
  const n = Number(next);
  if (!Number.isFinite(n)) return next;
  if (n > maxAllowed) return String(maxAllowed);
  return next;
}

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function formatQtyDraftValue(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  return String(roundTo(value, 4));
}

function formatCostDraftValue(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  return String(roundTo(value, 2));
}

function isUsdOrderLine(currency?: string | null): boolean {
  return (currency || "INR").toUpperCase() === "USD";
}

function isUsdOrder(order: {
  currency_code?: string | null;
  lines?: Array<{ rate_currency?: string | null }>;
}): boolean {
  if ((order.currency_code || "").toUpperCase() === "USD") return true;
  const lines = order.lines || [];
  return lines.length > 0 && lines.every((ln) => isUsdOrderLine(ln.rate_currency));
}

function formatOrderLineMoney(value: number, currency?: string | null): string {
  return isUsdOrderLine(currency) ? formatUsd(value) : formatInr(value);
}

function formatOrderTotal(order: {
  currency_code?: string | null;
  total_amount: number;
  lines?: Array<{ rate_currency?: string | null }>;
}): string {
  return isUsdOrder(order) ? formatUsd(order.total_amount) : formatInr(order.total_amount);
}

/** Unit cost draft - never above the PO unit cost. */
function normalizeCostInput(raw: string, maxAllowed: number): string {
  const value = raw.trim();
  if (value === "" || value === ".") return value;
  if (!/^\d*\.?\d*$/.test(value)) return value;
  let next = value;
  if (value.includes(".")) {
    const [intPart = "", frac = ""] = value.split(".");
    const normalizedInt = intPart.replace(/^0+(?=\d)/, "") || "0";
    const clippedFrac = frac.slice(0, 2);
    next = `${normalizedInt}.${clippedFrac}`;
  } else {
    next = value.replace(/^0+(?=\d)/, "");
  }
  if (next === "" || next === ".") return next;
  const n = Number(next);
  if (!Number.isFinite(n)) return next;
  const max = Math.max(0, maxAllowed);
  if (n > max) return formatCostDraftValue(max);
  return next;
}

function poLineDisplayFields(
  line: {
    product_name?: string | null;
    product_code?: string | null;
    description?: string | null;
  },
  ovfDescriptions: Map<string, string>,
) {
  const stored = parseVendorQuoteNo(line.description).description.trim();
  const fromOvf = parseVendorQuoteNo(
    ovfDescriptions.get(ovfProductKey(line.product_name)) || "",
  ).description.trim();
  return splitPoProductFields({
    ...line,
    description: stored || fromOvf || null,
  });
}

function emptyReceiptDrafts(lines: Array<{ id: string; unit_cost?: number }>) {
  return {
    qty: Object.fromEntries(lines.map((ln) => [ln.id, ""])),
    cost: Object.fromEntries(
      lines.map((ln) => [ln.id, formatCostDraftValue(Number(ln.unit_cost) || 0)]),
    ),
  };
}

/** Match GRN / vendor-PO list: OVF commercial totals when GET order omits them. */
async function loadOrderWithCommercial(orderId: string): Promise<ProcOrder> {
  let row: ProcOrder;
  try {
    row = await getPurchaseOrder(orderId, { includeCommercial: true });
  } catch (err) {
    if (err instanceof ApiClientError && err.status >= 500) {
      row = await getPurchaseOrder(orderId);
    } else {
      throw err;
    }
  }
  const needsFallback =
    Boolean(row.source_document_id) &&
    !(Number(row.customer_total) > 0) &&
    Number(row.margin_amount) === 0;
  if (!needsFallback) return row;
  try {
    const pos = await listVendorPos();
    const match = pos.find((p) => p.id === orderId);
    if (!match) return row;
    return {
      ...row,
      vendor_total: match.vendor_total ?? row.vendor_total,
      customer_total: match.customer_total ?? row.customer_total,
      margin_amount: match.margin_amount ?? row.margin_amount,
    };
  } catch {
    return row;
  }
}

export function OrderDetailPage({ orderId }: { orderId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isAdmin } = useProcurementRole();
  const { canDecideManagement, canDecideAcceptPo } = useProcurementApprovalAccess();
  const [order, setOrder] = useState<ProcOrder | null>(null);
  const [ovfLineDescriptions, setOvfLineDescriptions] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [vendorName, setVendorName] = useState<string>("");
  const [vendorAddress, setVendorAddress] = useState<string>("");
  const [vendorGst, setVendorGst] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false);
  const [reopenDialogOpen, setReopenDialogOpen] = useState(false);
  const [connectOvfOpen, setConnectOvfOpen] = useState(false);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [savingReceipts, setSavingReceipts] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [grnPdfPickOpen, setGrnPdfPickOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({});
  const [costDraft, setCostDraft] = useState<Record<string, string>>({});
  const [serialDraft, setSerialDraft] = useState<Record<string, string[]>>({});
  const [receiptSerialOpen, setReceiptSerialOpen] = useState(false);
  const [pendingReceiptLines, setPendingReceiptLines] = useState<ReceiptSerialDialogLine[]>([]);
  const [receiptModalError, setReceiptModalError] = useState<string | null>(null);
  const [challanOpen, setChallanOpen] = useState(false);
  const [challanSavedBanner, setChallanSavedBanner] = useState<string | null>(null);
  const [decisionNotice, setDecisionNotice] = useState<PoApprovalDecisionNotification | null>(
    null,
  );
  const [challanFormMounted, setChallanFormMounted] = useState(false);
  const [savedChallans, setSavedChallans] = useState<DeliveryChallanRecord[]>([]);
  const [challanPdfBusyId, setChallanPdfBusyId] = useState<string | null>(null);
  const [receiptBatches, setReceiptBatches] = useState<ScmReceiptBatch[]>([]);
  const [invoiceAssigneesOpen, setInvoiceAssigneesOpen] = useState(false);
  const [invoiceNotifyBusy, setInvoiceNotifyBusy] = useState(false);
  const [pendingInvoiceNotify, setPendingInvoiceNotify] = useState<{
    orderId: string;
    batchUuid: string;
    itemsSummary: string;
    vendorName: string;
    customerName: string;
    navigateTo: string;
  } | null>(null);
  const [viewMode, setViewMode] = useState<PoDetailView>(() =>
    searchParams.get("tab") === "grn" ? "grn" : "po",
  );
  const [customerDraft, setCustomerDraft] = useState("");
  const [customerSaving, setCustomerSaving] = useState(false);

  useEffect(() => {
    setViewMode(searchParams.get("tab") === "grn" ? "grn" : "po");
  }, [searchParams]);

  useEffect(() => {
    const ovfId = (order?.source_document_id || "").trim();
    if (!order || order.source_document_type !== "ovf" || !ovfId) {
      setOvfLineDescriptions(new Map());
      return;
    }
    let cancelled = false;
    void getScmOvfPreview(ovfId)
      .then((preview) => {
        if (cancelled) return;
        const raw = ovfVendorDescriptionByProduct(preview.vendor_lines || []);
        const cleaned = new Map<string, string>();
        for (const [key, value] of raw) {
          const text = parseVendorQuoteNo(value).description.trim();
          if (text) cleaned.set(key, text);
        }
        setOvfLineDescriptions(cleaned);
      })
      .catch(() => {
        if (!cancelled) setOvfLineDescriptions(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [order]);

  const activeDispatchId = (searchParams.get("dispatch") || "").trim() || null;
  const [activeDispatch, setActiveDispatch] = useState<ScmVendorDispatch | null>(null);

  const setPoView = useCallback(
    (next: PoDetailView) => {
      setViewMode(next);
      const params = new URLSearchParams(searchParams.toString());
      if (next === "grn") params.set("tab", "grn");
      else {
        params.delete("tab");
        params.delete("dispatch");
      }
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const refreshSavedChallans = useCallback(() => {
    setSavedChallans(listDeliveryChallansByOrderId(orderId));
  }, [orderId]);

  useEffect(() => {
    setChallanFormMounted(true);
  }, []);

  const closeChallanPanel = useCallback(() => {
    setChallanOpen(false);
    if (searchParams.get("challan") === "1") {
      router.back();
    }
  }, [router, searchParams]);

  useEffect(() => {
    refreshSavedChallans();
  }, [refreshSavedChallans]);

  useEffect(() => {
    setChallanOpen(searchParams.get("challan") === "1");
  }, [searchParams]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const row = await loadOrderWithCommercial(orderId);
      setOrder(row);
      // Draft is "receive now" qty (additional), not cumulative total.
      const drafts = emptyReceiptDrafts(row.lines || []);
      setQtyDraft(drafts.qty);
      setCostDraft(drafts.cost);
      setSerialDraft({});
      setLoading(false);
      void listOrderReceiptBatches(orderId)
        .then((batches) => setReceiptBatches(batches))
        .catch(() => setReceiptBatches([]));
      void listVendorOptions()
        .then((vendors) => {
          const matched = vendors.find((v) => v.id === row.vendor_id);
          setVendorName(matched?.label || row.vendor_id);
          const entry = matched?.addressEntries?.[0];
          setVendorAddress(
            vendorAddressForState(matched, row.source_of_supply) ||
              matched?.address ||
              "",
          );
          setVendorGst(entry?.gstNumber || matched?.taxNumber || "");
        })
        .catch(() => {
          setVendorName(row.vendor_id);
          setVendorAddress("");
          setVendorGst("");
        });
    } catch (err) {
      setOrder(null);
      setReceiptBatches([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load purchase order");
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setCustomerDraft((order?.customer_name || "").trim());
  }, [order?.id, order?.customer_name]);

  useEffect(() => {
    if (isAdmin) {
      setDecisionNotice(null);
      return;
    }
    const sync = () => {
      const unread = listUnreadPoApprovalDecisionNotifications().find(
        (row) => row.orderId === orderId,
      );
      if (!unread) return;
      setDecisionNotice(unread);
      markPoApprovalDecisionNotificationsReadForOrder(orderId);
    };
    sync();
    window.addEventListener(PROCUREMENT_APPROVAL_NOTIFICATIONS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PROCUREMENT_APPROVAL_NOTIFICATIONS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [isAdmin, orderId]);

  async function onSaveCustomerName() {
    if (!order) return;
    const name = customerDraft.trim();
    if (!name) {
      setError("Customer name is required.");
      return;
    }
    setCustomerSaving(true);
    setError(null);
    try {
      const updated = await updateScmOrderCustomerName(order.id, name);
      setOrder(updated);
      const savedName = updated.customer_name?.trim() || name;
      setPoApprovalCustomerName(order.id, savedName);
      patchPendingCustomerNameForOrder(order.id, savedName);
      patchDeliveryChallanCustomerNameForOrder(order.id, savedName);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to save customer name",
      );
    } finally {
      setCustomerSaving(false);
    }
  }

  async function onFinalize() {
    if (!order) return;
    setBusy(true);
    setError(null);
    try {
      const ovfId = String(order.source_document_id || "").trim();
      if (ovfId) {
        await ensureScmOvfPdfAttached(ovfId).catch(() => null);
      }
      const poPdf = await buildScmPoPrintPdfAttachment(order.id);
      const updated = await requestScmFinalizeApproval(order.id, {
        po_pdf_base64: poPdf?.base64 ?? null,
        po_pdf_filename: poPdf?.filename ?? null,
      });
      setOrder(updated);
      setError(null);
      router.replace(`${pathname}?approval=pending`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to send PO for approval");
    } finally {
      setBusy(false);
    }
  }

  async function onWithdrawApproval() {
    if (!order) return;
    setRollbackBusy(true);
    setError(null);
    try {
      const updated = await withdrawScmFinalizeApproval(order.id);
      setOrder(updated);
      setWithdrawDialogOpen(false);
      router.replace(`/procurement/orders/${order.id}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to roll back this request");
    } finally {
      setRollbackBusy(false);
    }
  }

  async function onReopenApproval() {
    if (!order) return;
    setRollbackBusy(true);
    setError(null);
    try {
      const updated = await reopenScmFinalizeApproval(order.id);
      setOrder(updated);
      setReopenDialogOpen(false);
      const editHref =
        updated.source_module === "crm" &&
        updated.source_document_id &&
        (updated.order_kind || "product").toLowerCase() === "product"
          ? `/procurement/scm/ovf/${updated.source_document_id}/po?orderId=${updated.id}`
          : updated.source_document_type === "inventory_initiated"
            ? `/procurement/orders/create?orderId=${updated.id}`
            : `/procurement/orders/${updated.id}`;
      router.replace(editHref);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to reopen this purchase order");
    } finally {
      setRollbackBusy(false);
    }
  }

  async function onCancelDraftPo() {
    if (!order) return;
    setCancelBusy(true);
    setError(null);
    try {
      const updated = await cancelPurchaseOrder(order.id);
      setOrder(updated);
      setCancelDialogOpen(false);
      router.replace(`/procurement/orders/${order.id}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to cancel purchase order");
      setCancelDialogOpen(false);
    } finally {
      setCancelBusy(false);
    }
  }

  async function onDownloadPdf() {
    if (!order) return;
    setPdfBusy(true);
    setError(null);
    try {
      await downloadOrderPdf(
        order,
        { name: vendorName, address: vendorAddress, gstin: vendorGst },
        undefined,
        { watermark: poNeedsDraftWatermark(order) },
      );
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : "Failed to download PO PDF";
      devError("PO PDF download failed");
      setError(message);
    } finally {
      setPdfBusy(false);
    }
  }

  async function onDownloadChallanPdf(challan: DeliveryChallanRecord) {
    setChallanPdfBusyId(challan.id);
    setError(null);
    try {
      const input = await buildDeliveryChallanPdfInputFromRecordResolved(challan);
      await downloadDeliveryChallanPdf(input);
    } catch (err) {
      setError(
        err instanceof Error && err.message.trim()
          ? err.message
          : "Failed to download delivery challan PDF",
      );
    } finally {
      setChallanPdfBusyId(null);
    }
  }

  async function confirmReceiptWithSerials() {
    if (!order || pendingReceiptLines.length === 0) return;
    if (["draft", "submitted", "cancelled"].includes((order.status || "").toLowerCase())) {
      setReceiptModalError("GRN receipt is locked until this PO is approved and issued.");
      return;
    }

    type PendingLine = ReceiptSerialDialogLine & {
      orderedQty: number;
      qty: number;
      status: ReceiptStatus;
      serials: string[];
      billing: boolean;
      billingQuantity: number;
      deliveryChallanQuantity: number;
    };

    const pending: PendingLine[] = [];
    for (const row of pendingReceiptLines) {
      const line = order.lines?.find((ln) => ln.id === row.lineId);
      if (!line) continue;
      const orderedQty = Number(line.quantity) || 0;
      const savedReceived = Number(line.quantity_received ?? 0);
      const serialUnits = serialUnitCount(row.additional);
      const slots = resizeSerialSlots(serialDraft[row.lineId] || [], serialUnits);
      const serialError = validateSerialSlots(slots, row.additional, row.productLabel);
      if (serialError) {
        setReceiptModalError(serialError);
        setSerialDraft((prev) => ({ ...prev, [row.lineId]: slots }));
        return;
      }
      const qty = Math.min(orderedQty, savedReceived + row.additional);
      const deliveryChallanQuantity =
        row.deliveryChallanQuantity ??
        (row.disposition === "delivery_challan" ? row.additional : 0);
      pending.push({
        ...row,
        orderedQty,
        qty,
        status: receiptStatusFromQty(orderedQty, qty),
        serials: serialSlotsForSave(slots),
        billing: row.billingQuantity > 0,
        billingQuantity: row.billingQuantity,
        deliveryChallanQuantity,
      });
    }

    setSavingReceipts(true);
    setReceiptModalError(null);
    setError(null);
    try {
      let latest = order;
      for (const item of pending) {
        latest = await updateLineReceipt(latest.id, item.lineId, {
          quantity_received: item.qty,
          grn_status: item.status,
          serial_numbers: item.serials,
          billing: item.billingQuantity > 0,
          billing_quantity: item.billingQuantity,
          delivery_challan_quantity: item.deliveryChallanQuantity,
          vendor_dispatch_id: activeDispatchId,
        });
      }
      const refreshed = await loadOrderWithCommercial(latest.id);
      const batchId = resolveReceiptBatchId(refreshed);

      setOrder(refreshed);
      {
        const drafts = emptyReceiptDrafts(refreshed.lines || []);
        setQtyDraft(drafts.qty);
        setCostDraft(drafts.cost);
      }
      setSerialDraft({});
      setPendingReceiptLines([]);
      setReceiptSerialOpen(false);

      const batches = await listOrderReceiptBatches(orderId).catch(() => [] as ScmReceiptBatch[]);
      setReceiptBatches(batches);

      const latestBatch =
        batches.find((batch) => batch.id && String(batch.id) === String(batchId)) ||
        [...batches].reverse().find((batch) => (batch.lines || []).some((ln) => Number(ln.quantity) > 0)) ||
        batches[batches.length - 1] ||
        null;
      const batchKey = latestBatch ? receiptBatchKey(latestBatch) : "";
      const grnNumber =
        (latestBatch?.grn_number || refreshed.current_grn_number || "").trim();
      const hasBilling = pending.some((row) => row.billingQuantity > 1e-9);
      const hasDeliveryChallan = pending.some(
        (row) => row.deliveryChallanQuantity > 1e-9,
      );
      function itemsSummaryForKind(kind: "billing" | "delivery_challan"): string {
        const parts = pending
          .map((row) => {
            const quantity =
              kind === "billing"
                ? row.billingQuantity
                : row.deliveryChallanQuantity;
            return { label: row.productLabel, quantity };
          })
          .filter((row) => row.quantity > 1e-9);
        if (parts.length === 0) return "-";
        if (parts.length === 1) {
          const qty = Number.isInteger(parts[0].quantity)
            ? String(parts[0].quantity)
            : String(Math.round(parts[0].quantity * 1e6) / 1e6);
          return `${parts[0].label} (${qty})`;
        }
        return `${parts.length} items`;
      }
      if (batchKey && grnNumber) {
        const basePending = {
          orderId: refreshed.id,
          batchKey,
          grnNumber,
          purchaseOrderNumber:
            refreshed.company_po_number?.trim() ||
            refreshed.document_number?.trim() ||
            "",
          vendorName: vendorName.trim(),
          customerName:
            (refreshed.customer_name?.trim() || order?.customer_name?.trim() || ""),
        };
        if (hasDeliveryChallan) {
          addPendingGrnChallan({
            ...basePending,
            kind: "delivery_challan",
            itemsSummary: itemsSummaryForKind("delivery_challan"),
          });
        }
        if (hasBilling) {
          // Upsert so a later "Send to billing" from DC does not twin this row.
          upsertBillingQueueForOrder({
            ...basePending,
            kind: "billing",
            itemsSummary: itemsSummaryForKind("billing"),
            source: "grn",
          });
          const batchUuid =
            (latestBatch?.id && String(latestBatch.id)) ||
            (batchId ? String(batchId) : "");
          if (batchUuid) {
            setPendingInvoiceNotify({
              orderId: refreshed.id,
              batchUuid,
              itemsSummary: itemsSummaryForKind("billing"),
              vendorName: vendorName.trim(),
              customerName:
                refreshed.customer_name?.trim() ||
                order?.customer_name?.trim() ||
                "",
              navigateTo: "/procurement/delivery-challan",
            });
            setInvoiceAssigneesOpen(true);
            return;
          }
        }
      }
      router.push(
        hasBilling || hasDeliveryChallan
          ? "/procurement/delivery-challan"
          : `/procurement/orders/${orderId}?tab=grn`,
      );
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? [err.message, ...err.errors].filter(Boolean).join(" - ")
          : err instanceof Error && err.message.trim()
            ? err.message
            : "Failed to update received qty";
      setReceiptModalError(detail || "Failed to update received qty");
    } finally {
      setSavingReceipts(false);
    }
  }

  function collectPendingReceiptLines():
    | { ok: true; lines: ReceiptSerialDialogLine[] }
    | { ok: false; message: string } {
    if (!order) return { ok: false, message: "Purchase order not loaded." };

    const lines: ReceiptSerialDialogLine[] = [];
    const sourceLines =
      showGrnWorkspace && activeDispatchId ? orderLinesForGrn : order.lines || [];
    for (const line of sourceLines) {
      const orderedQty = Number(line.quantity) || 0;
      const savedReceived = Number(line.quantity_received ?? 0);
      if (isReceiptLocked(orderedQty, savedReceived)) continue;

      const orderRemaining = Math.max(0, orderedQty - savedReceived);
      const waveRemaining = activeDispatchId
        ? waveRemainingByLineId.get(line.id) ?? 0
        : orderRemaining;
      const remaining = Math.min(orderRemaining, waveRemaining);
      const raw = (qtyDraft[line.id] ?? "").trim();
      if (raw === "" || raw === ".") continue;

      const additional = Number(raw);
      const fields = splitPoProductFields(line);
      const label =
        fields.productName ||
        line.product_name ||
        line.product_code ||
        `Line ${line.line_number}`;
      if (!Number.isFinite(additional) || additional <= 0) {
        return { ok: false, message: `Enter a valid receive qty for ${label} (1-${remaining}).` };
      }
      if (additional > remaining) {
        setQtyDraft((prev) => ({ ...prev, [line.id]: String(remaining) }));
        setCostDraft((prev) => ({
          ...prev,
          [line.id]: formatCostDraftValue(Number(line.unit_cost) || 0),
        }));
        return {
          ok: false,
          message: activeDispatchId
            ? `This dispatch wave allows at most ${remaining} more for ${label}.`
            : `You can receive at most ${remaining} more for ${label}.`,
        };
      }

      lines.push({
        lineId: line.id,
        lineNo: line.line_number,
        productLabel: label,
        productName: fields.productName || label,
        description: fields.description || "",
        hsnSac: fields.hsnSac || "",
        additional,
        maxAdditional: remaining,
        disposition: "stock",
        billingQuantity: 0,
        deliveryChallanQuantity: 0,
        unitKinds: resizeUnitKinds(undefined, Math.max(serialUnitCount(additional), 1)),
      });
    }

    if (lines.length === 0) {
      return { ok: false, message: "Enter a receive qty on at least one line before updating." };
    }
    return { ok: true, lines };
  }

  function openReceiptSerialModal() {
    if (
      !order ||
      ["draft", "submitted", "cancelled"].includes((order.status || "").toLowerCase())
    ) {
      setError("GRN receipt is locked until this PO is approved and issued.");
      return;
    }
    setError(null);
    setReceiptModalError(null);
    const result = collectPendingReceiptLines();
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const draft: Record<string, string[]> = {};
    for (const row of result.lines) {
      draft[row.lineId] = receiptSerialSlotsWithNaDefaults(
        serialDraft[row.lineId] || [],
        serialUnitCount(row.additional),
      );
    }
    setSerialDraft(draft);
    setPendingReceiptLines(result.lines);
    setReceiptSerialOpen(true);
  }

  function closeReceiptSerialModal() {
    if (savingReceipts) return;
    setReceiptSerialOpen(false);
    setReceiptModalError(null);
  }

  const orderStatus = (order?.status || "").toLowerCase();
  const workflowStatus = (order?.workflow_status || "").toLowerCase();
  const pendingApproval = orderStatus === "submitted";
  const approvalRejected =
    Boolean(order) && orderStatus === "draft" && workflowStatus === "rejected";
  const approvalRolledBack =
    Boolean(order) && orderStatus === "draft" && workflowStatus === "cancelled";
  const approvalPendingFlag =
    searchParams.get("approval") === "pending" || pendingApproval;
  const awaitingIssue =
    Boolean(order) &&
    (orderStatus === "draft" || orderStatus === "submitted") &&
    (approvalPendingFlag ||
      order?.source_module === "crm" ||
      approvalRejected ||
      approvalRolledBack);
  const finalizeBlockedByApproval =
    pendingApproval || (isAdmin && approvalPendingFlag);
  const orderKind = (order?.order_kind || "product").toLowerCase();
  const isInternalServicePo = orderKind === "internal_service";
  const isVendorServicePo = orderKind === "vendor_service";
  const createdWithoutOvf =
    (order?.source_document_type || "").toLowerCase() === "inventory_initiated";
  const canEditCustomerName = Boolean(isAdmin && createdWithoutOvf);
  // Fulfillment wizard for CRM product/OVF and Create-PO (inventory) POs (not Cache Service).
  const fulfillmentApplies = Boolean(
    order &&
    !isInternalServicePo &&
    (order.source_module === "crm" ||
      order.source_document_type === "inventory_initiated") &&
    !["draft", "submitted", "cancelled"].includes((order.status || "").toLowerCase()),
  );
  const GRN_UNLOCK_STAGES = new Set([
    "vendor_dispatch_recorded",
    "grn_in_stock",
    "customer_delivery_ready",
    "customer_dispatched",
    "delivered",
  ]);
  /** CRM POs: GRN unlocks after customer order-processed mail + vendor dispatch. */
  const fulfillmentBlocksGrn =
    fulfillmentApplies &&
    !GRN_UNLOCK_STAGES.has((order?.fulfillment_stage || "").toLowerCase());
  /** GRN / receipt / challan only after issue (+ fulfillment gate for CRM POs). */
  const canReceipt = Boolean(
    order &&
    !isInternalServicePo &&
    !["draft", "submitted", "cancelled"].includes((order.status || "").toLowerCase()) &&
    !fulfillmentBlocksGrn,
  );
  const showGrnWorkspace = canReceipt && viewMode === "grn";
  const canFinalize =
    order &&
    orderStatus === "draft" &&
    (order.source_module === "crm" ||
      order.source_document_type === "inventory_initiated" ||
      order.source_document_type === "opportunity_service" ||
      isVendorServicePo ||
      isInternalServicePo) &&
    (order.lines?.length ?? 0) > 0 &&
    !finalizeBlockedByApproval &&
    // Admins may also send Internal/Vendor Service POs for Accept PO → Management.
    (!isAdmin ||
      isInternalServicePo ||
      isVendorServicePo ||
      approvalRolledBack);
  const isOpportunityServicePo =
    order?.source_document_type === "opportunity_service" ||
    isInternalServicePo ||
    isVendorServicePo;
  const editPoHref =
    order && orderStatus === "draft"
      ? order.source_module === "crm" &&
        order.source_document_id &&
        !isOpportunityServicePo
        ? `/procurement/scm/ovf/${order.source_document_id}/po?orderId=${order.id}`
        : order.source_document_type === "inventory_initiated"
          ? `/procurement/orders/create?orderId=${order.id}`
          : null
      : null;
  const ovfViewHref =
    order?.source_module === "crm" &&
      order.source_document_id &&
      !isOpportunityServicePo
      ? `/procurement/scm/ovf/${order.source_document_id}`
      : null;
  const canEditDraftPo = Boolean(order && orderStatus === "draft" && editPoHref);
  const canCancelDraftPo = Boolean(order && orderStatus === "draft");
  const canWithdrawPending = Boolean(order && pendingApproval && !isAdmin);
  const canReopenActor = isAdmin || canDecideManagement || canDecideAcceptPo;
  const hasRecordedGrn = Boolean(
    receiptBatches.some(
      (batch) => String(batch.reversal_status || "posted").toLowerCase() !== "reversed",
    ) ||
      (order?.lines || []).some(
        (ln) => Number(ln.quantity_received) > 0 || Number(ln.last_receipt_qty) > 0,
      ) ||
      Number(order?.received_amount) > 0,
  );
  const canReopenIssued = Boolean(
    order && isIssuedPoReopenable(order, hasRecordedGrn) && canReopenActor,
  );
  const canReopenCancelled = Boolean(
    order && orderStatus === "cancelled" && canReopenActor,
  );
  const canReopenPending = Boolean(
    order &&
      ((pendingApproval && canReopenActor) || canReopenIssued || canReopenCancelled),
  );
  const lineCount = order?.lines?.length ?? 0;
  const orderLines = useMemo(() => {
    const rows = [...(order?.lines || [])];
    rows.sort((a, b) => (Number(a.line_number) || 0) - (Number(b.line_number) || 0));
    return rows;
  }, [order?.lines]);
  const waveRemainingByLineId = useMemo(() => {
    const map = new Map<string, number>();
    if (!activeDispatch) return map;
    for (const ln of activeDispatch.lines || []) {
      map.set(
        ln.order_line_id,
        Math.max(0, Number(ln.grn_remaining_qty ?? ln.dispatch_qty) || 0),
      );
    }
    return map;
  }, [activeDispatch]);
  const orderLinesForGrn = useMemo(() => {
    if (!showGrnWorkspace || !activeDispatchId || !activeDispatch) return orderLines;
    const allowed = new Set((activeDispatch.lines || []).map((ln) => ln.order_line_id));
    return orderLines.filter((ln) => allowed.has(ln.id));
  }, [orderLines, showGrnWorkspace, activeDispatchId, activeDispatch]);
  const allLinesDelivered =
    lineCount > 0 &&
    orderLines.every((ln) =>
      isReceiptLocked(Number(ln.quantity) || 0, Number(ln.quantity_received ?? 0)),
    );
  /** Hide receive / GRN columns until the PO is issued and user opens GRN workspace. */
  const showReceiptColumns = showGrnWorkspace && !allLinesDelivered;

  useEffect(() => {
    if (!showGrnWorkspace || !activeDispatchId || !orderId) {
      setActiveDispatch(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const fulfillment = await getScmOrderFulfillment(orderId);
        if (cancelled) return;
        const wave =
          (fulfillment.dispatches || []).find((d) => d.id === activeDispatchId) || null;
        setActiveDispatch(wave);
      } catch {
        if (!cancelled) setActiveDispatch(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showGrnWorkspace, activeDispatchId, orderId, order?.version, receiptBatches]);

  useEffect(() => {
    // Wait until the PO has loaded - otherwise tab=grn is cleared while order is still null.
    if (!order) return;
    if (!canReceipt && viewMode === "grn") {
      setPoView("po");
    }
  }, [order, canReceipt, viewMode, setPoView]);

  useEffect(() => {
    if (!order) return;
    if (!canReceipt && challanOpen) {
      setChallanOpen(false);
    }
  }, [order, canReceipt, challanOpen]);

  const hasDraftReceiptQty = (order?.lines || []).some((ln) => {
    const orderedQty = Number(ln.quantity) || 0;
    const savedReceived = Number(ln.quantity_received ?? 0);
    if (isReceiptLocked(orderedQty, savedReceived)) return false;
    const raw = (qtyDraft[ln.id] ?? "").trim();
    if (!raw || raw === ".") return false;
    const additional = Number(raw);
    return Number.isFinite(additional) && additional > 0;
  });

  function onQtyDraftChange(
    lineId: string,
    value: string,
    maxAllowed: number,
    originalUnitCost: number,
  ) {
    const nextQty = normalizeQtyInput(value, maxAllowed);
    setQtyDraft((prev) => ({ ...prev, [lineId]: nextQty }));

    const remaining = Math.max(0, maxAllowed);
    const original = Math.max(0, originalUnitCost);
    if (nextQty === "" || nextQty === "." || remaining <= 0 || original <= 0) {
      setCostDraft((prev) => ({
        ...prev,
        [lineId]: formatCostDraftValue(original),
      }));
      return;
    }
    const qty = Number(nextQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setCostDraft((prev) => ({
        ...prev,
        [lineId]: formatCostDraftValue(original),
      }));
      return;
    }
    // Scale unit cost with receive portion of remaining - never above PO unit cost.
    const scaled = Math.min(original, original * (qty / remaining));
    setCostDraft((prev) => ({
      ...prev,
      [lineId]: formatCostDraftValue(scaled),
    }));
  }

  function onCostDraftChange(
    lineId: string,
    value: string,
    maxAllowedQty: number,
    originalUnitCost: number,
  ) {
    const original = Math.max(0, originalUnitCost);
    const nextCost = normalizeCostInput(value, original);
    setCostDraft((prev) => ({ ...prev, [lineId]: nextCost }));

    const remaining = Math.max(0, maxAllowedQty);
    if (nextCost === "" || nextCost === "." || remaining <= 0 || original <= 0) {
      return;
    }
    const cost = Number(nextCost);
    if (!Number.isFinite(cost) || cost <= 0) {
      setQtyDraft((prev) => ({ ...prev, [lineId]: "" }));
      return;
    }
    // Inverse of receive↔cost scale: lower unit cost → lower receive qty.
    const qty = Math.min(remaining, remaining * (cost / original));
    setQtyDraft((prev) => ({
      ...prev,
      [lineId]: formatQtyDraftValue(qty),
    }));
  }

  const hasReceivedQty = (order?.lines || []).some(
    (ln) => Number(ln.quantity_received) > 0 || Number(ln.last_receipt_qty) > 0,
  );
  const grnPdfContext = useMemo((): GrnReceiptPdfContext | null => {
    if (!order) return null;
    const vendorAddressLines = vendorAddress.includes("\n")
      ? vendorAddress
        .split(/\r?\n/)
        .map((part) => part.trim())
        .filter(Boolean)
      : vendorAddress.trim()
        ? [vendorAddress.trim()]
        : [];
    return {
      poNumber: order.company_po_number?.trim() || order.document_number,
      documentDate: order.current_receipt_batch_at || order.document_date,
      vendorName: vendorName || undefined,
      vendorAddressLines,
      vendorGstNumber: vendorGst || undefined,
      entityCode: order.entity_code,
      billingAddress: order.billing_address,
    };
  }, [order, vendorAddress, vendorName, vendorGst]);
  const receiptGrnLabel = useMemo(
    () => (order ? receiptGrnLabelForOrder(order) : ""),
    [order],
  );
  const tableMinWidth = showReceiptColumns
    ? "min-w-[1180px]"
    : showGrnWorkspace
      ? "min-w-[1040px]"
      : "min-w-[820px]";
  const emptyColSpan = showReceiptColumns ? 11 : showGrnWorkspace ? 10 : 7;
  const backToScm = searchParams.get("from") === "scm";
  const backToGrns = searchParams.get("from") === "grns";

  return (
    <div className="space-y-4">
      <PageHeader
        {...(challanOpen
          ? { onBack: closeChallanPanel, backLabel: "PO" }
          : showGrnWorkspace && backToGrns
            ? { backHref: "/procurement/grns", backLabel: "GRNs" }
            : showGrnWorkspace
              ? {
                onBack: () => setPoView("po"),
                backLabel: "Purchase order",
              }
              : backToScm
                ? { backHref: "/procurement/scm", backLabel: "SCM queue" }
                : backToGrns
                  ? { backHref: "/procurement/grns", backLabel: "GRNs" }
                  : { backHref: "/procurement/orders", backLabel: "Purchase Orders" })}
        title={
          challanOpen
            ? "Create delivery challan"
            : showGrnWorkspace && activeDispatch
              ? `GRN · Dispatch wave #${activeDispatch.sequence}`
              : order
                ? order.company_po_number?.trim() || order.document_number
                : "Purchase order"
        }
        description={
          showGrnWorkspace && activeDispatch
            ? `Receive only this wave (${Number(activeDispatch.grn_received_qty || 0)} / ${Number(activeDispatch.grn_dispatch_qty || 0)}). DC ${activeDispatch.dc_number || "—"} · Inv ${activeDispatch.invoice_number || "—"}.`
            : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={`mr-1.5 size-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            {order && !challanOpen && !showGrnWorkspace ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                disabled={pdfBusy || lineCount === 0}
                onClick={() => void onDownloadPdf()}
              >
                <FileDown className="mr-1.5 size-3.5" />
                {pdfBusy
                  ? "Preparing…"
                  : poNeedsDraftWatermark(order)
                    ? "Download Draft PO PDF"
                    : "Download PO PDF"}
              </Button>
            ) : null}
            {canEditDraftPo && !showGrnWorkspace ? (
              <Link
                href={editPoHref!}
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                  "cursor-pointer transition-colors duration-200",
                )}
              >
                Edit PO
              </Link>
            ) : null}
            {canFinalize && !showGrnWorkspace ? (
              <Button
                type="button"
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                disabled={busy || cancelBusy || rollbackBusy}
                onClick={() => void onFinalize()}
              >
                {approvalRejected || approvalRolledBack
                  ? "Resubmit for approval"
                  : "Send for admin approval"}
              </Button>
            ) : null}
            {canWithdrawPending && !showGrnWorkspace ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                disabled={busy || rollbackBusy}
                onClick={() => setWithdrawDialogOpen(true)}
              >
                Roll back request
              </Button>
            ) : null}
            {canReopenPending ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                disabled={busy || rollbackBusy}
                onClick={() => setReopenDialogOpen(true)}
              >
                Reopen PO
              </Button>
            ) : null}
            {canCancelDraftPo && !showGrnWorkspace ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="cursor-pointer border-red-200 text-red-800 transition-colors duration-200 hover:bg-red-50"
                disabled={busy || cancelBusy}
                onClick={() => setCancelDialogOpen(true)}
              >
                Cancel PO
              </Button>
            ) : null}
            {isAdmin && approvalPendingFlag && !showGrnWorkspace ? (
              <Link
                href="/procurement/approval"
                className={cn(
                  buttonVariants({ size: "sm" }),
                  "cursor-pointer transition-colors duration-200",
                )}
              >
                Review on Approval
              </Link>
            ) : null}
            {pendingApproval || (orderStatus === "draft" && approvalPendingFlag) ? (
              <span className="inline-flex items-center rounded-lg border border-amber-200/80 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900">
                {isAdmin ? "Pending your approval" : "Awaiting admin approval"}
              </span>
            ) : null}
            {approvalRejected ? (
              <span className="inline-flex items-center rounded-lg border border-red-200/80 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-800">
                Approval rejected
              </span>
            ) : null}
          </div>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {loading && !order ? (
        <p className="text-sm text-muted-foreground">Loading purchase order…</p>
      ) : null}

      {challanSavedBanner ? (
        <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          {challanSavedBanner}
        </div>
      ) : null}

      {decisionNotice ? (
        <div
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            decisionNotice.decision === "accepted"
              ? "border-emerald-200/80 bg-emerald-50 text-emerald-950"
              : "border-red-200/80 bg-red-50 text-red-950",
          )}
        >
          {decisionNotice.message}
        </div>
      ) : null}

      {awaitingIssue ? (
        <div
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            approvalRejected
              ? "border-red-200/80 bg-red-50 text-red-950"
              : "border-amber-200/80 bg-amber-50 text-amber-950",
          )}
        >
          {approvalRejected
            ? "Admin rejected this finalize request. Edit the PO if needed, then resubmit for approval - the same company PO number is kept."
            : approvalRolledBack
              ? "The previous approval request was cancelled. Edit if needed, then resubmit. The same company PO number is kept."
            : approvalPendingFlag
              ? isAdmin
                ? "A finalize request is waiting. Accept, reject, or reopen it from this PO. Reopening cancels the old request and keeps the same PO number."
                : "Sent for admin approval. You can roll back this request, edit the PO, and resend it. The same company PO number is kept until an admin issues it."
              : "Draft PO. Send for admin approval before recording GRN or delivery."}
          {isAdmin && approvalPendingFlag ? (
            <>
              {" "}
              <Link
                href="/procurement/approval"
                className="cursor-pointer font-semibold underline underline-offset-2 transition-colors duration-200 hover:text-amber-800"
              >
                Open Approval
              </Link>
            </>
          ) : null}
          {editPoHref && (approvalRejected || approvalRolledBack) ? (
            <>
              {" "}
              <Link
                href={editPoHref}
                className={cn(
                  "cursor-pointer font-semibold underline underline-offset-2 transition-colors duration-200",
                  approvalRejected ? "hover:text-red-800" : "hover:text-amber-800",
                )}
              >
                Edit PO
              </Link>
            </>
          ) : null}
        </div>
      ) : null}

      {order ? (
        <>
          {showGrnWorkspace && challanOpen && challanFormMounted ? (
            <DeliveryChallanFormPage
              embedded={{
                orderId: order.id,
                onClose: closeChallanPanel,
                onSaved: () => {
                  refreshSavedChallans();
                  closeChallanPanel();
                  setChallanSavedBanner("Delivery challan saved.");
                },
              }}
            />
          ) : !showGrnWorkspace ? (
            <>
              {fulfillmentApplies ? (
                <PoFulfillmentPanel
                  order={order}
                  isAdmin={isAdmin}
                  onSaved={() => void load()}
                  canReopen={canReopenIssued}
                  reopenBusy={rollbackBusy}
                  onReopen={() => setReopenDialogOpen(true)}
                />
              ) : null}

              {isInternalServicePo &&
                !["draft", "submitted", "cancelled"].includes(orderStatus) ? (
                <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-950">
                  Internal Service (Cache Service) PO is issued. It was shared to{" "}
                  <Link
                    href="/projects/po-queue"
                    className="cursor-pointer font-semibold underline underline-offset-2 transition-colors duration-200 hover:text-sky-800"
                  >
                    Projects → PO Queue
                  </Link>{" "}
                  for project creation. GRN / vendor fulfillment does not apply.
                </div>
              ) : null}

              {isVendorServicePo ? (
                <div className="rounded-xl border border-border/70 bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
                  Vendor Service (Outsourced) PO — use Accept PO → Management, then fulfillment to
                  send to the vendor.
                </div>
              ) : null}

              <SectionCard title="Purchase order overview">
                <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <DetailItem label="PO kind">
                    {isInternalServicePo
                      ? "Internal Service"
                      : isVendorServicePo
                        ? "Vendor Service"
                        : "Product"}
                  </DetailItem>
                  <DetailItem label="Company PO">
                    {order.company_po_number?.trim() || order.document_number}
                  </DetailItem>
                  <DetailItem label="OVF number">
                    {order.ovf_no?.trim() ? (
                      ovfViewHref ? (
                        <Link
                          href={ovfViewHref}
                          className="font-medium text-[#0369A1] underline-offset-2 transition-colors duration-200 hover:text-[#0284C7] hover:underline"
                        >
                          {order.ovf_no.trim()}
                        </Link>
                      ) : (
                        order.ovf_no.trim()
                      )
                    ) : purchaseOrderNeedsOvfConnect(order) ? (
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {order.source_document_type === "inventory_initiated" ? (
                          <span className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                            Created without OVF
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="cursor-pointer rounded-md border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs font-semibold text-primary transition-colors duration-200 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => setConnectOvfOpen(true)}
                        >
                          Connect
                        </button>
                      </span>
                    ) : (
                      "-"
                    )}
                  </DetailItem>
                  <DetailItem label="PO date">{order.document_date || "-"}</DetailItem>
                  <DetailItem label="Status">
                    {(() => {
                      const lifecycle = resolvePoLifecycleStatus({
                        status: order.status,
                        scm_approval_stage: order.scm_approval_stage,
                        fulfillment_stage: order.fulfillment_stage,
                        vendor_response_status: order.vendor_response_status,
                        po_sent_to_vendor_at: order.po_sent_to_vendor_at,
                        grn_status: deriveGrnStatus(order),
                      });
                      return (
                        <Badge
                          variant="outline"
                          className={cn("font-medium", poLifecycleBadgeClass(lifecycle))}
                        >
                          {lifecycle}
                        </Badge>
                      );
                    })()}
                  </DetailItem>
                  <DetailItem label="Customer">
                    {canEditCustomerName ? (
                      <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center">
                        <Input
                          className="h-8 min-w-0 flex-1"
                          value={customerDraft}
                          disabled={customerSaving}
                          placeholder="Add customer name"
                          aria-label="Customer name"
                          onChange={(e) => setCustomerDraft(e.target.value)}
                        />
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 shrink-0 cursor-pointer bg-primary text-primary-foreground transition-colors duration-200 hover:bg-primary/90"
                          disabled={
                            customerSaving ||
                            !customerDraft.trim() ||
                            customerDraft.trim() === (order.customer_name || "").trim()
                          }
                          onClick={() => void onSaveCustomerName()}
                        >
                          {customerSaving ? "Saving…" : "Save"}
                        </Button>
                      </div>
                    ) : (
                      order.customer_name?.trim() || "-"
                    )}
                  </DetailItem>
                  <DetailItem label="Vendor">{vendorName || "-"}</DetailItem>
                  <DetailItem label="Vendor GST">{vendorGst?.trim() || "-"}</DetailItem>
                  <DetailItem label="Vendor payment terms">
                    {order.payment_terms?.trim() || "-"}
                  </DetailItem>
                  <DetailItem label="Amount">{formatOrderTotal(order)}</DetailItem>
                </dl>
                {vendorAddress.trim() ? (
                  <dl className="mt-3 grid gap-3 border-t border-border/60 pt-3 sm:grid-cols-2">
                    <DetailItem label="Vendor address" className="sm:col-span-2">
                      <span className="whitespace-pre-line font-normal text-muted-foreground">
                        {vendorAddress}
                      </span>
                    </DetailItem>
                  </dl>
                ) : null}
              </SectionCard>

              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                  <div>
                    <h2 className="text-sm font-medium tracking-tight text-foreground">
                      Line items
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Product, description, HSN/SAC, quantity, rate, and tax as saved on this PO.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1100px] text-left text-sm">
                    <thead className="border-b border-border bg-muted/20 text-[11px] uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5">Product</th>
                        <th className="px-3 py-2.5">Description</th>
                        <th className="px-3 py-2.5">HSN/SAC</th>
                        <th className="px-3 py-2.5 text-right">Qty</th>
                        <th className="px-3 py-2.5 text-right">Rate (INR)</th>
                        <th className="px-3 py-2.5 text-right">Tax %</th>
                        <th className="px-3 py-2.5 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderLines.map((ln) => {
                        const fields = poLineDisplayFields(ln, ovfLineDescriptions);
                        const taxPct = Number(ln.tax_rate) || 0;
                        return (
                          <tr key={ln.id} className="border-b border-border/60">
                            <td className="px-3 py-2.5 font-medium text-foreground">
                              {fields.productName}
                            </td>
                            <td className="px-3 py-2.5 text-muted-foreground">
                              {fields.description || "-"}
                            </td>
                            <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                              {fields.hsnSac || "-"}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {Number(ln.quantity) || 0}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {formatOrderLineMoney(ln.unit_cost, ln.rate_currency)}
                            </td>
                            <td className="px-3 py-2.5 text-right tabular-nums">
                              {taxPct}%
                            </td>
                            <td className="px-3 py-2.5 text-right font-medium tabular-nums">
                              {formatOrderLineMoney(ln.line_total, ln.rate_currency)}
                            </td>
                          </tr>
                        );
                      })}
                      {lineCount === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                            No line items on this purchase order.
                          </td>
                        </tr>
                      ) : (
                        <tr className="border-t border-border bg-muted/20 font-semibold">
                          <td colSpan={6} className="px-3 py-2.5 text-right">
                            {isUsdOrder(order) ? "Total (USD)" : "Total (INR)"}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {formatOrderTotal(order)}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <PoOrderDocumentsCard
                orderId={order.id}
                branchId={order.branch_id}
                companyId={order.company_id}
                receiptBatches={receiptBatches}
                allowUpload={(order.status || "").toLowerCase() !== "cancelled"}
                onChanged={() => {
                  void listOrderReceiptBatches(orderId).then(setReceiptBatches).catch(() => { });
                }}
              />
            </>
          ) : (
            <>
              {savedChallans.length > 0 ? (
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                  <div className="border-b border-border px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Delivery challans ({savedChallans.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px] text-left text-sm">
                      <thead className="border-b border-border bg-muted/30 text-xs text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">Challan no.</th>
                          <th className="px-3 py-2 font-medium">Date</th>
                          <th className="px-3 py-2 font-medium">GRN</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {savedChallans.map((challan) => {
                          const statusLabel =
                            getDeliveryStatus(challan.id)?.shipmentStatus || "Pending dispatch";
                          return (
                            <tr key={challan.id} className="border-b border-border/70 last:border-0">
                              <td className="px-3 py-2 font-medium tabular-nums">{challan.challanNumber}</td>
                              <td className="px-3 py-2 tabular-nums">{challan.challanDate}</td>
                              <td className="px-3 py-2 font-medium tabular-nums">
                                {formatChallanGrnSummary(challan)}
                              </td>
                              <td className="px-3 py-2">
                                <Badge
                                  variant={shipmentStatusBadgeVariant(statusLabel)}
                                  className="text-[10px] uppercase tracking-wide"
                                >
                                  {statusLabel}
                                </Badge>
                              </td>
                              <td className="px-3 py-2">
                                <div className="flex flex-wrap gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-7 cursor-pointer px-2 text-xs transition-colors duration-200"
                                    disabled={challanPdfBusyId === challan.id}
                                    onClick={() => void onDownloadChallanPdf(challan)}
                                  >
                                    <FileDown className="size-3.5" />
                                    PDF
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                  <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Lines & receipt
                  </div>
                  {showReceiptColumns ? (
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 cursor-pointer transition-colors duration-200"
                      disabled={savingReceipts || busy || !hasDraftReceiptQty}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openReceiptSerialModal();
                      }}
                    >
                      Update
                    </Button>
                  ) : null}
                </div>
                <div className="overflow-x-auto">
                  <table className={cn("w-full text-left text-sm", tableMinWidth)}>
                    <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 font-bold">S No.</th>
                        <th className="px-3 py-2 font-bold">Product</th>
                        <th className="px-3 py-2 font-bold">Description</th>
                        <th className="px-3 py-2 font-bold">HSN/SAC</th>
                        <th className="px-3 py-2 font-bold">Ordered</th>
                        <th className="px-3 py-2 text-center font-bold">GRN qty</th>
                        {showReceiptColumns ? (
                          <th className="px-3 py-2 font-bold">Remaining</th>
                        ) : null}
                        <th className="px-3 py-2 font-bold">Unit cost</th>
                        <th className="px-3 py-2 font-bold">Status</th>
                        <th className="px-3 py-2 text-center font-bold">GRN details</th>
                        <th className="px-3 py-2 text-center font-bold">PO PDF</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(showGrnWorkspace ? orderLinesForGrn : orderLines).map((ln, index) => {
                        const orderedQty = Number(ln.quantity) || 0;
                        const savedReceived = Number(ln.quantity_received ?? 0);
                        const orderRemaining = Math.max(0, orderedQty - savedReceived);
                        const waveCap = activeDispatchId
                          ? waveRemainingByLineId.get(ln.id) ?? 0
                          : orderRemaining;
                        const remainingSaved = Math.min(orderRemaining, waveCap);
                        const locked =
                          isReceiptLocked(orderedQty, savedReceived) ||
                          (Boolean(activeDispatchId) && remainingSaved <= 0);
                        const additional = Number(qtyDraft[ln.id] || 0);
                        const remainingAfterDraft = Math.max(
                          0,
                          remainingSaved - (Number.isFinite(additional) ? additional : 0),
                        );
                        const projectedReceived = Math.min(
                          orderedQty,
                          savedReceived + (Number.isFinite(additional) ? additional : 0),
                        );
                        const status = receiptStatusFromQty(orderedQty, projectedReceived);
                        const fields = poLineDisplayFields(ln, ovfLineDescriptions);

                        return (
                          <tr key={ln.id} className="border-b border-border/70 align-top">
                            <td className="px-3 py-2 tabular-nums">{index + 1}</td>
                            <td className="px-3 py-2 font-medium">
                              {fields.productName || ln.product_code || "-"}
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">
                              {fields.description || "-"}
                            </td>
                            <td className="px-3 py-2 tabular-nums text-muted-foreground">
                              {fields.hsnSac || "-"}
                            </td>
                            <td className="px-3 py-2 tabular-nums">{orderedQty}</td>
                            <td className="px-3 py-2 text-center">
                              {locked ? (
                                <span className="font-medium tabular-nums">{savedReceived}</span>
                              ) : (
                                <Input
                                  className="mx-auto block h-8 w-24"
                                  type="text"
                                  inputMode="decimal"
                                  value={qtyDraft[ln.id] ?? ""}
                                  disabled={
                                    !showGrnWorkspace ||
                                    savingReceipts ||
                                    busy ||
                                    remainingSaved <= 0
                                  }
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) =>
                                    onQtyDraftChange(
                                      ln.id,
                                      e.target.value,
                                      remainingSaved,
                                      Number(ln.unit_cost) || 0,
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      openReceiptSerialModal();
                                    }
                                  }}
                                />
                              )}
                            </td>
                            {showReceiptColumns ? (
                              <td className="px-3 py-2">
                                {remainingAfterDraft > 0 ? (
                                  <span className="font-medium tabular-nums text-amber-700">
                                    {remainingAfterDraft}
                                  </span>
                                ) : (
                                  <span className="text-xs text-muted-foreground">0</span>
                                )}
                              </td>
                            ) : null}
                            <td className="px-3 py-2">
                              {locked || !showReceiptColumns ? (
                                <span className="tabular-nums">
                                  {formatOrderLineMoney(ln.unit_cost, ln.rate_currency)}
                                </span>
                              ) : (
                                <Input
                                  className="h-8 w-28 font-mono text-sm tabular-nums"
                                  type="text"
                                  inputMode="decimal"
                                  aria-label={`Unit cost for ${ln.product_name || ln.product_code || "line"}`}
                                  title={`Max ${formatOrderLineMoney(Number(ln.unit_cost) || 0, ln.rate_currency)} (PO unit cost)`}
                                  value={costDraft[ln.id] ?? ""}
                                  disabled={
                                    !showGrnWorkspace ||
                                    savingReceipts ||
                                    busy ||
                                    remainingSaved <= 0
                                  }
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) =>
                                    onCostDraftChange(
                                      ln.id,
                                      e.target.value,
                                      remainingSaved,
                                      Number(ln.unit_cost) || 0,
                                    )
                                  }
                                />
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <Badge variant={receiptBadgeVariant(status)} className="uppercase">
                                {status}
                              </Badge>
                            </td>
                            {index === 0 ? (
                              <>
                                <td
                                  rowSpan={Math.max(lineCount, 1)}
                                  className="border-l border-border/60 px-3 py-2 align-middle"
                                >
                                  <div className="flex justify-center">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-8 w-8 cursor-pointer border-border p-0 text-[#0369A1] transition-colors duration-200 hover:bg-sky-50 hover:text-[#0369A1]"
                                      disabled={!hasReceivedQty}
                                      title="View GRN details"
                                      aria-label="View GRN details"
                                      onClick={() => setGrnPdfPickOpen(true)}
                                    >
                                      <Eye className="size-4 stroke-[2]" />
                                    </Button>
                                  </div>
                                </td>
                                <td
                                  rowSpan={Math.max(lineCount, 1)}
                                  className="border-l border-border/60 px-3 py-2 align-middle"
                                >
                                  <div className="flex justify-center">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-8 w-8 cursor-pointer border-border p-0 text-[#0369A1] transition-colors duration-200 hover:bg-sky-50 hover:text-[#0369A1]"
                                      disabled={pdfBusy || lineCount === 0}
                                      title={
                                        poNeedsDraftWatermark(order)
                                          ? "Download Draft PO PDF with watermark"
                                          : "Download PO PDF"
                                      }
                                      aria-label={
                                        poNeedsDraftWatermark(order)
                                          ? "Download Draft PO PDF"
                                          : "Download PO PDF"
                                      }
                                      onClick={() => void onDownloadPdf()}
                                    >
                                      <FileDown className="size-4 stroke-[2]" />
                                    </Button>
                                  </div>
                                </td>
                              </>
                            ) : null}
                          </tr>
                        );
                      })}
                      {lineCount === 0 ? (
                        <tr>
                          <td
                            colSpan={emptyColSpan}
                            className="px-3 py-8 text-center text-muted-foreground"
                          >
                            No lines on this purchase order.
                          </td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      ) : null}

      {order ? (
        <ReceiptSerialsDialog
          open={receiptSerialOpen}
          grnLabel={receiptGrnLabel}
          lines={pendingReceiptLines}
          serialDraft={serialDraft}
          busy={savingReceipts}
          error={receiptModalError}
          onSerialDraftChange={(lineId, slots) =>
            setSerialDraft((prev) => ({ ...prev, [lineId]: slots }))
          }
          onDispositionChange={(lineId, kind) => {
            setPendingReceiptLines((prev) =>
              prev.map((row) => {
                if (row.lineId !== lineId) return row;
                const next = quantitiesFromLineDisposition(kind, row.additional);
                return {
                  ...row,
                  ...next,
                };
              }),
            );
          }}
          onQuantityChange={(lineId, quantity) => {
            setPendingReceiptLines((prev) =>
              prev.map((row) => {
                if (row.lineId !== lineId) return row;
                const capped = Math.max(
                  0,
                  Math.min(row.maxAdditional ?? quantity, quantity),
                );
                const kind =
                  row.disposition === "bill"
                    ? "bill"
                    : row.disposition === "delivery_challan"
                      ? "delivery_challan"
                      : "stock";
                return {
                  ...row,
                  additional: capped,
                  ...quantitiesFromLineDisposition(kind, capped),
                };
              }),
            );
            setSerialDraft((draft) => {
              const current = pendingReceiptLines.find((row) => row.lineId === lineId);
              const max = current?.maxAdditional ?? quantity;
              const capped = Math.max(0, Math.min(max, quantity));
              return {
                ...draft,
                [lineId]: receiptSerialSlotsWithNaDefaults(
                  draft[lineId] || [],
                  serialUnitCount(capped),
                ),
              };
            });
          }}
          onSerialImportError={setReceiptModalError}
          onConfirm={() => void confirmReceiptWithSerials()}
          onClose={closeReceiptSerialModal}
        />
      ) : null}

      {order && grnPdfContext && grnPdfPickOpen ? (
        <GrnPdfPickDialog
          open
          orderId={order.id}
          poLabel={order.company_po_number?.trim() || order.document_number}
          pdfContext={grnPdfContext}
          onClose={() => setGrnPdfPickOpen(false)}
        />
      ) : null}

      <ConfirmDialog
        open={withdrawDialogOpen}
        title="Roll back this approval request?"
        confirmLabel="Roll back"
        cancelLabel="Keep request"
        busy={rollbackBusy}
        onConfirm={() => void onWithdrawApproval()}
        onCancel={() => {
          if (!rollbackBusy) setWithdrawDialogOpen(false);
        }}
      >
        <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            The PO stays as a draft with the same company PO number. You can edit it and
            send it for approval again. The current request is removed from the approval inbox.
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={reopenDialogOpen}
        title="Reopen this purchase order?"
        confirmLabel="Reopen for edit"
        cancelLabel="Cancel"
        busy={rollbackBusy}
        onConfirm={() => void onReopenApproval()}
        onCancel={() => {
          if (!rollbackBusy) setReopenDialogOpen(false);
        }}
      >
        <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            {canReopenCancelled
              ? "This cancelled PO returns to draft for edit. The company PO number stays the same. After you resubmit, it goes to Accept PO and then Management again."
              : canReopenIssued
              ? "This PO has no GRN yet. Reopening returns it to draft for edit. After you resubmit, it goes to Accept PO and then Management again. The company PO number does not change. After the first GRN, reopen is not allowed."
              : "The pending approval request is cancelled. Edit the PO, then resubmit — it goes to Accept PO and then Management again. The company PO number does not change."}
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={cancelDialogOpen}
        title="Cancel this purchase order?"
        confirmLabel="Cancel PO"
        cancelLabel="Keep draft"
        busy={cancelBusy}
        onConfirm={() => void onCancelDraftPo()}
        onCancel={() => {
          if (!cancelBusy) setCancelDialogOpen(false);
        }}
      >
        <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            This draft PO will be cancelled and will not proceed to approval or the vendor.
            You can create a new PO from the OVF if needed.
          </p>
        </div>
      </ConfirmDialog>

      <ConnectPoOvfDialog
        open={connectOvfOpen}
        order={order}
        onClose={() => setConnectOvfOpen(false)}
        onConnected={(updated) => setOrder(updated)}
      />

      <InvoiceGenerationAssigneesDialog
        open={invoiceAssigneesOpen}
        busy={invoiceNotifyBusy}
        onCancel={() => {
          if (invoiceNotifyBusy) return;
          const dest = pendingInvoiceNotify?.navigateTo;
          setInvoiceAssigneesOpen(false);
          setPendingInvoiceNotify(null);
          if (dest) router.push(dest);
        }}
        onConfirm={(ids) => {
          const pending = pendingInvoiceNotify;
          if (!pending) return;
          void (async () => {
            setInvoiceNotifyBusy(true);
            try {
              await createInvoiceGenerationTasks({
                order_id: pending.orderId,
                receipt_batch_id: pending.batchUuid,
                items_summary: pending.itemsSummary,
                vendor_name: pending.vendorName,
                customer_name: pending.customerName,
                assignee_user_ids: ids,
              });
              try {
                sessionStorage.setItem(
                  "erp.procurement.accounts-invoice-notified",
                  "Selected Accounts users were notified to fill invoice details in My Jobs.",
                );
              } catch {
                /* ignore */
              }
            } catch (notifyErr) {
              const notifyDetail =
                notifyErr instanceof ApiClientError
                  ? [notifyErr.message, ...notifyErr.errors].filter(Boolean).join(" - ")
                  : notifyErr instanceof Error && notifyErr.message.trim()
                    ? notifyErr.message
                    : "Could not notify Accounts";
              setError(`Receipt saved, but Accounts was not notified: ${notifyDetail}`);
            } finally {
              setInvoiceNotifyBusy(false);
              setInvoiceAssigneesOpen(false);
              setPendingInvoiceNotify(null);
              router.push(pending.navigateTo);
            }
          })();
        }}
      />
    </div>
  );
}
