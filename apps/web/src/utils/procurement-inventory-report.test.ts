import { describe, expect, it } from "vitest";

import { inventoryFinanceCost } from "@/utils/procurement-inventory-report";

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
