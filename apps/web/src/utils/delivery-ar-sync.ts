/**
 * Mirrors "Delivered" shipments from the browser-held Delivery Status screen to the API so
 * Finance can raise the customer receivable (due = delivered date + customer payment terms).
 *
 * Best effort: a failed sync never blocks the delivery workflow; the list page re-syncs
 * Delivered rows on load (see `reconcileDeliveriesToFinance`).
 */

import { isAuthenticated } from "@/lib/auth";
import { apiClient } from "@/services/api-client";
import {
  formatChallanGrnSummary,
  getDeliveryChallan,
  type DeliveryChallanRecord,
} from "@/utils/delivery-challan-storage";
import type { DeliveryStatusRecord } from "@/utils/delivery-status-storage";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `challanId:updatedAt` pairs already pushed this session. */
const syncedThisSession = new Set<string>();

function isoDay(value: string | null | undefined): string | null {
  const text = (value ?? "").trim().slice(0, 10);
  return ISO_DATE_RE.test(text) ? text : null;
}

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function deliveredQuantity(challan: DeliveryChallanRecord): number | null {
  const total = (challan.lines ?? []).reduce((sum, line) => {
    const qty = Number.parseFloat(line.quantitySent);
    return Number.isFinite(qty) && qty > 0 ? sum + qty : sum;
  }, 0);
  return total > 0 ? total : null;
}

export function isDeliveredStatusRecord(status: Pick<DeliveryStatusRecord, "shipmentStatus">) {
  return (status.shipmentStatus ?? "").trim().toLowerCase() === "delivered";
}

/** Push one challan's Delivered state (or its reversal) to the API. */
export async function syncDeliveryToFinance(
  status: DeliveryStatusRecord,
  options: { delivered?: boolean } = {},
): Promise<void> {
  if (typeof window === "undefined" || !isAuthenticated()) return;
  const challan = getDeliveryChallan(status.challanId);
  // Billing records derived from a delivery challan must not double-count the receivable.
  if (!challan || challan.sourceChallanId) return;

  const delivered = options.delivered ?? isDeliveredStatusRecord(status);
  const orderId = (challan.orderId ?? "").trim();
  const invoiceNumber =
    status.billInvoiceNumber?.trim() ||
    status.cacheInvoiceNumber?.trim() ||
    challan.invoiceNumber?.trim() ||
    null;
  const invoiceDate = isoDay(status.billInvoiceDate) ?? isoDay(challan.invoiceDate);

  try {
    await apiClient(`/procurement/scm/customer-deliveries/${encodeURIComponent(status.challanId)}`, {
      method: "PUT",
      body: {
        delivered,
        order_id: UUID_RE.test(orderId) ? orderId : null,
        purchase_order_number:
          challan.companyPoNumber?.trim() || challan.purchaseOrderNumber?.trim() || "",
        grn_summary: formatChallanGrnSummary(challan),
        customer_name: status.customerName?.trim() || challan.customerName?.trim() || "",
        quantity: deliveredQuantity(challan),
        invoice_number: invoiceNumber,
        invoice_date: invoiceDate,
        delivered_on: delivered ? (isoDay(status.actualDeliveryDate) ?? localToday()) : null,
      },
    });
    syncedThisSession.add(`${status.challanId}:${status.updatedAt}`);
  } catch (error) {
    console.warn("Could not sync delivery to Finance", status.challanId, error);
  }
}

/** Called after every local status save: sync Delivered rows and reversals. */
export function syncDeliveryStatusChange(
  next: DeliveryStatusRecord,
  previous: DeliveryStatusRecord | null,
): void {
  const delivered = isDeliveredStatusRecord(next);
  const wasDelivered = previous ? isDeliveredStatusRecord(previous) : false;
  if (!delivered && !wasDelivered) return;
  void syncDeliveryToFinance(next, { delivered });
}

/** Backfill: push every Delivered row not yet synced in this session. */
export async function reconcileDeliveriesToFinance(
  statuses: readonly DeliveryStatusRecord[],
): Promise<void> {
  const pending = statuses.filter(
    (row) =>
      isDeliveredStatusRecord(row) && !syncedThisSession.has(`${row.challanId}:${row.updatedAt}`),
  );
  for (const row of pending) {
    await syncDeliveryToFinance(row, { delivered: true });
  }
}
