/** Canonical PO lifecycle labels for list / detail / Excel / fulfillment. */

export type PoLifecycleStatus =
  | "Draft"
  | "Pending Approval"
  | "Open"
  | "Partial"
  | "Close"
  | "Cancelled";

export type PoLifecycleInput = {
  status?: string | null;
  scm_approval_stage?: string | null;
  fulfillment_stage?: string | null;
  vendor_response_status?: string | null;
  po_sent_to_vendor_at?: string | null;
  /** From deriveGrnStatus / line receipts: pending | partial | closed */
  grn_status?: string | null;
};

/**
 * Four process statuses after draft:
 * - Pending Approval — sent for admin/management approval
 * - Open — approved / in flight, no GRN yet
 * - Partial — some lines received (partial GRN)
 * - Close — fully GRN'd / closed
 */
export function resolvePoLifecycleStatus(order: PoLifecycleInput): PoLifecycleStatus {
  const status = (order.status || "").trim().toLowerCase();
  const grn = (order.grn_status || "").trim().toLowerCase();

  if (!status) return "Draft";
  if (status === "cancelled" || status === "canceled") return "Cancelled";
  if (status === "draft") return "Draft";

  if (status === "submitted") return "Pending Approval";

  // Explicit receipt / closed statuses win.
  if (status === "closed" || status === "received" || grn === "closed") return "Close";
  if (status === "partially_received" || grn === "partial") return "Partial";

  // Approved / issued / sent / ordered — open until GRN progress.
  return "Open";
}

const ISSUED_PO_STATUSES = new Set([
  "sent",
  "ordered",
  "partially_received",
  "received",
  "closed",
]);

/** DRAFT PO watermark until management has issued the PO to the vendor. */
export function poNeedsDraftWatermark(order: PoLifecycleInput): boolean {
  const status = (order.status || "").trim().toLowerCase();
  const stage = (order.scm_approval_stage || "").trim().toLowerCase();
  if (status === "cancelled" || status === "canceled") return false;
  if (stage === "accept_po" || stage === "management") return true;
  if (ISSUED_PO_STATUSES.has(status)) return false;
  return true;
}

export function isIssuedPoAwaitingVendorSend(order: PoLifecycleInput): boolean {
  return isIssuedPoReopenable(order, false);
}

/** Issued / open PO that can still be reopened (no GRN recorded yet). */
export function isIssuedPoReopenable(
  order: PoLifecycleInput,
  hasRecordedGrn: boolean,
): boolean {
  const status = (order.status || "").trim().toLowerCase();
  if (status === "partially_received" || status === "received" || status === "closed") {
    return false;
  }
  if (status !== "sent" && status !== "ordered" && status !== "approved") return false;
  if (hasRecordedGrn) return false;
  const grn = (order.grn_status || "").trim().toLowerCase();
  if (grn === "partial" || grn === "closed" || grn === "done") return false;
  return true;
}

export function poLifecycleBadgeClass(label: PoLifecycleStatus): string {
  switch (label) {
    case "Draft":
      return "border-slate-200 bg-slate-50 text-slate-700";
    case "Pending Approval":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "Open":
      return "border-sky-200 bg-sky-50 text-sky-900";
    case "Partial":
      return "border-orange-200 bg-orange-50 text-orange-900";
    case "Close":
      return "border-emerald-200 bg-emerald-50 text-emerald-900";
    case "Cancelled":
      return "border-red-200 bg-red-50 text-red-800";
    default:
      return "border-border bg-muted/40 text-foreground";
  }
}
