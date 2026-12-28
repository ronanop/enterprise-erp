import { describe, expect, it } from "vitest";

import { poPdfProductAndDescription } from "@/utils/purchase-order-pdf";

describe("poPdfProductAndDescription", () => {
  it("keeps product and description in separate columns", () => {
    expect(poPdfProductAndDescription("SCM-PURCHASED", "dewef", "er")).toEqual({
      partNo: "dewef",
      description: "er",
      hsnSac: "",
    });
  });

  it("unglues legacy product_name = 'name - desc' when description is empty", () => {
    expect(poPdfProductAndDescription("SCM-PURCHASED", "dewef - er", null)).toEqual({
      partNo: "dewef",
      description: "er",
      hsnSac: "",
    });
  });

  it("strips a duplicated ' - description' suffix from product_name", () => {
    expect(
      poPdfProductAndDescription("SCM-PURCHASED", "dewef - er", "er"),
    ).toEqual({
      partNo: "dewef",
      description: "er",
      hsnSac: "",
    });
  });

  it("unglues when the description column is stored as a dash placeholder", () => {
    expect(poPdfProductAndDescription("SCM-PURCHASED", "dewef - er", "-")).toEqual({
      partNo: "dewef",
      description: "er",
      hsnSac: "",
    });
  });

  it("does not split hyphenated catalog names", () => {
    expect(poPdfProductAndDescription("SCM-PURCHASED", "USB-RJ45", "adapter")).toEqual({
      partNo: "USB-RJ45",
      description: "adapter",
      hsnSac: "",
    });
  });
});
