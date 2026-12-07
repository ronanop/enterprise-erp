import { apiClient } from "@/services/api-client";

/**
 * Read-only view of what Finance has paid to vendors and received from customers, for the
 * Procurement Delivery Status screen. Finance records these on its own pages.
 */
const SCM_API = "/procurement/scm";

export type PayableStatusRow = {
  order_id: string;
  po_number: string;
  total_amount: number;
  paid_amount: number;
  status: "pending" | "partial" | "paid";
  last_paid_on: string | null;
};

export type ReceivableStatusRow = {
  challan_id: string;
  order_id: string | null;
  total_amount: number | null;
  received_amount: number;
  status: "pending" | "partial" | "received";
  last_received_on: string | null;
};

export type SettlementStatusSnapshot = {
  payables: PayableStatusRow[];
  receivables: ReceivableStatusRow[];
};

export async function getSettlementStatus(): Promise<SettlementStatusSnapshot> {
  const res = await apiClient<SettlementStatusSnapshot>(`${SCM_API}/settlement-status`);
  return res.data ?? { payables: [], receivables: [] };
}

export type SettlementCell = {
  status: "pending" | "partial" | "done";
  /** Amount settled so far (base currency). */
  amount: number;
  /** Document value, when known. */
  total: number | null;
  lastOn: string | null;
};

const PENDING: SettlementCell = { status: "pending", amount: 0, total: null, lastOn: null };

function latest(dates: (string | null)[]): string | null {
  const present = dates.filter((d): d is string => Boolean(d)).sort();
  return present.length ? present[present.length - 1] : null;
}

/** Whether the vendor of this PO has been paid. A PO without a GRN is simply pending. */
export function vendorPaymentCell(
  snapshot: SettlementStatusSnapshot,
  row: { orderId: string | null },
): SettlementCell {
  const match = row.orderId
    ? snapshot.payables.find((item) => item.order_id === row.orderId)
    : undefined;
  if (!match) return PENDING;
  return {
    status: match.status === "paid" ? "done" : match.status,
    amount: match.paid_amount,
    total: match.total_amount,
    lastOn: match.last_paid_on,
  };
}

/** Whether the customer has paid for this PO's deliveries (all deliveries must be received). */
export function customerReceiptCell(
  snapshot: SettlementStatusSnapshot,
  row: { orderId: string | null; challanId: string },
): SettlementCell {
  const matches = snapshot.receivables.filter(
    (item) => item.challan_id === row.challanId || (row.orderId && item.order_id === row.orderId),
  );
  if (matches.length === 0) return PENDING;
  const allReceived = matches.every((item) => item.status === "received");
  const anyReceived = matches.some((item) => item.status !== "pending");
  const knownTotal = matches.every((item) => item.total_amount != null);
  return {
    status: allReceived ? "done" : anyReceived ? "partial" : "pending",
    amount: matches.reduce((sum, item) => sum + item.received_amount, 0),
    total: knownTotal ? matches.reduce((sum, item) => sum + (item.total_amount ?? 0), 0) : null,
    lastOn: latest(matches.map((item) => item.last_received_on)),
  };
}
