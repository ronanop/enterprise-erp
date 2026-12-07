import { describe, expect, it } from "vitest";

import {
  customerReceiptCell,
  vendorPaymentCell,
  type SettlementStatusSnapshot,
} from "@/services/settlement-status-service";

const snapshot: SettlementStatusSnapshot = {
  payables: [
    { order_id: "o1", po_number: "PO/1", total_amount: 100, paid_amount: 100, status: "paid", last_paid_on: "2026-12-01" },
    { order_id: "o2", po_number: "PO/2", total_amount: 100, paid_amount: 40, status: "partial", last_paid_on: "2026-12-02" },
    { order_id: "o3", po_number: "PO/3", total_amount: 100, paid_amount: 0, status: "pending", last_paid_on: null },
  ],
  receivables: [
    { challan_id: "c1", order_id: "o1", total_amount: 50, received_amount: 50, status: "received", last_received_on: "2026-12-01" },
    { challan_id: "c2", order_id: "o2", total_amount: 50, received_amount: 50, status: "received", last_received_on: "2026-11-20" },
    { challan_id: "c3", order_id: "o2", total_amount: 50, received_amount: 0, status: "pending", last_received_on: null },
    { challan_id: "c4", order_id: "o4", total_amount: null, received_amount: 0, status: "pending", last_received_on: null },
  ],
};

describe("vendorPaymentCell", () => {
  it("maps paid / partial / pending", () => {
    expect(vendorPaymentCell(snapshot, { orderId: "o1" }).status).toBe("done");
    expect(vendorPaymentCell(snapshot, { orderId: "o2" })).toMatchObject({ status: "partial", amount: 40, total: 100 });
    expect(vendorPaymentCell(snapshot, { orderId: "o3" }).status).toBe("pending");
  });

  it("is pending when the PO has no GRN yet", () => {
    expect(vendorPaymentCell(snapshot, { orderId: "unknown" }).status).toBe("pending");
    expect(vendorPaymentCell(snapshot, { orderId: null }).status).toBe("pending");
  });
});

describe("customerReceiptCell", () => {
  it("is received only when every delivery of the PO is received", () => {
    expect(customerReceiptCell(snapshot, { orderId: "o1", challanId: "c1" }).status).toBe("done");
    // o2 has one received and one pending delivery.
    expect(customerReceiptCell(snapshot, { orderId: "o2", challanId: "c2" })).toMatchObject({
      status: "partial",
      amount: 50,
      total: 100,
      lastOn: "2026-11-20",
    });
  });

  it("is pending when nothing was received or the shipment is not delivered", () => {
    expect(customerReceiptCell(snapshot, { orderId: "o4", challanId: "c4" }).status).toBe("pending");
    expect(customerReceiptCell(snapshot, { orderId: "zzz", challanId: "none" }).status).toBe("pending");
  });
});
