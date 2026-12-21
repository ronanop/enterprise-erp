import { describe, expect, it } from "vitest";

import {
  EMPTY_STOCK_FILTERS,
  countActiveStockFilters,
  distinctStockValues,
  filterStockLedgerRows,
  totalStockFinanceCost,
} from "@/utils/procurement-inventory-filters";
import type { InventoryStockLedgerRow } from "@/utils/procurement-inventory-report";

function ledgerRow(overrides: Partial<InventoryStockLedgerRow>): InventoryStockLedgerRow {
  return {
    rowKey: "k",
    productKey: "p",
    productName: "Product",
    itemCode: "ITM-001",
    itemDescription: "Product",
    vendorName: "Vendor A",
    invoiceNumber: "INV-1",
    invoiceDate: "2026-01-10",
    partNo: "-",
    stockQty: 1,
    qtyOut: 0,
    unitPrice: 100,
    outUnitPrice: null,
    amount: 100,
    ageingDays: 10,
    financeCost: 0.27,
    customerName: "Customer A",
    salesSpoc: "Asha",
    paymentTerms: "30 days",
    paymentDueDate: "2026-02-10",
    warrantyExpired: false,
    lines: [],
    ...overrides,
  };
}

const TODAY = "2026-03-01";

describe("filterStockLedgerRows", () => {
  const rows = [
    ledgerRow({ rowKey: "a", vendorName: "Vendor A", ageingDays: 10, paymentDueDate: "2026-02-10" }),
    ledgerRow({
      rowKey: "b",
      vendorName: "Vendor B",
      ageingDays: 75,
      paymentDueDate: "2026-03-05",
      invoiceDate: "2026-02-20",
    }),
    ledgerRow({
      rowKey: "c",
      vendorName: "Vendor B",
      ageingDays: null,
      paymentDueDate: null,
      invoiceDate: null,
      financeCost: null,
    }),
  ];

  it("returns every row when no filter is set", () => {
    expect(filterStockLedgerRows(rows, EMPTY_STOCK_FILTERS, TODAY)).toHaveLength(3);
  });

  it("filters by vendor", () => {
    const result = filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, vendor: "Vendor B" }, TODAY);
    expect(result.map((row) => row.rowKey)).toEqual(["b", "c"]);
  });

  it("filters by aging bucket", () => {
    expect(
      filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, aging: "61-90" }, TODAY).map((r) => r.rowKey),
    ).toEqual(["b"]);
    expect(
      filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, aging: "unknown" }, TODAY).map((r) => r.rowKey),
    ).toEqual(["c"]);
  });

  it("filters by payment due", () => {
    expect(
      filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, paymentDue: "overdue" }, TODAY).map((r) => r.rowKey),
    ).toEqual(["a"]);
    expect(
      filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, paymentDue: "next7" }, TODAY).map((r) => r.rowKey),
    ).toEqual(["b"]);
    expect(
      filterStockLedgerRows(rows, { ...EMPTY_STOCK_FILTERS, paymentDue: "none" }, TODAY).map((r) => r.rowKey),
    ).toEqual(["c"]);
  });

  it("filters by invoice date range and drops rows without a date", () => {
    const result = filterStockLedgerRows(
      rows,
      { ...EMPTY_STOCK_FILTERS, invoiceFrom: "2026-02-01", invoiceTo: "2026-02-28" },
      TODAY,
    );
    expect(result.map((row) => row.rowKey)).toEqual(["b"]);
  });
});

describe("stock filter helpers", () => {
  it("counts only filters that are set", () => {
    expect(countActiveStockFilters(EMPTY_STOCK_FILTERS)).toBe(0);
    expect(countActiveStockFilters({ ...EMPTY_STOCK_FILTERS, vendor: "A", aging: "90+" })).toBe(2);
  });

  it("lists distinct values without the placeholder dash", () => {
    const rows = [
      ledgerRow({ salesSpoc: "Zed" }),
      ledgerRow({ salesSpoc: "-" }),
      ledgerRow({ salesSpoc: "Asha" }),
      ledgerRow({ salesSpoc: "Asha" }),
    ];
    expect(distinctStockValues(rows, (row) => row.salesSpoc)).toEqual(["Asha", "Zed"]);
  });

  it("totals finance cost and treats unknown as zero", () => {
    const rows = [
      ledgerRow({ financeCost: 10.1 }),
      ledgerRow({ financeCost: 5.25 }),
      ledgerRow({ financeCost: null }),
    ];
    expect(totalStockFinanceCost(rows)).toBe(15.35);
  });
});
