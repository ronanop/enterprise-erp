import { describe, expect, it } from "vitest";

import { parseVendorImportMatrix, VENDOR_IMPORT_COLUMNS } from "@/utils/vendor-import";

describe("parseVendorImportMatrix", () => {
  it("reads multiple vendors and skips blank rows", () => {
    const parsed = parseVendorImportMatrix([
      ["Vendor import"],
      [...VENDOR_IMPORT_COLUMNS],
      ["Asha", "Rao", "Cache Supplies", "Domestic", "a@cache.test", "999", "India", "110001", "1 MG Road", "Delhi", "Delhi", "07AAAAA0000A1Z5", "Delhi", "Haryana"],
      Array(VENDOR_IMPORT_COLUMNS.length).fill(""),
      ["", "", "North OEM", "international", "", "", "", "", "", "", "", "", "", ""],
    ]);

    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toMatchObject({
      vendorName: "Cache Supplies",
      vendorType: "domestic",
      contactFirstName: "Asha",
      gstNumber: "07AAAAA0000A1Z5",
    });
    expect(parsed.rows[1]).toMatchObject({
      vendorName: "North OEM",
      vendorType: "international",
    });
  });

  it("keeps a row when every field is blank except one optional value", () => {
    const parsed = parseVendorImportMatrix([
      ["Vendor name", "Email"],
      ["", "only@vendor.test"],
    ]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      expect.objectContaining({ vendorName: "", email: "only@vendor.test", vendorType: "" }),
    ]);
  });

  it("reports an unknown vendor type without blocking other rows", () => {
    const parsed = parseVendorImportMatrix([
      ["Vendor name", "Vendor type"],
      ["Good", "service"],
      ["Bad", "retail"],
    ]);
    expect(parsed.rows.map((row) => row.vendorName)).toEqual(["Good"]);
    expect(parsed.errors[0]).toContain("Row 3");
  });
});
