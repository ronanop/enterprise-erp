import { describe, expect, it } from "vitest";

import type { ProcurementInventoryRow } from "@/services/procurement-service";
import {
  groupInventoryStockLedgerRows,
  inventoryFinanceCost,
} from "@/utils/procurement-inventory-report";

function unit(overrides: Partial<ProcurementInventoryRow>): ProcurementInventoryRow {
  return {
    order_id: "o1",
    order_line_id: "l1",
    receipt_batch_id: "b1",
    grn_number: "GRN-1",
    receipt_at: "2026-01-01T00:00:00Z",
    company_po_number: "PO-1",
    vendor_id: "v1",
    vendor_name: "Vendor A",
    product_name: "64GB RAM",
    item_code: "ITM-001",
    line_number: 1,
    unit_index: 1,
    serial_number: "NA",
    source: "grn",
    received_quantity: 1,
    billing_quantity: 0,
    unit_cost: 100,
    ...overrides,
  };
}

describe("inventoryFinanceCost", () => {
  it("is amount x 10% x aging days / 365", () => {
    expect(inventoryFinanceCost(365000, 30)).toBe(3000);
    expect(inventoryFinanceCost(100000, 73)).toBe(2000);
  });

  it("is zero while the stock is inside its credit period", () => {
    expect(inventoryFinanceCost(100000, 0)).toBe(0);
    expect(inventoryFinanceCost(100000, -5)).toBe(0);
  });

  it("is unknown when aging is unknown", () => {
    expect(inventoryFinanceCost(100000, null)).toBeNull();
  });

  it("rounds to paise", () => {
    expect(inventoryFinanceCost(12345.67, 17)).toBe(57.5);
  });
});

describe("groupInventoryStockLedgerRows IN vs OUT", () => {
  it("keeps the lot visible and splits remaining vs consumed qty", () => {
    const rows = [
      unit({ unit_index: 1, received_quantity: 20, unit_cost: 50, vendor_invoice_number: "INV-1" }),
      unit({
        unit_index: 2,
        received_quantity: 10,
        unit_cost: 80,
        vendor_invoice_number: "INV-1",
        is_consumed: true,
      }),
    ];
    const [ledger] = groupInventoryStockLedgerRows(rows);
    expect(ledger.stockQty).toBe(20);
    expect(ledger.qtyOut).toBe(10);
    expect(ledger.unitPrice).toBe(50);
    expect(ledger.outUnitPrice).toBe(80);
    expect(ledger.amount).toBe(1000);
  });

  it("still shows a fully consumed lot", () => {
    const rows = [
      unit({
        received_quantity: 30,
        unit_cost: 40,
        vendor_invoice_number: "INV-2",
        is_consumed: true,
      }),
    ];
    const [ledger] = groupInventoryStockLedgerRows(rows);
    expect(ledger.stockQty).toBe(0);
    expect(ledger.qtyOut).toBe(30);
    expect(ledger.outUnitPrice).toBe(40);
    expect(ledger.unitPrice).toBe(40);
  });
});
