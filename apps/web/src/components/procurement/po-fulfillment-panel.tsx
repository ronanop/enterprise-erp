"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Circle,
  FileDown,
  FileText,
  MailCheck,
  Minus,
  Plus,
  Package,
  PackageCheck,
  Paperclip,
  Receipt,
  Truck,
  TriangleAlert,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";

import { InvoiceGenerationAssigneesDialog } from "@/components/procurement/invoice-generation-assignees-dialog";
import { ReverseGrnConfirmDialog } from "@/components/procurement/reverse-grn-confirm-dialog";
import {
  ShipInventoryLinePicker,
  type InventoryLineSelection,
} from "@/components/procurement/ship-inventory-line-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { deriveGrnStatus } from "@/utils/procurement-po-buckets";
import {
  poLifecycleBadgeClass,
  resolvePoLifecycleStatus,
} from "@/utils/procurement-po-lifecycle-status";
import { ApiClientError, formatApiError } from "@/services/api-client";
import {
  consumeProcurementInventoryUnits,
  createInvoiceGenerationTasks,
  upsertScmDeliveryChallan,
  recordScmDispatchGrn,
  getScmOrderFulfillment,
  listOrderReceiptBatches,
  listProcurementInventory,
  listVendorOptions,
  peekProcurementInventoryFromCache,
  reverseReceiptBatch,
  shareScmCustomerDispatch,
  uploadScmCustomerPod,
  upsertScmCustomerDelivery,
  type ProcOrder,
  type ProcurementInventoryRow,
  type ScmFulfillmentState,
  type ScmReceiptBatch,
  type ScmVendorDispatch,
} from "@/services/procurement-service";
import {
  addPendingGrnChallan,
  upsertBillingQueueForOrder,
} from "@/utils/grn-challan-pending";
import { downloadBatchGrnPdf } from "@/utils/grn-batch-pdf-download";
import {
  buildGrnPoInventoryShipLines,
  poGrnStockChallanHref,
  poGrnStockSourceKey,
  setPoGrnPendingShipSelection,
  setPoGrnStockShipSelection,
  type OvfShipDocumentKind,
} from "@/utils/ovf-stock";

function dateOnly(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "";
}

function displayDate(value: string | null | undefined): string {
  const raw = dateOnly(value);
  return raw || "—";
}

type DispatchDocRef = { file_name?: string; content_base64?: string };
type GrnFileDoc = { file_name: string; content_base64: string };
type GrnSplitDraft = {
  key: string;
  qty: string;
  invoiceNumber: string;
  invoiceDocs: GrnFileDoc[];
  dcNumber: string;
  dcDocs: GrnFileDoc[];
};
type GrnWaveDraft = {
  dispatchDate: string;
  carrier: "" | "by_hand" | "courier";
  handName: string;
  lrAwb: string;
  lrDoc: GrnFileDoc | null;
  splits: Record<string, GrnSplitDraft[]>;
};

function emptyGrnSplit(qty: number, key: string): GrnSplitDraft {
  return {
    key,
    qty: qty > 0 ? String(qty) : "0",
    invoiceNumber: "",
    invoiceDocs: [],
    dcNumber: "",
    dcDocs: [],
  };
}

function asDispatchDoc(raw: unknown): DispatchDocRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const doc = raw as DispatchDocRef;
  if (!(doc.file_name || "").trim() && !(doc.content_base64 || "").trim()) return null;
  return doc;
}

type DispatchCarrierMode = "" | "by_hand" | "courier";

function dispatchRefsMap(
  refs: ScmVendorDispatch["attachment_refs"],
): Record<string, unknown> {
  return refs && !Array.isArray(refs) ? refs : {};
}

function dispatchCarrierMode(refs: ScmVendorDispatch["attachment_refs"]): DispatchCarrierMode {
  const mode = String(dispatchRefsMap(refs).delivery_mode || "").trim();
  if (mode === "by_hand" || mode === "courier") return mode;
  return "";
}

function draftFromDispatch(dispatch: ScmVendorDispatch): GrnWaveDraft {
  const splits: Record<string, GrnSplitDraft[]> = {};
  for (const ln of dispatch.lines || []) {
    const rem = Math.max(0, Number(ln.grn_remaining_qty ?? 0));
    if (rem <= 0) continue;
    splits[ln.order_line_id] = [emptyGrnSplit(rem, `${dispatch.id}:${ln.order_line_id}:0`)];
  }
  const refs = dispatchRefsMap(dispatch.attachment_refs);
  const lr = asDispatchDoc(refs.lr_awb);
  return {
    dispatchDate: dateOnly(dispatch.dispatch_date),
    carrier: dispatchCarrierMode(dispatch.attachment_refs),
    handName: String(refs.hand_name || "").trim(),
    lrAwb: (dispatch.lr_awb_number || "").trim(),
    lrDoc: lr?.content_base64
      ? {
          file_name: (lr.file_name || "").trim() || "lr",
          content_base64: (lr.content_base64 || "").trim(),
        }
      : null,
    splits,
  };
}

function dispatchDeliverySummary(dispatch: ScmVendorDispatch): string {
  const refs = dispatchRefsMap(dispatch.attachment_refs);
  const mode = dispatchCarrierMode(dispatch.attachment_refs);
  const handName = String(refs.hand_name || "").trim();
  const lr = (dispatch.lr_awb_number || "").trim();
  if (mode === "by_hand") return handName || lr ? `By hand · ${handName || lr}` : "By hand";
  if (mode === "courier") return lr ? `Courier · ${lr}` : "Courier";
  return lr || "—";
}

function downloadDispatchDoc(doc: DispatchDocRef, fallbackName: string) {
  const b64 = (doc.content_base64 || "").trim();
  if (!b64 || typeof window === "undefined") return;
  const name = (doc.file_name || "").trim() || fallbackName;
  const a = document.createElement("a");
  a.href = `data:application/octet-stream;base64,${b64}`;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function dispatchDocEntries(dispatch: ScmVendorDispatch): {
  key: string;
  label: string;
  doc: DispatchDocRef;
}[] {
  const refs =
    dispatch.attachment_refs && !Array.isArray(dispatch.attachment_refs)
      ? dispatch.attachment_refs
      : {};
  const out: { key: string; label: string; doc: DispatchDocRef }[] = [];
  for (const [key, label] of [
    ["dc", "Delivery challan"],
    ["invoice", "Vendor invoice"],
    ["lr_awb", "LR / AWB"],
  ] as const) {
    const doc = asDispatchDoc(refs[key]);
    if (doc) out.push({ key, label, doc });
  }
  return out;
}

const STEPS: { id: string; label: string; stages: string[] }[] = [
  {
    id: "grn",
    label: "GRN",
    stages: [
      "awaiting_vendor_send",
      "awaiting_vendor_response",
      "vendor_accepted",
      "customer_notified",
      "vendor_dispatch_recorded",
      "grn_in_stock",
    ],
  },
  {
    id: "delivery",
    label: "Customer delivery",
    stages: ["customer_delivery_ready", "customer_dispatched", "delivered"],
  },
];

function stageIndex(stage: string | null | undefined): number {
  const s = stage || "vendor_dispatch_recorded";
  if (s === "delivered") return STEPS.length;
  if (s === "customer_dispatched" || s === "customer_delivery_ready") return 1;
  return 0;
}

type Props = {
  order: ProcOrder;
  /** @deprecated Kept optional for callers; correspondence UI is hidden. */
  isAdmin?: boolean;
  onSaved: () => void;
  canReopen?: boolean;
  reopenBusy?: boolean;
  onReopen?: () => void;
};

export function PoFulfillmentPanel({
  order,
  onSaved,
  canReopen = false,
  reopenBusy = false,
  onReopen,
}: Props) {
  const router = useRouter();
  const [state, setState] = useState<ScmFulfillmentState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [grnDrafts, setGrnDrafts] = useState<Record<string, GrnWaveDraft>>({});
  const [grnBusyId, setGrnBusyId] = useState<string | null>(null);
  const [receiptBatches, setReceiptBatches] = useState<ScmReceiptBatch[]>([]);
  const [grnPdfBusyKey, setGrnPdfBusyKey] = useState<string | null>(null);
  const [vendorLabel, setVendorLabel] = useState<string>("");
  const [poInventoryRows, setPoInventoryRows] = useState<ProcurementInventoryRow[]>([]);
  const [poInventoryLoading, setPoInventoryLoading] = useState(false);
  const [shipKind, setShipKind] = useState<OvfShipDocumentKind>("delivery_challan");
  const [inventorySelection, setInventorySelection] = useState<InventoryLineSelection>({});
  const [shipBusy, setShipBusy] = useState(false);
  const [invoiceAssigneesOpen, setInvoiceAssigneesOpen] = useState(false);
  const [reverseBatch, setReverseBatch] = useState<ScmReceiptBatch | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [deliveryDate, setDeliveryDate] = useState("");
  const [deliveryTime, setDeliveryTime] = useState("");
  const [instructions, setInstructions] = useState("");
  const [docTaxInvoice, setDocTaxInvoice] = useState(true);
  const [docDc, setDocDc] = useState(false);
  const [docEway, setDocEway] = useState(false);
  const [docPacking, setDocPacking] = useState(false);
  const [transporter, setTransporter] = useState("");
  const [custLr, setCustLr] = useState("");
  const [custInvoice, setCustInvoice] = useState("");
  const [custDc, setCustDc] = useState("");
  const [custEdd, setCustEdd] = useState("");
  const [podNote, setPodNote] = useState("");
  const [podFileName, setPodFileName] = useState<string | null>(null);
  const [podBase64, setPodBase64] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [row, batches] = await Promise.all([
        getScmOrderFulfillment(order.id),
        listOrderReceiptBatches(order.id).catch(() => [] as ScmReceiptBatch[]),
      ]);
      setState(row);
      setReceiptBatches(batches);
      setVendorLabel((row.vendor_name || "").trim());
      const meta = row.customer_delivery_meta || {};
      setDeliveryAddress(String(meta.delivery_address || ""));
      setContactName(String(meta.contact_name || ""));
      setContactPhone(String(meta.contact_phone || ""));
      setDeliveryDate(dateOnly(String(meta.delivery_date || "")));
      setDeliveryTime(String(meta.delivery_time || ""));
      setInstructions(String(meta.instructions || ""));
      setDocTaxInvoice(meta.doc_tax_invoice !== false);
      setDocDc(Boolean(meta.doc_delivery_challan));
      setDocEway(Boolean(meta.doc_eway));
      setDocPacking(Boolean(meta.doc_packing_list));
      setTransporter(String(meta.transporter_name || ""));
      setCustLr(String(meta.lr_awb || ""));
      setCustInvoice(String(meta.invoice_number || ""));
      setCustDc(String(meta.dc_number || ""));
      setCustEdd(dateOnly(String(meta.customer_edd || row.customer_promised_delivery_date || "")));
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to load fulfillment state",
      );
    } finally {
      setLoading(false);
    }
  }, [order.id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!order.vendor_id) return;
      try {
        const vendors = await listVendorOptions();
        if (cancelled) return;
        const match = vendors.find((v) => v.id === order.vendor_id);
        if (match?.label) setVendorLabel(match.label);
      } catch {
        /* keep fulfillment vendor_name */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [order.vendor_id]);

  useEffect(() => {
    void load();
  }, [load, order.fulfillment_stage, order.version]);

  const stage = state?.fulfillment_stage || order.fulfillment_stage || "vendor_dispatch_recorded";
  const activeIdx = stageIndex(stage);
  const rejected = stage === "vendor_rejected";
  const allWavesGrnDone =
    (state?.dispatches || []).length > 0 &&
    (state?.dispatches || []).every((d) => (d.grn_status || "").toLowerCase() === "done");
  const hasAnyWaveGrn = (state?.dispatches || []).some((d) => {
    const status = (d.grn_status || "").toLowerCase();
    return status === "done" || status === "partial" || Number(d.grn_received_qty ?? 0) > 0;
  });
  const inventoryShipLineOptions = useMemo(
    () => buildGrnPoInventoryShipLines(poInventoryRows, [order.id]),
    [poInventoryRows, order.id],
  );
  const hasSelectedInventoryShipLines = inventoryShipLineOptions.some(
    (line) =>
      inventorySelection[line.id]?.selected && (inventorySelection[line.id]?.qty ?? 0) > 0,
  );
  const inventoryUnitsInStock = inventoryShipLineOptions.reduce(
    (sum, line) => sum + (Number(line.warehouse_qty ?? line.max_qty) || 0),
    0,
  );

  useEffect(() => {
    if (!hasAnyWaveGrn) {
      setPoInventoryRows([]);
      return;
    }
    let cancelled = false;
    const cached = peekProcurementInventoryFromCache();
    if (cached && cached.length > 0) {
      setPoInventoryRows(cached);
      setPoInventoryLoading(false);
    } else {
      setPoInventoryLoading(true);
    }
    void listProcurementInventory({ orderId: order.id, onHandOnly: true })
      .then((rows) => {
        if (!cancelled) setPoInventoryRows(rows);
      })
      .catch(() => {
        if (!cancelled && !(cached && cached.length > 0)) setPoInventoryRows([]);
      })
      .finally(() => {
        if (!cancelled) setPoInventoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hasAnyWaveGrn, order.id, order.version, state?.dispatches]);

  useEffect(() => {
    if (!hasAnyWaveGrn) return;
    setInventorySelection((prev) => {
      const next: InventoryLineSelection = { ...prev };
      let changed = false;
      for (const line of inventoryShipLineOptions) {
        if (!next[line.id]) {
          next[line.id] = { selected: true, qty: line.max_qty };
          changed = true;
          continue;
        }
        const clampedQty = Math.min(next[line.id].qty, line.max_qty);
        if (clampedQty !== next[line.id].qty) {
          next[line.id] = { ...next[line.id], qty: clampedQty };
          changed = true;
        }
      }
      for (const id of Object.keys(next)) {
        if (!inventoryShipLineOptions.some((line) => line.id === id)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [hasAnyWaveGrn, inventoryShipLineOptions]);

  function continueBillingOrDc() {
    if (!hasSelectedInventoryShipLines || shipBusy) return;
    setError(null);
    setNotice(null);
    if (shipKind === "billing") {
      setInvoiceAssigneesOpen(true);
      return;
    }
    void runBillingOrDc();
  }

  async function runBillingOrDc(assigneeUserIds?: string[]) {
    if (!hasSelectedInventoryShipLines || shipBusy) return;
    setShipBusy(true);
    setError(null);
    setNotice(null);
    try {
      const selectedLines = inventoryShipLineOptions
        .filter(
          (line) =>
            inventorySelection[line.id]?.selected &&
            (inventorySelection[line.id]?.qty ?? 0) > 0,
        )
        .map((line) => {
          const qty = Math.min(inventorySelection[line.id].qty, line.max_qty);
          const unitIds = (line.stock_unit_ids || []).slice(0, Math.max(1, Math.ceil(qty)));
          return {
            id: line.id,
            source: line.source,
            product_name: line.product_name,
            qty,
            stock_unit_id: unitIds[0] || line.stock_unit_id,
            stock_unit_ids: unitIds,
            serial_number: null as string | null,
            grn_number: line.grn_number,
            unit_cost: line.unit_cost,
          };
        });
      const stockUnitIds = [
        ...new Set(selectedLines.flatMap((line) => line.stock_unit_ids || []).filter(Boolean)),
      ];
      if (shipKind === "billing" && stockUnitIds.length > 0) {
        await consumeProcurementInventoryUnits(stockUnitIds, order.company_id || null);
      }

      const itemsSummary = selectedLines
        .map((line) => {
          const qty = Number.isInteger(line.qty)
            ? String(line.qty)
            : String(Math.round(line.qty * 1e6) / 1e6);
          return `${line.product_name} (${qty})`;
        })
        .join(", ")
        .slice(0, 500);
      const grnNumbers = [
        ...new Set(
          selectedLines.map((line) => (line.grn_number || "").trim()).filter(Boolean),
        ),
      ];
      const batchKey = poGrnStockSourceKey(order.id, crypto.randomUUID());
      const pendingPayload = {
        orderId: order.id,
        batchKey,
        grnNumber: grnNumbers.join(", ") || "-",
        purchaseOrderNumber:
          order.company_po_number?.trim() || order.document_number?.trim() || "",
        vendorName: (vendorLabel || state?.vendor_name || "").trim(),
        customerName: (order.customer_name || "").trim(),
        itemsSummary: itemsSummary || "-",
        kind: shipKind,
        source: "po_grn_stock" as const,
        stockUnitIds,
      };
      if (shipKind === "billing") {
        upsertBillingQueueForOrder(pendingPayload);
      } else {
        addPendingGrnChallan(pendingPayload);
        try {
          await upsertScmDeliveryChallan({
            batch_key: batchKey,
            kind: "delivery_challan",
            status: "pending",
            source: "po_grn_stock",
            order_id: order.id,
            purchase_order_number: pendingPayload.purchaseOrderNumber,
            vendor_name: pendingPayload.vendorName,
            customer_name: pendingPayload.customerName,
            items_summary: pendingPayload.itemsSummary,
            grn_number: pendingPayload.grnNumber,
            stock_unit_ids: stockUnitIds,
            consume_units: false,
            company_id: order.company_id || null,
          });
        } catch {
          /* list still has this browser’s local queue if the API is down */
        }
      }

      const shipSelection = {
        order_id: order.id,
        lines: selectedLines,
      };
      setPoGrnStockShipSelection(shipSelection);
      setPoGrnPendingShipSelection(batchKey, shipSelection);

      if (shipKind === "billing") {
        // One My Jobs invoice task for this selection — not one task per GRN wave.
        const selectedUnitIdSet = new Set(stockUnitIds.map(String));
        const selectedInventory = poInventoryRows.filter(
          (row) => row.stock_unit_id && selectedUnitIdSet.has(String(row.stock_unit_id)),
        );
        let anchorBatchId =
          selectedInventory
            .map((row) => (row.receipt_batch_id || "").trim())
            .find(Boolean) || "";
        if (!anchorBatchId && grnNumbers.length > 0) {
          const grnSet = new Set(grnNumbers);
          anchorBatchId =
            receiptBatches
              .filter((batch) => grnSet.has(String(batch.grn_number || "").trim()))
              .map((batch) => String(batch.id || "").trim())
              .find(Boolean) || "";
        }
        if (!anchorBatchId) {
          anchorBatchId =
            receiptBatches
              .map((batch) => String(batch.id || "").trim())
              .find(Boolean) || "";
        }

        const selectionQty = selectedLines.reduce(
          (sum, line) => sum + (Number(line.qty) || 0),
          0,
        );
        const selectionAmount = selectedLines.reduce((sum, line) => {
          const qty = Number(line.qty) || 0;
          const unit = Number(line.unit_cost) || 0;
          return sum + qty * unit;
        }, 0);
        const selectionGrnLabel = [
          ...new Set(
            selectedInventory
              .map((row) => (row.grn_number || "").trim())
              .filter(Boolean)
              .concat(grnNumbers),
          ),
        ].join(", ");

        let invoiceNotifyError: string | null = null;
        if (!anchorBatchId) {
          invoiceNotifyError = "No GRN receipt batch found to start invoice generation.";
        } else if (!assigneeUserIds?.length) {
          invoiceNotifyError = "Select at least one Invoice generation user.";
        } else {
          try {
            await createInvoiceGenerationTasks({
              order_id: order.id,
              receipt_batch_id: anchorBatchId,
              items_summary: itemsSummary,
              vendor_name: vendorLabel || state?.vendor_name || "",
              customer_name: order.customer_name || "",
              grn_number: selectionGrnLabel,
              billing_quantity: selectionQty,
              billing_amount: Math.round(selectionAmount * 100) / 100,
              assignee_user_ids: assigneeUserIds,
            });
          } catch (notifyErr) {
            invoiceNotifyError =
              notifyErr instanceof ApiClientError
                ? [notifyErr.message, ...notifyErr.errors].filter(Boolean).join(" - ")
                : notifyErr instanceof Error && notifyErr.message.trim()
                  ? notifyErr.message
                  : "Could not notify Accounts";
          }
        }
        try {
          sessionStorage.setItem(
            "erp.procurement.accounts-invoice-notified",
            invoiceNotifyError
              ? `Billing queued, but Accounts was not notified: ${invoiceNotifyError}`
              : "Selected Accounts users were notified to fill invoice details in My Jobs.",
          );
        } catch {
          /* ignore */
        }
        if (invoiceNotifyError) {
          setError(`Billing queued, but Accounts was not notified: ${invoiceNotifyError}`);
        }
      }

      // Refresh local stock so picker hides consumed units if user navigates back.
      const rows = await listProcurementInventory({
        orderId: order.id,
        onHandOnly: true,
        force: true,
      }).catch(() => [] as ProcurementInventoryRow[]);
      setPoInventoryRows(rows);

      if (shipKind === "billing") {
        // Invoice job already sent to My Jobs — land on Delivery → Billing.
        router.push("/procurement/delivery-challan?tab=billing");
        return;
      }

      router.push(
        poGrnStockChallanHref(
          order.id,
          shipKind,
          "/procurement/delivery-challan",
          order.source_document_id || null,
          batchKey,
        ),
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to continue to billing / delivery challan",
      );
      setShipBusy(false);
    }
  }

  async function recordWaveGrn(dispatch: ScmVendorDispatch) {
    const draft = grnDrafts[dispatch.id] || draftFromDispatch(dispatch);
    const lines: {
      order_line_id: string;
      receive_qty: number;
      splits: {
        order_line_id: string;
        quantity: number;
        invoice_number?: string | null;
        dc_number?: string | null;
        attachment_refs?: Record<string, unknown> | null;
      }[];
    }[] = [];
    for (const dln of dispatch.lines || []) {
      const rem = Math.max(0, Number(dln.grn_remaining_qty ?? 0));
      if (!(rem > 1e-9)) continue;
      const splitRows = draft.splits[dln.order_line_id] || [];
      const splits = splitRows
        .map((row) => {
          const qty = Math.min(Math.max(0, Number(row.qty || 0)), rem);
          return {
            order_line_id: dln.order_line_id,
            quantity: qty,
            invoice_number: row.invoiceNumber.trim() || null,
            dc_number: row.dcNumber.trim() || null,
            attachment_refs: {
              ...((row.invoiceDocs || []).filter((doc) => doc.content_base64).length > 0
                ? { invoice: row.invoiceDocs.filter((doc) => doc.content_base64) }
                : {}),
              ...((row.dcDocs || []).filter((doc) => doc.content_base64).length > 0
                ? { dc: row.dcDocs.filter((doc) => doc.content_base64) }
                : {}),
            },
          };
        })
        .filter((row) => row.quantity > 0);
      const receiveQty = splits.reduce((sum, row) => sum + row.quantity, 0);
      if (!(receiveQty > 1e-9)) continue;
      if (receiveQty > rem + 1e-6) {
        setError(`Split qty cannot exceed remaining GRN qty (${rem}) on a line`);
        return;
      }
      if (splits.some((row) => !row.invoice_number)) {
        setError("Enter an invoice number on every quantity split before recording GRN");
        return;
      }
      lines.push({
        order_line_id: dln.order_line_id,
        receive_qty: receiveQty,
        splits: splits.map((row) => ({
          ...row,
          attachment_refs:
            row.attachment_refs && Object.keys(row.attachment_refs).length
              ? row.attachment_refs
              : null,
        })),
      });
    }
    if (!lines.length) {
      setError("Nothing left to GRN on this dispatch wave");
      return;
    }
    setGrnBusyId(dispatch.id);
    setError(null);
    setNotice(null);
    try {
      const carrierRef =
        draft.carrier === "by_hand"
          ? draft.handName.trim()
          : draft.carrier === "courier"
            ? draft.lrAwb.trim()
            : "";
      const attachmentRefs = {
        ...(draft.carrier ? { delivery_mode: draft.carrier } : {}),
        ...(draft.carrier === "by_hand" && draft.handName.trim()
          ? { hand_name: draft.handName.trim() }
          : {}),
        ...(draft.carrier === "courier" && draft.lrDoc ? { lr_awb: draft.lrDoc } : {}),
      };
      await recordScmDispatchGrn(order.id, dispatch.id, {
        ...(draft.dispatchDate ? { dispatch_date: draft.dispatchDate } : {}),
        ...(carrierRef ? { lr_awb_number: carrierRef } : {}),
        ...(Object.keys(attachmentRefs).length ? { attachment_refs: attachmentRefs } : {}),
        lines,
      });
      setGrnDrafts((prev) => {
        const next = { ...prev };
        delete next[dispatch.id];
        return next;
      });
      await load();
      const rows = await listProcurementInventory({
        orderId: order.id,
        onHandOnly: true,
        force: true,
      }).catch(() => [] as ProcurementInventoryRow[]);
      setPoInventoryRows(rows);
      onSaved();
      setNotice(
        `GRN recorded for dispatch wave #${dispatch.sequence} — units added to inventory.`,
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to record GRN for this dispatch wave",
      );
    } finally {
      setGrnBusyId(null);
    }
  }

  async function confirmReverseGrn() {
    if (!reverseBatch?.id || !reverseReason.trim()) return;
    setReversing(true);
    setReverseError(null);
    setError(null);
    setNotice(null);
    try {
      await reverseReceiptBatch(reverseBatch.id, reverseReason.trim());
      setReverseBatch(null);
      setReverseReason("");
      setNotice(
        `GRN ${reverseBatch.grn_number} reversed. Stock from that GRN has been deducted. You can record GRN again.`,
      );
      await load();
      onSaved();
    } catch (err) {
      setReverseError(
        err instanceof ApiClientError ? err.message : "Failed to reverse GRN",
      );
    } finally {
      setReversing(false);
    }
  }

  const poProcessStatus = useMemo(() => {
    if (rejected) return null;
    return resolvePoLifecycleStatus({
      status: order.status,
      scm_approval_stage: order.scm_approval_stage,
      fulfillment_stage: stage,
      vendor_response_status: order.vendor_response_status,
      po_sent_to_vendor_at: order.po_sent_to_vendor_at,
      grn_status: deriveGrnStatus(order),
    });
  }, [
    rejected,
    order.status,
    order.scm_approval_stage,
    order.vendor_response_status,
    order.po_sent_to_vendor_at,
    order.lines,
    stage,
  ]);

  const statusBadge = useMemo(() => {
    if (rejected) {
      return (
        <Badge className="rounded-full border-transparent bg-red-100 px-2.5 py-0.5 text-[11px] font-semibold text-red-800">
          Vendor rejected
        </Badge>
      );
    }
    if (poProcessStatus) {
      return (
        <Badge
          variant="outline"
          className={cn(
            "rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
            poLifecycleBadgeClass(poProcessStatus),
          )}
          title="PO process status (Open / Partial / Close by GRN)"
        >
          {poProcessStatus}
        </Badge>
      );
    }
    return (
      <Badge className="rounded-full border-transparent bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold text-sky-900">
        {STEPS[Math.min(activeIdx, STEPS.length - 1)]?.label || "Fulfillment"}
      </Badge>
    );
  }, [activeIdx, rejected, poProcessStatus]);

  function patchGrnDraft(dispatchId: string, patch: (prev: GrnWaveDraft) => GrnWaveDraft) {
    setGrnDrafts((prev) => {
      const current =
        prev[dispatchId] ||
        draftFromDispatch(
          (state?.dispatches || []).find((d) => d.id === dispatchId) || {
            id: dispatchId,
            order_header_id: order.id,
            sequence: 0,
            status: "recorded",
            lines: [],
          },
        );
      return { ...prev, [dispatchId]: patch(current) };
    });
  }

  async function runAction(label: string, fn: () => Promise<ScmFulfillmentState>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const row = await fn();
      setState(row);
      setNotice(label);
      onSaved();
      return row;
    } catch (err) {
      setError(formatApiError(err, label));
      return null;
    } finally {
      setBusy(false);
    }
  }

  function readFilesAsDocs(
    files: FileList | File[] | null,
    onReady: (docs: GrnFileDoc[]) => void,
  ) {
    const list = files ? Array.from(files) : [];
    if (list.length === 0) {
      onReady([]);
      return;
    }
    let pending = list.length;
    const out: GrnFileDoc[] = [];
    for (const file of list) {
      readFileAsDoc(file, (doc) => {
        if (doc) out.push(doc);
        pending -= 1;
        if (pending <= 0) onReady(out);
      });
    }
  }

  const MAX_GRN_DOCS = 10;

  function appendSplitFiles(
    dispatchId: string,
    lineId: string,
    splitIdx: number,
    kind: "invoiceDocs" | "dcDocs",
    files: File[],
    fallbackRows: GrnSplitDraft[],
  ) {
    if (files.length === 0) return;
    const placeholders: GrnFileDoc[] = files.map((file) => ({
      file_name: file.name,
      content_base64: "",
    }));
    patchGrnDraft(dispatchId, (prev) => {
      const rows = prev.splits[lineId]?.length ? prev.splits[lineId] : fallbackRows;
      return {
        ...prev,
        splits: {
          ...prev.splits,
          [lineId]: rows.map((row, idx) =>
            idx === splitIdx
              ? {
                  ...row,
                  [kind]: [...(row[kind] || []), ...placeholders].slice(0, MAX_GRN_DOCS),
                }
              : row,
          ),
        },
      };
    });
    readFilesAsDocs(files, (docs) => {
      if (docs.length === 0) return;
      patchGrnDraft(dispatchId, (prev) => {
        const rows = prev.splits[lineId]?.length ? prev.splits[lineId] : fallbackRows;
        return {
          ...prev,
          splits: {
            ...prev.splits,
            [lineId]: rows.map((row, idx) => {
              if (idx !== splitIdx) return row;
              const filled = [...(row[kind] || [])];
              for (const doc of docs) {
                const emptyIdx = filled.findIndex(
                  (item) => item.file_name === doc.file_name && !item.content_base64,
                );
                if (emptyIdx >= 0) filled[emptyIdx] = doc;
              }
              return { ...row, [kind]: filled };
            }),
          },
        };
      });
    });
  }

  function readFileAsDoc(
    file: File | null,
    onReady: (doc: { file_name: string; content_base64: string } | null) => void,
  ) {
    if (!file) {
      onReady(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      const b64 = comma >= 0 ? result.slice(comma + 1) : result;
      if (!b64) {
        onReady(null);
        return;
      }
      onReady({ file_name: file.name, content_base64: b64 });
    };
    reader.onerror = () => onReady(null);
    reader.readAsDataURL(file);
  }

  function onPodFile(file: File | null) {
    if (!file) {
      setPodFileName(null);
      setPodBase64(null);
      return;
    }
    readFileAsDoc(file, (doc) => {
      setPodFileName(doc?.file_name ?? null);
      setPodBase64(doc?.content_base64 ?? null);
    });
  }

  function remainingSplitCap(
    splits: Array<{ qty: string }>,
    splitIdx: number,
    rem: number,
  ): number {
    const others = splits.reduce(
      (sum, row, idx) => (idx === splitIdx ? sum : sum + (Number(row.qty) || 0)),
      0,
    );
    return Math.max(0, rem - others);
  }

  function clampReceivedQty(raw: string, maxQty: number): string {
    if (raw.trim() === "") return "";
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return "0";
    if (n > maxQty) return String(maxQty);
    return raw;
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-[0_1px_3px_0_rgba(0,0,0,0.03)]">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 bg-muted/30 px-4 py-3.5 sm:px-5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Truck className="size-4" strokeWidth={1.75} aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground sm:text-base">
              Fulfillment
            </h2>
            <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-muted-foreground">
              Record GRN into stock, then customer delivery and POD.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canReopen && onReopen ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={reopenBusy || busy}
              onClick={onReopen}
            >
              Reopen PO
            </Button>
          ) : null}
          {statusBadge}
        </div>
      </header>

      <div className="space-y-4 p-4 sm:p-5">
        {error ? (
          <p
            role="alert"
            className="flex items-center gap-1.5 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive"
          >
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden /> {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"
          >
            <MailCheck className="size-3.5 shrink-0" aria-hidden /> {notice}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {poProcessStatus ? (
            <Badge
              variant="outline"
              className={cn(
                "rounded-full px-2.5 py-1 text-[11px] font-semibold",
                poLifecycleBadgeClass(poProcessStatus),
              )}
              title="Pending Approval → Open → Partial → Close (by GRN)"
            >
              Status: {poProcessStatus}
            </Badge>
          ) : null}
          <ol className="flex flex-wrap gap-2">
            {STEPS.map((step, idx) => {
              const done = !rejected && activeIdx > idx;
              const current = !rejected && activeIdx === idx;
              const failed = rejected && idx === 0;
              const customerDeliveryLabel = dateOnly(
                String(state?.customer_delivery_meta?.delivery_date || ""),
              );
              const stepDetail =
                step.id === "delivery" && customerDeliveryLabel
                  ? displayDate(customerDeliveryLabel)
                  : null;
              return (
                <li
                  key={step.id}
                  title={stepDetail ? `${step.label}: ${stepDetail}` : step.label}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors duration-200 ${failed
                    ? "border-red-200 bg-red-50 text-red-800"
                    : done
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : current
                        ? "border-sky-200 bg-sky-50 text-sky-900"
                        : "border-border/70 bg-muted/30 text-muted-foreground"
                    }`}
                >
                  {failed ? (
                    <XCircle className="size-3.5" aria-hidden />
                  ) : done ? (
                    <CheckCircle2 className="size-3.5" aria-hidden />
                  ) : current ? (
                    <Package className="size-3.5" aria-hidden />
                  ) : (
                    <Circle className="size-3.5" aria-hidden />
                  )}
                  <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1">
                    <span>{step.label}</span>
                    {stepDetail ? (
                      <span className="tabular-nums font-semibold opacity-90">
                        · {stepDetail}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        {dateOnly(String(state?.customer_delivery_meta?.delivery_date || "")) ? (
          <dl className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border border-border/60 bg-muted/15 px-3 py-2.5">
              <dt className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                Customer delivery
              </dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                {displayDate(
                  String(state?.customer_delivery_meta?.delivery_date || ""),
                )}
              </dd>
            </div>
          </dl>
        ) : null}

        {loading && !state ? (
          <p className="text-xs text-muted-foreground">Loading fulfillment…</p>
        ) : null}

        {/* Vendor response was removed; keep a banner only if an older PO was rejected. */}

        {rejected ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-900 sm:p-4">
            <p className="font-semibold">PO got rejected</p>
            <p className="mt-1 whitespace-pre-wrap">
              {state?.vendor_response_remark || "No remarks recorded."}
            </p>
          </div>
        ) : null}

        {/* Always keep dispatch/GRN history visible once waves exist */}
        {(state?.dispatches || []).length > 0 ? (
          <div className="rounded-xl border border-border/70 bg-muted/10 p-3.5 text-xs sm:p-4">
            <h3 className="text-xs font-semibold text-foreground">GRN history</h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Record GRN into stock for each wave, then download the GRN PDF when ready.
            </p>
            <ul className="mt-3 space-y-3">
              {(state?.dispatches || []).map((d) => {
                const docs = dispatchDocEntries(d);
                const waveQty =
                  Number(d.grn_dispatch_qty ?? 0) ||
                  d.lines.reduce((sum, ln) => sum + Number(ln.dispatch_qty || 0), 0);
                const grnQty = Number(d.grn_received_qty ?? 0);
                const grnStatus = (d.grn_status || "pending").toLowerCase();
                const grnDone = grnStatus === "done";
                const grnPartial = grnStatus === "partial";
                const activeBatches = receiptBatches.filter(
                  (b) =>
                    !(b.reversed || (b.reversal_status || "").toLowerCase() === "reversed"),
                );
                const byDispatchId = activeBatches.filter(
                  (b) => String(b.vendor_dispatch_id || "") === String(d.id),
                );
                const grnSet = new Set(
                  (d.grn_numbers || []).map((n) => String(n || "").trim()).filter(Boolean),
                );
                const byGrnNumber =
                  byDispatchId.length === 0 && grnSet.size > 0
                    ? activeBatches.filter((b) => grnSet.has(String(b.grn_number || "").trim()))
                    : [];
                const waveBatches = byDispatchId.length > 0 ? byDispatchId : byGrnNumber;
                const waveDraft = grnDrafts[d.id] || draftFromDispatch(d);
                const lineName = (lineId: string) =>
                  (state?.lines || []).find((ln) => ln.order_line_id === lineId)
                    ?.product_name ||
                  (state?.lines || []).find((ln) => ln.order_line_id === lineId)
                    ?.product_code ||
                  lineId;
                return (
                  <li
                    key={d.id}
                    className="rounded-lg border border-border/60 bg-background px-3 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-foreground">
                          Dispatch wave #{d.sequence}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          Dispatched {displayDate(d.dispatch_date)}
                        </p>
                      </div>
                      <Badge
                        className={`rounded-full border-transparent px-2.5 py-0.5 text-[10px] font-semibold ${grnDone
                          ? "bg-emerald-100 text-emerald-800"
                          : grnPartial
                            ? "bg-amber-100 text-amber-900"
                            : "bg-slate-100 text-slate-700"
                          }`}
                      >
                        {grnDone ? "GRN done" : grnPartial ? "GRN partial" : "GRN pending"}
                      </Badge>
                    </div>

                    <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      <div className="rounded-md border border-border/50 bg-muted/20 px-2.5 py-2">
                        <dt className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                          Delivery
                        </dt>
                        <dd className="mt-0.5 text-[13px] font-semibold text-foreground">
                          {dispatchDeliverySummary(d)}
                        </dd>
                      </div>
                      <div className="rounded-md border border-border/50 bg-muted/20 px-2.5 py-2">
                        <dt className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                          Dispatch date
                        </dt>
                        <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-foreground">
                          {displayDate(d.dispatch_date)}
                        </dd>
                      </div>
                      <div className="rounded-md border border-border/50 bg-muted/20 px-2.5 py-2">
                        <dt className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                          Received into stock
                        </dt>
                        <dd className="mt-0.5 text-[13px] font-semibold tabular-nums text-foreground">
                          {grnQty} / {waveQty}
                        </dd>
                      </div>
                    </dl>

                    {docs.length > 0 ? (
                      <div className="mt-3">
                        <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                          Vendor documents
                        </p>
                        <div className="mt-1.5 flex flex-wrap gap-2">
                          {docs.map(({ key, label, doc }) => (
                            <button
                              key={`${d.id}-${key}`}
                              type="button"
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors duration-200 hover:bg-muted/50"
                              onClick={() =>
                                downloadDispatchDoc(
                                  doc,
                                  `${label}_wave_${d.sequence}.pdf`,
                                )
                              }
                              title={doc.file_name || label}
                            >
                              <FileText className="size-3.5 shrink-0" aria-hidden />
                              <span>{label}</span>
                              {doc.file_name ? (
                                <span className="max-w-[12rem] truncate text-muted-foreground">
                                  {doc.file_name}
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <div className="mt-3">
                      <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                        GRN copies
                      </p>
                      {waveBatches.length > 0 ? (
                        <ul className="mt-1.5 space-y-1.5">
                          {waveBatches.map((batch) => {
                            const busyKey = `${d.id}:${batch.id || batch.sequence}`;
                            return (
                              <li
                                key={busyKey}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/15 px-2.5 py-2"
                              >
                                <div className="min-w-0">
                                  <p className="text-[12px] font-semibold tabular-nums text-foreground">
                                    {batch.grn_number}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground">
                                    {displayDate(batch.receipt_at)}
                                    {(batch.lines || []).length
                                      ? ` · ${(batch.lines || []).reduce((s, ln) => s + Number(ln.quantity || 0), 0)} qty`
                                      : ""}
                                  </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={grnPdfBusyKey === busyKey || reversing}
                                    className="h-8 cursor-pointer transition-colors duration-200"
                                    onClick={() => {
                                      setGrnPdfBusyKey(busyKey);
                                      setError(null);
                                      void downloadBatchGrnPdf(batch, {
                                        poNumber:
                                          order.company_po_number?.trim() ||
                                          order.document_number,
                                        documentDate:
                                          batch.receipt_at ||
                                          order.document_date ||
                                          new Date().toISOString(),
                                        vendorName: vendorLabel || state?.vendor_name || undefined,
                                        vendorAddressLines: [],
                                        entityCode: order.entity_code,
                                        billingAddress: order.billing_address,
                                      })
                                        .catch((err) =>
                                          setError(
                                            err instanceof Error
                                              ? err.message
                                              : "Failed to download GRN PDF",
                                          ),
                                        )
                                        .finally(() => setGrnPdfBusyKey(null));
                                    }}
                                  >
                                    <FileDown className="mr-1.5 size-3.5" aria-hidden />
                                    {grnPdfBusyKey === busyKey
                                      ? "Preparing…"
                                      : "Download GRN PDF"}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={!batch.id || reversing || busy}
                                    className="h-8 cursor-pointer border-destructive/30 text-destructive transition-colors duration-200 hover:bg-destructive/10"
                                    onClick={() => {
                                      setReverseError(null);
                                      setReverseReason("");
                                      setReverseBatch(batch);
                                    }}
                                  >
                                    <Undo2 className="mr-1.5 size-3.5" aria-hidden />
                                    Reverse GRN
                                  </Button>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (d.grn_numbers || []).length > 0 ? (
                        <p className="mt-1.5 text-[12px] tabular-nums text-foreground">
                          {(d.grn_numbers || []).join(", ")}
                        </p>
                      ) : (
                        <p className="mt-1.5 text-[11px] text-muted-foreground">
                          No GRN recorded for this wave yet.
                        </p>
                      )}
                    </div>

                    {(d.document_splits || []).length > 0 ? (
                      <div className="mt-3 overflow-x-auto rounded-lg border border-border/60">
                        <p className="bg-muted/40 px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                          Invoice / DC splits
                        </p>
                        <table className="min-w-full text-left text-[12px]">
                          <thead className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                            <tr>
                              <th className="px-3 py-1.5">Product</th>
                              <th className="px-3 py-1.5 text-right">Qty</th>
                              <th className="px-3 py-1.5">Invoice</th>
                              <th className="px-3 py-1.5">DC</th>
                              <th className="px-3 py-1.5">Docs</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(d.document_splits || []).map((split) => (
                              <tr key={split.id} className="border-t border-border/50">
                                <td className="px-3 py-1.5">
                                  {split.product_name || lineName(split.order_line_id)}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">
                                  {split.quantity}
                                </td>
                                <td className="px-3 py-1.5 tabular-nums">
                                  {split.invoice_number || "—"}
                                </td>
                                <td className="px-3 py-1.5 tabular-nums">
                                  {split.dc_number || "—"}
                                </td>
                                <td className="px-3 py-1.5 text-[11px] text-muted-foreground">
                                  {[
                                    ...(split.invoice_file_names?.length
                                      ? split.invoice_file_names
                                      : split.invoice_file_name
                                        ? [split.invoice_file_name]
                                        : []),
                                    ...(split.dc_file_names?.length
                                      ? split.dc_file_names
                                      : split.dc_file_name
                                        ? [split.dc_file_name]
                                        : []),
                                  ].join(", ") || "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}

                    {!grnDone ? (
                      <div className="mt-3 space-y-3 rounded-lg border border-border/60 bg-muted/10 p-3">
                        <p className="text-[11px] font-semibold text-foreground">
                          Record GRN — invoice / DC per quantity
                        </p>
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          <label className="space-y-1.5">
                            <span className="text-[11px] font-medium text-muted-foreground uppercase">
                              Delivery
                            </span>
                            <select
                              value={waveDraft.carrier}
                              disabled={busy || grnBusyId !== null}
                              aria-label="Delivery by hand or courier"
                              onChange={(e) => {
                                const next = e.target.value as DispatchCarrierMode;
                                patchGrnDraft(d.id, (prev) => ({
                                  ...prev,
                                  carrier:
                                    next === "by_hand" || next === "courier" ? next : "",
                                  lrAwb: next === "courier" ? prev.lrAwb : "",
                                  lrDoc: next === "courier" ? prev.lrDoc : null,
                                  handName: next === "by_hand" ? prev.handName : "",
                                }));
                              }}
                              className="h-9 w-full cursor-pointer rounded-md border border-input bg-background px-2.5 text-[13px] text-foreground transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <option value="">Select…</option>
                              <option value="by_hand">By hand</option>
                              <option value="courier">Courier</option>
                            </select>
                          </label>
                          {waveDraft.carrier === "by_hand" ? (
                            <label className="space-y-1.5">
                              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                                Name
                              </span>
                              <Input
                                value={waveDraft.handName}
                                disabled={busy || grnBusyId !== null}
                                onChange={(e) =>
                                  patchGrnDraft(d.id, (prev) => ({
                                    ...prev,
                                    handName: e.target.value,
                                  }))
                                }
                                className="h-9 text-[13px]"
                              />
                            </label>
                          ) : null}
                          {waveDraft.carrier === "courier" ? (
                            <>
                              <label className="space-y-1.5">
                                <span className="text-[11px] font-medium text-muted-foreground uppercase">
                                  AWB / LR
                                </span>
                                <Input
                                  value={waveDraft.lrAwb}
                                  disabled={busy || grnBusyId !== null}
                                  onChange={(e) =>
                                    patchGrnDraft(d.id, (prev) => ({
                                      ...prev,
                                      lrAwb: e.target.value,
                                    }))
                                  }
                                  className="h-9 text-[13px]"
                                />
                              </label>
                              <label className="space-y-1.5">
                                <span className="text-[11px] font-medium text-muted-foreground uppercase">
                                  AWB / LR document
                                </span>
                                <Input
                                  type="file"
                                  accept=".pdf,image/*"
                                  disabled={busy || grnBusyId !== null}
                                  className="h-9 cursor-pointer text-[12px]"
                                  onChange={(e) =>
                                    readFileAsDoc(e.target.files?.[0] || null, (doc) =>
                                      patchGrnDraft(d.id, (prev) => ({
                                        ...prev,
                                        lrDoc: doc,
                                      })),
                                    )
                                  }
                                />
                              </label>
                            </>
                          ) : null}
                          <label className="space-y-1.5">
                            <span className="text-[11px] font-medium text-muted-foreground uppercase">
                              Dispatch date
                            </span>
                            <Input
                              type="date"
                              value={waveDraft.dispatchDate}
                              disabled={busy || grnBusyId !== null}
                              onChange={(e) =>
                                patchGrnDraft(d.id, (prev) => ({
                                  ...prev,
                                  dispatchDate: e.target.value,
                                }))
                              }
                              className="h-9 cursor-pointer text-[13px]"
                            />
                          </label>
                        </div>
                        {(d.lines || []).map((dln) => {
                          const rem = Math.max(0, Number(dln.grn_remaining_qty ?? 0));
                          if (!(rem > 1e-9)) return null;
                          const splits = waveDraft.splits[dln.order_line_id] || [
                            emptyGrnSplit(rem, `${d.id}:${dln.order_line_id}:0`),
                          ];
                          const splitSum = splits.reduce(
                            (sum, row) => sum + (Number(row.qty) || 0),
                            0,
                          );
                          return (
                            <div
                              key={dln.id}
                              className="space-y-2 rounded-md border border-border/50 bg-background p-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-[12px] font-semibold text-foreground">
                                  {lineName(dln.order_line_id)}
                                  <span className="ml-2 font-normal text-muted-foreground">
                                    Remaining {rem} · split total {splitSum}
                                  </span>
                                </p>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy || grnBusyId !== null}
                                  className="h-7 cursor-pointer gap-1 px-2 text-[11px] transition-colors duration-200"
                                  onClick={() =>
                                    patchGrnDraft(d.id, (prev) => ({
                                      ...prev,
                                      splits: {
                                        ...prev.splits,
                                        [dln.order_line_id]: [
                                          ...(prev.splits[dln.order_line_id] || splits),
                                          emptyGrnSplit(
                                            0,
                                            `${d.id}:${dln.order_line_id}:${Date.now()}`,
                                          ),
                                        ],
                                      },
                                    }))
                                  }
                                >
                                  <Plus className="size-3.5" aria-hidden />
                                  Add invoice split
                                </Button>
                              </div>
                              {splits.map((split, splitIdx) => {
                                const qtyCap = remainingSplitCap(splits, splitIdx, rem);
                                return (
                                <div
                                  key={split.key}
                                  className="space-y-2 rounded-md border border-border/40 p-2.5"
                                >
                                  <div className="flex flex-wrap items-end justify-between gap-2">
                                  <label className="space-y-1">
                                    <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                      Qty
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="outline"
                                        disabled={busy || grnBusyId !== null}
                                        className="size-8 cursor-pointer"
                                        aria-label="Decrease quantity"
                                        onClick={() =>
                                          patchGrnDraft(d.id, (prev) => {
                                            const rows =
                                              prev.splits[dln.order_line_id] || splits;
                                            return {
                                              ...prev,
                                              splits: {
                                                ...prev.splits,
                                                [dln.order_line_id]: rows.map((row, idx) =>
                                                  idx === splitIdx
                                                    ? {
                                                        ...row,
                                                        qty: String(
                                                          Math.max(0, Number(row.qty || 0) - 1),
                                                        ),
                                                      }
                                                    : row,
                                                ),
                                              },
                                            };
                                          })
                                        }
                                      >
                                        <Minus className="size-3.5" aria-hidden />
                                      </Button>
                                      <Input
                                        type="number"
                                        min={0}
                                        max={qtyCap}
                                        step="1"
                                        value={split.qty}
                                        disabled={busy || grnBusyId !== null}
                                        onChange={(e) =>
                                          patchGrnDraft(d.id, (prev) => {
                                            const rows =
                                              prev.splits[dln.order_line_id] || splits;
                                            const cap = remainingSplitCap(rows, splitIdx, rem);
                                            return {
                                              ...prev,
                                              splits: {
                                                ...prev.splits,
                                                [dln.order_line_id]: rows.map((row, idx) =>
                                                  idx === splitIdx
                                                    ? {
                                                        ...row,
                                                        qty: clampReceivedQty(
                                                          e.target.value,
                                                          cap,
                                                        ),
                                                      }
                                                    : row,
                                                ),
                                              },
                                            };
                                          })
                                        }
                                        className="h-8 text-right text-[12px]"
                                      />
                                      <Button
                                        type="button"
                                        size="icon"
                                        variant="outline"
                                        disabled={
                                          busy ||
                                          grnBusyId !== null ||
                                          Number(split.qty || 0) >= qtyCap
                                        }
                                        className="size-8 cursor-pointer"
                                        aria-label="Increase quantity"
                                        onClick={() =>
                                          patchGrnDraft(d.id, (prev) => {
                                            const rows =
                                              prev.splits[dln.order_line_id] || splits;
                                            const cap = remainingSplitCap(rows, splitIdx, rem);
                                            return {
                                              ...prev,
                                              splits: {
                                                ...prev.splits,
                                                [dln.order_line_id]: rows.map((row, idx) =>
                                                  idx === splitIdx
                                                    ? {
                                                        ...row,
                                                        qty: clampReceivedQty(
                                                          String(Number(row.qty || 0) + 1),
                                                          cap,
                                                        ),
                                                      }
                                                    : row,
                                                ),
                                              },
                                            };
                                          })
                                        }
                                      >
                                        <Plus className="size-3.5" aria-hidden />
                                      </Button>
                                    </div>
                                  </label>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={
                                      busy || grnBusyId !== null || splits.length <= 1
                                    }
                                    className="h-8 cursor-pointer text-destructive transition-colors duration-200"
                                    onClick={() =>
                                      patchGrnDraft(d.id, (prev) => ({
                                        ...prev,
                                        splits: {
                                          ...prev.splits,
                                          [dln.order_line_id]: (
                                            prev.splits[dln.order_line_id] || splits
                                          ).filter((_, idx) => idx !== splitIdx),
                                        },
                                      }))
                                    }
                                  >
                                    Remove
                                  </Button>
                                  </div>
                                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                                  <label className="w-[13rem] max-w-full shrink-0 space-y-1">
                                    <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                      Invoice number
                                    </span>
                                    <Input
                                      value={split.invoiceNumber}
                                      disabled={busy || grnBusyId !== null}
                                      onChange={(e) =>
                                        patchGrnDraft(d.id, (prev) => ({
                                          ...prev,
                                          splits: {
                                            ...prev.splits,
                                            [dln.order_line_id]: (
                                              prev.splits[dln.order_line_id] || splits
                                            ).map((row, idx) =>
                                              idx === splitIdx
                                                ? { ...row, invoiceNumber: e.target.value }
                                                : row,
                                            ),
                                          },
                                        }))
                                      }
                                      className="h-8 w-full text-[12px]"
                                    />
                                  </label>
                                  <div className="space-y-1">
                                    <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                      Invoice document
                                    </span>
                                    <input
                                      id={`grn-inv-${d.id}-${dln.order_line_id}-${splitIdx}`}
                                      type="file"
                                      accept=".pdf,image/*"
                                      multiple
                                      className="sr-only"
                                      disabled={busy || grnBusyId !== null}
                                      onChange={(e) => {
                                        const picked = Array.from(e.target.files || []);
                                        e.target.value = "";
                                        appendSplitFiles(
                                          d.id,
                                          dln.order_line_id,
                                          splitIdx,
                                          "invoiceDocs",
                                          picked,
                                          splits,
                                        );
                                      }}
                                    />
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-8 cursor-pointer gap-1.5 px-2 text-[11px] transition-colors duration-200"
                                      disabled={busy || grnBusyId !== null}
                                      onClick={() =>
                                        document
                                          .getElementById(
                                            `grn-inv-${d.id}-${dln.order_line_id}-${splitIdx}`,
                                          )
                                          ?.click()
                                      }
                                    >
                                      <Paperclip className="size-3.5" aria-hidden />
                                      Attach
                                    </Button>
                                    {split.invoiceDocs.length > 0 ? (
                                      <ul className="space-y-0.5">
                                        {split.invoiceDocs.map((doc, docIdx) => (
                                          <li
                                            key={`${doc.file_name}-${docIdx}`}
                                            className="flex items-center justify-between gap-1 text-[11px] font-medium text-foreground"
                                          >
                                            <span className="min-w-0 truncate" title={doc.file_name}>
                                              {doc.file_name}
                                            </span>
                                            <button
                                              type="button"
                                              className="shrink-0 cursor-pointer text-muted-foreground transition-colors duration-200 hover:text-destructive"
                                              disabled={busy || grnBusyId !== null}
                                              onClick={() =>
                                                patchGrnDraft(d.id, (prev) => ({
                                                  ...prev,
                                                  splits: {
                                                    ...prev.splits,
                                                    [dln.order_line_id]: (
                                                      prev.splits[dln.order_line_id] || splits
                                                    ).map((row, idx) =>
                                                      idx === splitIdx
                                                        ? {
                                                            ...row,
                                                            invoiceDocs: row.invoiceDocs.filter(
                                                              (_, i) => i !== docIdx,
                                                            ),
                                                          }
                                                        : row,
                                                    ),
                                                  },
                                                }))
                                              }
                                            >
                                              Remove
                                            </button>
                                          </li>
                                        ))}
                                      </ul>
                                    ) : (
                                      <p className="text-[10px] text-muted-foreground">
                                        Multiple PDFs or images allowed
                                      </p>
                                    )}
                                  </div>
                                  </div>
                                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                                  <label className="w-[13rem] max-w-full shrink-0 space-y-1">
                                    <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                      DC number
                                    </span>
                                    <Input
                                      value={split.dcNumber}
                                      disabled={busy || grnBusyId !== null}
                                      onChange={(e) =>
                                        patchGrnDraft(d.id, (prev) => ({
                                          ...prev,
                                          splits: {
                                            ...prev.splits,
                                            [dln.order_line_id]: (
                                              prev.splits[dln.order_line_id] || splits
                                            ).map((row, idx) =>
                                              idx === splitIdx
                                                ? { ...row, dcNumber: e.target.value }
                                                : row,
                                            ),
                                          },
                                        }))
                                      }
                                      className="h-8 w-full text-[12px]"
                                    />
                                  </label>
                                  <div className="space-y-1">
                                    <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                      DC document
                                    </span>
                                    <input
                                      id={`grn-dc-${d.id}-${dln.order_line_id}-${splitIdx}`}
                                      type="file"
                                      accept=".pdf,image/*"
                                      multiple
                                      className="sr-only"
                                      disabled={busy || grnBusyId !== null}
                                      onChange={(e) => {
                                        const picked = Array.from(e.target.files || []);
                                        e.target.value = "";
                                        appendSplitFiles(
                                          d.id,
                                          dln.order_line_id,
                                          splitIdx,
                                          "dcDocs",
                                          picked,
                                          splits,
                                        );
                                      }}
                                    />
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-8 cursor-pointer gap-1.5 px-2 text-[11px] transition-colors duration-200"
                                      disabled={busy || grnBusyId !== null}
                                      onClick={() =>
                                        document
                                          .getElementById(
                                            `grn-dc-${d.id}-${dln.order_line_id}-${splitIdx}`,
                                          )
                                          ?.click()
                                      }
                                    >
                                      <Paperclip className="size-3.5" aria-hidden />
                                      Attach
                                    </Button>
                                    {split.dcDocs.length > 0 ? (
                                      <ul className="space-y-0.5">
                                        {split.dcDocs.map((doc, docIdx) => (
                                          <li
                                            key={`${doc.file_name}-${docIdx}`}
                                            className="flex items-center justify-between gap-1 text-[11px] font-medium text-foreground"
                                          >
                                            <span className="min-w-0 truncate" title={doc.file_name}>
                                              {doc.file_name}
                                            </span>
                                            <button
                                              type="button"
                                              className="shrink-0 cursor-pointer text-muted-foreground transition-colors duration-200 hover:text-destructive"
                                              disabled={busy || grnBusyId !== null}
                                              onClick={() =>
                                                patchGrnDraft(d.id, (prev) => ({
                                                  ...prev,
                                                  splits: {
                                                    ...prev.splits,
                                                    [dln.order_line_id]: (
                                                      prev.splits[dln.order_line_id] || splits
                                                    ).map((row, idx) =>
                                                      idx === splitIdx
                                                        ? {
                                                            ...row,
                                                            dcDocs: row.dcDocs.filter(
                                                              (_, i) => i !== docIdx,
                                                            ),
                                                          }
                                                        : row,
                                                    ),
                                                  },
                                                }))
                                              }
                                            >
                                              Remove
                                            </button>
                                          </li>
                                        ))}
                                      </ul>
                                    ) : (
                                      <p className="text-[10px] text-muted-foreground">
                                        Multiple PDFs or images allowed
                                      </p>
                                    )}
                                  </div>
                                  </div>
                                </div>
                                );
                              })}
                            </div>
                          );
                        })}
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || grnBusyId !== null}
                          className="h-8 cursor-pointer transition-colors duration-200"
                          onClick={() => void recordWaveGrn(d)}
                        >
                          <PackageCheck className="mr-1.5 size-3.5" aria-hidden />
                          {grnBusyId === d.id ? "Recording GRN…" : "Record GRN"}
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {/* Billing / DC from GRN stock — available after any wave GRN */}
        {hasAnyWaveGrn ? (
          <div className="space-y-3 rounded-xl border border-border/70 bg-background p-3.5 sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold tracking-tight text-foreground">
                  Billing or delivery challan
                </h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Choose billing or DC for units already in stock from GRN on this PO.
                  Select all or partial, then continue to the same form as before.
                </p>
              </div>
              <Badge className="rounded-full border-transparent bg-sky-100 px-2.5 py-0.5 text-[10px] font-semibold text-sky-900">
                {inventoryUnitsInStock.toLocaleString("en-IN")} in stock
              </Badge>
            </div>

            <div className="space-y-2">
              <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                Document type
              </p>
              {(
                [
                  {
                    value: "billing" as const,
                    title: "Billing",
                    detail: "Invoice path — same as GRN billing / Accounts My Jobs.",
                  },
                  {
                    value: "delivery_challan" as const,
                    title: "Delivery challan",
                    detail: "Ship without billing now. Bill can be taken later.",
                  },
                ] as const
              ).map((option) => (
                <label
                  key={option.value}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors duration-200",
                    "border-border hover:bg-muted/40 has-[:checked]:border-sky-400 has-[:checked]:bg-sky-50/70",
                  )}
                >
                  <input
                    type="radio"
                    name="po-fulfillment-ship-kind"
                    className="mt-0.5 cursor-pointer accent-sky-700"
                    value={option.value}
                    checked={shipKind === option.value}
                    onChange={() => setShipKind(option.value)}
                  />
                  <span className="min-w-0 space-y-0.5">
                    <span className="block text-sm font-medium text-foreground">
                      {option.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">{option.detail}</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="space-y-2.5 rounded-md border border-border bg-muted/20 p-2.5">
              <ShipInventoryLinePicker
                lines={inventoryShipLineOptions}
                selection={inventorySelection}
                onSelectionChange={setInventorySelection}
                loading={poInventoryLoading}
                emptyLabel="No GRN warehouse stock on this PO yet. Record GRN on a dispatch wave first."
              />
            </div>

            <Button
              type="button"
              size="sm"
              disabled={
                busy || shipBusy || poInventoryLoading || !hasSelectedInventoryShipLines
              }
              className="h-9 cursor-pointer transition-colors duration-200"
              onClick={() => void continueBillingOrDc()}
            >
              <Receipt className="mr-1.5 size-3.5" aria-hidden />
              {shipBusy
                ? "Opening…"
                : shipKind === "billing"
                  ? "Continue to billing"
                  : "Continue to delivery challan"}
            </Button>
          </div>
        ) : null}

        {stage === "customer_dispatched" ? (
          <div className="space-y-3 rounded-xl border border-border/70 bg-background p-3.5 sm:p-4">
            <h3 className="text-xs font-semibold tracking-tight text-foreground">
              Customer POD
            </h3>
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                Proof of delivery file
              </span>
              <Input
                type="file"
                accept=".pdf,image/*"
                disabled={busy}
                className="h-9 cursor-pointer text-[13px]"
                onChange={(e) => onPodFile(e.target.files?.[0] || null)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[11px] font-medium text-muted-foreground uppercase">
                Note
              </span>
              <Textarea
                value={podNote}
                onChange={(e) => setPodNote(e.target.value)}
                disabled={busy}
                rows={2}
                className="text-[13px]"
              />
            </label>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              className="h-9 cursor-pointer transition-colors duration-200"
              onClick={() =>
                void runAction("POD recorded — order delivered", () =>
                  uploadScmCustomerPod(order.id, {
                    pod_file_name: podFileName,
                    pod_content_base64: podBase64,
                    note: podNote.trim() || null,
                  }),
                )
              }
            >
              <Upload className="mr-1.5 size-3.5" aria-hidden />
              Upload POD / mark delivered
            </Button>
          </div>
        ) : null}

        {stage === "delivered" ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 sm:p-4">
            <p className="font-semibold">Fulfillment complete</p>
            <p className="mt-1">
              POD recorded {displayDate(state?.customer_pod_uploaded_at)}. Actual delivery{" "}
              {displayDate(order.actual_delivery_date)}.
            </p>
          </div>
        ) : null}

      </div>

      <InvoiceGenerationAssigneesDialog
        open={invoiceAssigneesOpen}
        busy={shipBusy}
        onCancel={() => {
          if (shipBusy) return;
          setInvoiceAssigneesOpen(false);
        }}
        onConfirm={(ids) => {
          setInvoiceAssigneesOpen(false);
          void runBillingOrDc(ids);
        }}
      />
      <ReverseGrnConfirmDialog
        batch={reverseBatch}
        reason={reverseReason}
        reversing={reversing}
        error={reverseError}
        onReasonChange={setReverseReason}
        onCancel={() => {
          if (reversing) return;
          setReverseBatch(null);
          setReverseReason("");
          setReverseError(null);
        }}
        onConfirm={() => void confirmReverseGrn()}
      />
    </section>
  );
}
