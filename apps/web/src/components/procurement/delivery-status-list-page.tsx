"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { FileSpreadsheet, MapPinned, Receipt, RefreshCw } from "lucide-react";

import { DeliveryStatusOutcomeDialog } from "@/components/procurement/delivery-status-outcome-dialog";
import { InvoiceGenerationAssigneesDialog } from "@/components/procurement/invoice-generation-assignees-dialog";
import { PageHeader } from "@/components/layout/page-header";
import { ListSearch } from "@/components/shared/list-toolbar";
import { procurementUi } from "@/components/procurement/procurement-ui";
import { SettlementStatusCell } from "@/components/procurement/settlement-status-cell";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  createInvoiceGenerationTasks,
  listInvoiceGenerationTasksForOrder,
  listOrderReceiptBatches,
  listProcurementInventory,
  type ProcInvoiceGenerationTask,
} from "@/services/procurement-service";
import { ApiClientError } from "@/services/api-client";
import {
  customerReceiptCell,
  getSettlementStatus,
  vendorPaymentCell,
  type SettlementStatusSnapshot,
} from "@/services/settlement-status-service";
import {
  challanBillingTotals,
  formatChallanItemsSummary,
  getDeliveryChallan,
  listDeliveryChallans,
  upsertDeliveryChallan,
  type DeliveryChallanRecord,
} from "@/utils/delivery-challan-storage";
import {
  invoiceAlreadyCreatedForChallan,
  invoiceNumberForDeliveryChallan,
  rememberBillingReceiptBatch,
  upsertBillingQueueForOrder,
  upsertPendingGrnChallan,
} from "@/utils/grn-challan-pending";
import {
  buildDeliveryStatusExportRows,
  exportDeliveryStatusXlsx,
} from "@/utils/delivery-status-excel-export";
import { consumeDeliveryStatusFlash, setDeliveryStatusFlash } from "@/utils/delivery-status-flash";
import { deliveryStatusUpdateHref } from "@/utils/delivery-status-routes";
import { reconcileDeliveriesToFinance } from "@/utils/delivery-ar-sync";
import {
  deliveryStatusRowFromChallan,
  deliveryStatusUiMode,
  listDeliveryStatuses,
  shipmentStatusBadgeVariant,
  upsertDeliveryChallanBilling,
  type DeliveryStatusRow,
} from "@/utils/delivery-status-storage";
import {
  formatGeneratedGrnNumbers,
  resolveChallanDisplayGrnNumbers,
  uniqueGeneratedGrnNumbers,
} from "@/utils/grn-number-display";
import { formatUniquePoLabels } from "@/utils/format-po-labels";

type DeliveryStatusListRow = DeliveryStatusRow & {
  canUpdateOutcome: boolean;
  directBilling: boolean;
  /** Invoice number found on any challan / billing record of the same PO. */
  groupInvoice?: string;
  /** Date of that invoice (YYYY-MM-DD), kept alongside `groupInvoice`. */
  groupInvoiceDate?: string;
  /** My Jobs invoice task exists (pending or completed) for this PO / DC. */
  invoiceJobOpen?: boolean;
};

/** Invoice date for a row: the saved billing date, else the challan's (or its billing challan's) date. */
function invoiceDateForRow(
  row: DeliveryStatusListRow,
  challan: DeliveryChallanRecord | null,
): string {
  const stored = (row.billInvoiceDate || "").trim();
  if (stored) return stored;
  if (challan) {
    const own = (challan.invoiceDate || "").trim();
    if (own) return own;
    if ((challan.grnKind || "delivery_challan") !== "billing") {
      const linked = listDeliveryChallans().find(
        (item) =>
          (item.grnKind || "delivery_challan") === "billing" &&
          item.sourceChallanId === challan.id,
      );
      const linkedDate = (linked?.invoiceDate || "").trim();
      if (linkedDate) return linkedDate;
    }
  }
  return (row.groupInvoiceDate || "").trim();
}

function documentNumbers(
  row: DeliveryStatusListRow,
): { challan: string; invoice: string; invoiceDate: string } {
  const challan = getDeliveryChallan(row.challanId);
  const isBilling = (challan?.grnKind || "delivery_challan") === "billing";
  const challanNumber = isBilling
    ? ""
    : (challan?.challanNumber || row.challanNumber || "").trim();
  let invoice = challan ? invoiceNumberForDeliveryChallan(challan) : "";
  if (!invoice) {
    const stored = (row.billInvoiceNumber || "").trim();
    if (
      stored &&
      stored !== challanNumber &&
      !/^DC\//i.test(stored)
    ) {
      invoice = stored;
    }
  }
  const invoiceNumber = invoice || (row.groupInvoice || "").trim();
  return {
    challan: challanNumber,
    invoice: invoiceNumber,
    invoiceDate: invoiceNumber ? invoiceDateForRow(row, challan) : "",
  };
}

/** A YYYY-MM-DD date (delivery / invoice date) rendered as DD-MMM-YYYY. */
function formatDisplayDate(value: string | null | undefined): string {
  const text = (value || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "-";
  const parsed = new Date(`${text}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "-";
  return parsed.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function poGroupKey(row: DeliveryStatusListRow): string {
  return (row.purchaseOrderNumber || row.orderId || row.challanId || "").trim().toLowerCase();
}

/** One row per PO: the dispatched delivery challan wins, else the latest record. */
function collapseRowsByPo(rows: DeliveryStatusListRow[]): DeliveryStatusListRow[] {
  const groups = new Map<string, DeliveryStatusListRow[]>();
  for (const row of rows) {
    const key = poGroupKey(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const rank = (row: DeliveryStatusListRow) =>
    (row.canUpdateOutcome ? 2 : 0) + (row.directBilling ? 0 : 1);
  return [...groups.values()].map((group) => {
    const primary = [...group].sort((a, b) => {
      const diff = rank(b) - rank(a);
      if (diff !== 0) return diff;
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    })[0];
    const groupInvoice =
      group.map((row) => documentNumbers(row).invoice).find(Boolean) || "";
    const groupInvoiceDate =
      group.map((row) => documentNumbers(row).invoiceDate).find(Boolean) || "";
    return { ...primary, groupInvoice, groupInvoiceDate };
  });
}

function loadDeliveryStatusRows(): DeliveryStatusListRow[] {
  const rows = listDeliveryChallans().flatMap((challan) => {
    const kind = challan.grnKind || "delivery_challan";
    if (kind === "billing" && challan.sourceChallanId) return [];
    try {
      const row = deliveryStatusRowFromChallan(challan);
      return [
        {
          ...row,
          canUpdateOutcome: deliveryStatusUiMode(row) === "tracking",
          directBilling: kind === "billing",
        },
      ];
    } catch {
      return [];
    }
  });
  return collapseRowsByPo(rows);
}

function pickAccountsInvoiceTask(
  tasks: ProcInvoiceGenerationTask[],
  challan: DeliveryChallanRecord | null,
): ProcInvoiceGenerationTask | null {
  if (tasks.length === 0) return null;
  const batchIds = new Set(
    (challan?.selectedGrnKeys || [])
      .map((key) => key.trim())
      .filter((key) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          key,
        ),
      ),
  );
  const matching = batchIds.size
    ? tasks.filter((task) => batchIds.has(String(task.receipt_batch_id || "").trim()))
    : tasks;
  const pool = matching.length > 0 ? matching : tasks;
  const completed = pool.find(
    (task) =>
      String(task.status || "").toLowerCase() === "completed" &&
      Boolean(String(task.invoice_number || "").trim()),
  );
  if (completed) return completed;
  return pool.find((task) => String(task.status || "").toLowerCase() === "pending") || pool[0] || null;
}

function rememberCompletedInvoiceLocally(
  challan: DeliveryChallanRecord,
  task: ProcInvoiceGenerationTask,
): void {
  const invoiceNumber = String(task.invoice_number || "").trim();
  if (!invoiceNumber || /^DC\//i.test(invoiceNumber)) return;
  const invoiceDate = String(task.invoice_date || "").trim().slice(0, 10);
  const qty = Number(task.invoice_quantity ?? task.suggested_quantity) || 0;
  upsertDeliveryChallanBilling({
    challanId: challan.id,
    billStatus: "fully_billed",
    billedQuantity: qty > 0 ? String(qty) : "0",
    billInvoiceNumber: invoiceNumber,
    billInvoiceDate: invoiceDate || undefined,
  });
  const batchKey = `dc-invoice:${challan.id}`;
  upsertPendingGrnChallan({
    orderId: challan.orderId || challan.id,
    batchKey,
    grnNumber: challan.selectedGrnNumbers.join(", ") || task.grn_number || "-",
    purchaseOrderNumber: challan.purchaseOrderNumber,
    vendorName: challan.vendorName,
    customerName: challan.customerName,
    itemsSummary: formatChallanItemsSummary(challan.lines),
    kind: "billing",
    sourceChallanId: challan.id,
    source: "grn",
    status: "saved",
    docNumber: invoiceNumber,
    docDate: invoiceDate || undefined,
  });
  const receiptBatchId = String(task.receipt_batch_id || "").trim();
  if (receiptBatchId) {
    rememberBillingReceiptBatch(
      {
        id: batchKey,
        orderId: challan.orderId || challan.id,
        batchKey,
        kind: "billing",
      },
      receiptBatchId,
    );
  }
}

async function enrichDeliveryStatusRows(
  rows: DeliveryStatusListRow[],
): Promise<DeliveryStatusListRow[]> {
  let withGrn = rows;
  try {
    const inventory = await listProcurementInventory();
    withGrn = rows.map((row) => {
      const challan = getDeliveryChallan(row.challanId);
      if (!challan) return row;
      const numbers = resolveChallanDisplayGrnNumbers(challan, inventory);
      const label = formatGeneratedGrnNumbers(numbers);
      const storedClean = uniqueGeneratedGrnNumbers(challan.selectedGrnNumbers);
      if (
        numbers.length > 0 &&
        (storedClean.join("\0") !== numbers.join("\0") ||
          (challan.selectedGrnNumbers?.length ?? 0) !== numbers.length)
      ) {
        upsertDeliveryChallan({
          ...challan,
          selectedGrnNumbers: numbers,
        });
      }
      return { ...row, grnSummary: label };
    });
  } catch {
    withGrn = rows;
  }

  const orderIds = [
    ...new Set(
      withGrn
        .map((row) => (row.orderId || "").trim())
        .filter(Boolean),
    ),
  ];
  const tasksByOrder = new Map<string, ProcInvoiceGenerationTask[]>();
  await Promise.all(
    orderIds.map(async (orderId) => {
      try {
        tasksByOrder.set(orderId, await listInvoiceGenerationTasksForOrder(orderId));
      } catch {
        tasksByOrder.set(orderId, []);
      }
    }),
  );

  return withGrn.map((row) => {
    const challan = getDeliveryChallan(row.challanId);
    const orderId = (row.orderId || "").trim();
    const tasks = tasksByOrder.get(orderId) || [];
    const task = pickAccountsInvoiceTask(tasks, challan);
    const invoiceNumber = String(task?.invoice_number || "").trim();
    const completed =
      Boolean(task) &&
      String(task?.status || "").toLowerCase() === "completed" &&
      Boolean(invoiceNumber) &&
      !/^DC\//i.test(invoiceNumber);
    if (completed && challan) {
      rememberCompletedInvoiceLocally(challan, task!);
    }
    const localInvoice = challan ? invoiceNumberForDeliveryChallan(challan) : "";
    const completedDate = completed
      ? String(task?.invoice_date || "").trim().slice(0, 10)
      : "";
    return {
      ...row,
      groupInvoice: completed
        ? invoiceNumber
        : localInvoice || row.groupInvoice || "",
      groupInvoiceDate: completedDate || row.groupInvoiceDate || "",
      billInvoiceDate: completedDate || row.billInvoiceDate,
      invoiceJobOpen:
        Boolean(task) ||
        Boolean(challan && invoiceAlreadyCreatedForChallan(challan)) ||
        Boolean(localInvoice) ||
        completed,
      billInvoiceNumber: completed
        ? invoiceNumber
        : row.billInvoiceNumber,
    };
  });
}

export function DeliveryStatusListPage() {
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [flash, setFlash] = useState<ReturnType<typeof consumeDeliveryStatusFlash>>(null);
  const [rows, setRows] = useState<DeliveryStatusListRow[]>([]);
  const [exportError, setExportError] = useState<string | null>(null);
  const [invoiceNotice, setInvoiceNotice] = useState<string | null>(null);
  const [invoiceBusyId, setInvoiceBusyId] = useState<string | null>(null);
  const [invoiceAssigneesOpen, setInvoiceAssigneesOpen] = useState(false);
  const [pendingInvoiceChallanId, setPendingInvoiceChallanId] = useState<string | null>(null);
  const [outcomeChallan, setOutcomeChallan] = useState<DeliveryChallanRecord | null>(null);
  // What Finance has paid to vendors / received from customers (null = not available).
  const [settlement, setSettlement] = useState<SettlementStatusSnapshot | null>(null);

  const load = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  // Backfill: deliveries already marked Delivered in this browser reach Finance AR.
  useEffect(() => {
    void reconcileDeliveriesToFinance(listDeliveryStatuses());
  }, []);

  useEffect(() => {
    setFlash(consumeDeliveryStatusFlash());
    const base = loadDeliveryStatusRows();
    setRows(base);
    void enrichDeliveryStatusRows(base).then(setRows);
    void getSettlementStatus()
      .then(setSettlement)
      .catch(() => setSettlement(null));
  }, [version]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const haystack = [
        row.purchaseOrderNumber,
        row.customerPoNumber,
        row.grnSummary,
        row.challanNumber,
        documentNumbers(row).challan,
        documentNumbers(row).invoice,
        row.cacheInvoiceNumber,
        row.billInvoiceNumber,
        row.shipmentStatus,
        row.docketNumber,
        row.deliveryBoyName,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [rows, query]);

  function onExport() {
    setExportError(null);
    if (rows.length === 0) {
      setExportError("No delivery status rows available to export.");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    exportDeliveryStatusXlsx(
      `delivery-status-${stamp}.xlsx`,
      buildDeliveryStatusExportRows(rows),
    );
  }

  function generateInvoice(challanId: string) {
    const challan = getDeliveryChallan(challanId);
    if (!challan || challan.grnKind === "billing" || invoiceBusyId) return;
    setExportError(null);
    setInvoiceNotice(null);
    setPendingInvoiceChallanId(challanId);
    setInvoiceAssigneesOpen(true);
  }

  async function runGenerateInvoice(challanId: string, assigneeUserIds: string[]) {
    const challan = getDeliveryChallan(challanId);
    if (!challan || challan.grnKind === "billing" || invoiceBusyId) return;
    const batchFromKeys = (challan.selectedGrnKeys || []).find((key) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        key.trim(),
      ),
    );
    let batchId = batchFromKeys || "";
    if (!batchId && challan.orderId) {
      try {
        const batches = await listOrderReceiptBatches(challan.orderId);
        const latest = [...batches].reverse().find((batch) => batch.id);
        batchId = latest?.id ? String(latest.id) : "";
      } catch {
        batchId = "";
      }
    }
    if (!challan.orderId || !batchId) {
      setInvoiceNotice(null);
      setExportError(
        "This delivery challan has no GRN receipt, so it cannot be sent for invoice generation.",
      );
      return;
    }
    setInvoiceBusyId(challanId);
    setExportError(null);
    setInvoiceNotice(null);
    try {
      const totals = challanBillingTotals(challan.lines);
      const itemsSummary = challan.lines
        .map((line) => {
          const label = (line.itemName || line.product || "")
            .replace(/^\[quote:[^\]]+\]\s*/i, "")
            .trim();
          if (!label) return "";
          const qty = String(line.quantitySent || "").trim() || "0";
          return `${label} (${qty})`;
        })
        .filter(Boolean)
        .join(", ");
      await createInvoiceGenerationTasks({
        order_id: challan.orderId,
        receipt_batch_id: batchId,
        items_summary: itemsSummary,
        vendor_name: challan.vendorName,
        customer_name: challan.customerName,
        grn_number: challan.selectedGrnNumbers.join(", ") || undefined,
        billing_quantity: totals.quantity > 0 ? totals.quantity : undefined,
        billing_amount: totals.amount > 0 ? totals.amount : undefined,
        assignee_user_ids: assigneeUserIds,
      });
      upsertBillingQueueForOrder({
        orderId: challan.orderId,
        batchKey: batchId,
        grnNumber: challan.selectedGrnNumbers.join(", ") || "-",
        purchaseOrderNumber: challan.purchaseOrderNumber,
        vendorName: challan.vendorName,
        customerName: challan.customerName,
        itemsSummary,
        kind: "billing",
        sourceChallanId: challan.id,
        source: "grn",
      });
      rememberBillingReceiptBatch(
        {
          id: batchId,
          orderId: challan.orderId,
          batchKey: batchId,
          kind: "billing",
        },
        batchId,
      );
      setInvoiceNotice(
        "Selected Accounts users were notified to fill invoice details in My Jobs.",
      );
      load();
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? [err.message, ...err.errors].filter(Boolean).join(" - ")
          : err instanceof Error && err.message.trim()
            ? err.message
            : "Could not send invoice generation";
      setExportError(detail);
    } finally {
      setInvoiceBusyId(null);
    }
  }

  return (
    <div className={procurementUi.page}>
      <PageHeader
        title="Delivery status"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={onExport}
            >
              <FileSpreadsheet className="mr-1.5 size-3.5 text-[#0369A1]" />
              Export to Excel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={load}
            >
              <RefreshCw className="mr-1.5 size-3.5" />
              Refresh
            </Button>
          </div>
        }
      />

      <p className="text-sm text-muted-foreground">
        After dispatch is saved, use <span className="font-medium text-foreground">Update status</span>{" "}
        to mark Delivered, Delayed, or Failed.
      </p>

      {flash ? (
        <div
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            flash.variant === "success"
              ? "border-sky-200 bg-sky-50 text-sky-900"
              : "border-amber-200 bg-amber-50 text-amber-950",
          )}
        >
          {flash.message}
        </div>
      ) : null}

      {invoiceNotice ? (
        <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-950">
          {invoiceNotice}
        </div>
      ) : null}

      {exportError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {exportError}
        </div>
      ) : null}

      <div className="flex justify-end">
        <ListSearch
          value={query}
          onChange={setQuery}
          placeholder="Search PO, GRN, challan, invoice, or status…"
          aria-label="Search delivery status"
        />
      </div>

      <div className={procurementUi.tableShell}>
        <div className={procurementUi.tableScroll}>
          <table className={cn(procurementUi.table, "min-w-[1200px]")}>
            <thead className={procurementUi.thead}>
              <tr>
                <th className={procurementUi.th}>PO number</th>
                <th className={procurementUi.th}>GRN number</th>
                <th className={procurementUi.th}>Invoice number</th>
                <th className={procurementUi.th}>Invoice date</th>
                <th className={procurementUi.th}>Delivery status</th>
                <th className={procurementUi.th}>Delivery date</th>
                <th className={procurementUi.th}>Pay to vendor</th>
                <th className={procurementUi.th}>Received from customer</th>
                <th className={procurementUi.th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className={procurementUi.empty}>
                    {rows.length === 0
                      ? "No GRNs to track yet."
                      : "No rows match your search."}
                  </td>
                </tr>
              ) : null}
              {filtered.map((row) => {
                const docs = documentNumbers(row);
                return (
                <tr key={row.challanId} className={procurementUi.tr}>
                  <td className={cn(procurementUi.td, "font-medium tabular-nums")}>
                    {formatUniquePoLabels(row.purchaseOrderNumber)}
                  </td>
                  <td className={cn(procurementUi.tdNumeric, "text-muted-foreground")}>
                    {row.grnSummary || "-"}
                  </td>
                  <td className={cn(procurementUi.tdNumeric, "tabular-nums")}>
                    {docs.invoice || "-"}
                  </td>
                  <td
                    className={cn(
                      procurementUi.td,
                      "whitespace-nowrap tabular-nums text-muted-foreground",
                    )}
                  >
                    {formatDisplayDate(docs.invoiceDate)}
                  </td>
                  <td className={procurementUi.td}>
                    <Badge
                      variant={shipmentStatusBadgeVariant(row.shipmentStatus)}
                      className={procurementUi.statusBadge}
                    >
                      {row.shipmentStatus}
                    </Badge>
                  </td>
                  <td
                    className={cn(
                      procurementUi.td,
                      "whitespace-nowrap tabular-nums text-muted-foreground",
                    )}
                  >
                    {row.shipmentStatus === "Delivered"
                      ? formatDisplayDate(row.actualDeliveryDate)
                      : "-"}
                  </td>
                  <td className={procurementUi.td}>
                    <SettlementStatusCell
                      mode="paid"
                      cell={settlement ? vendorPaymentCell(settlement, row) : null}
                    />
                  </td>
                  <td className={procurementUi.td}>
                    <SettlementStatusCell
                      mode="received"
                      cell={settlement ? customerReceiptCell(settlement, row) : null}
                    />
                  </td>
                  <td className={procurementUi.td}>
                    <div className="flex flex-wrap items-center gap-1">
                      {row.canUpdateOutcome ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className={cn(
                              procurementUi.actionBtn,
                              "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                            )}
                            onClick={() => {
                              const challan = getDeliveryChallan(row.challanId);
                              if (!challan) return;
                              setOutcomeChallan(challan);
                            }}
                          >
                            <MapPinned className="mr-1 size-3.5" />
                            Update status
                          </Button>
                          {(() => {
                            const source = getDeliveryChallan(row.challanId);
                            if (!source || source.grnKind === "billing") return null;
                            if (
                              row.invoiceJobOpen ||
                              documentNumbers(row).invoice ||
                              invoiceAlreadyCreatedForChallan(source)
                            ) {
                              return null;
                            }
                            return (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={invoiceBusyId === row.challanId}
                                className={cn(
                                  procurementUi.actionBtn,
                                  "cursor-pointer text-[#0369A1] hover:text-[#0369A1]",
                                )}
                                onClick={() => void generateInvoice(row.challanId)}
                              >
                                <Receipt className="mr-1 size-3.5" />
                                {invoiceBusyId === row.challanId
                                  ? "Sending…"
                                  : "Generate invoice"}
                              </Button>
                            );
                          })()}
                        </>
                      ) : (
                        <Link
                          href={deliveryStatusUpdateHref(row.challanId)}
                          className={cn(
                            buttonVariants({ size: "sm", variant: "ghost" }),
                            procurementUi.actionBtn,
                            "text-[#0369A1] hover:text-[#0369A1]",
                          )}
                        >
                          Set dispatch
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <DeliveryStatusOutcomeDialog
        open={Boolean(outcomeChallan)}
        challan={outcomeChallan}
        onClose={() => setOutcomeChallan(null)}
        onSaved={(message) => {
          setDeliveryStatusFlash({ variant: "success", message });
          load();
        }}
      />

      <InvoiceGenerationAssigneesDialog
        open={invoiceAssigneesOpen}
        busy={Boolean(invoiceBusyId)}
        onCancel={() => {
          if (invoiceBusyId) return;
          setInvoiceAssigneesOpen(false);
          setPendingInvoiceChallanId(null);
        }}
        onConfirm={(ids) => {
          const challanId = pendingInvoiceChallanId;
          setInvoiceAssigneesOpen(false);
          setPendingInvoiceChallanId(null);
          if (!challanId) return;
          void runGenerateInvoice(challanId, ids);
        }}
      />
    </div>
  );
}
