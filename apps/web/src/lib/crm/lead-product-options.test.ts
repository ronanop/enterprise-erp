import { describe, expect, it } from "vitest";

import { isServicesOnlyLeadProductType } from "@/lib/crm/lead-product-options";

describe("isServicesOnlyLeadProductType", () => {
  it("matches leads whose only product type is Services", () => {
    expect(isServicesOnlyLeadProductType("Services")).toBe(true);
    expect(isServicesOnlyLeadProductType(" services ")).toBe(true);
  });

  it("rejects mixed or empty product types", () => {
    expect(isServicesOnlyLeadProductType("Hardware, Services")).toBe(false);
    expect(isServicesOnlyLeadProductType("Software & Services")).toBe(false);
    expect(isServicesOnlyLeadProductType("Hardware")).toBe(false);
    expect(isServicesOnlyLeadProductType("")).toBe(false);
    expect(isServicesOnlyLeadProductType(null)).toBe(false);
  });
});
