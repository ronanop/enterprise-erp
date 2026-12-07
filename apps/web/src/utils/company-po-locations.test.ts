import { describe, expect, it } from "vitest";

import {
  companyPoFinancialYearLabel,
  entityCodeFromCompanyPoNumber,
  formatCompanyPoNumber,
} from "@/utils/company-po-locations";

describe("company PO numbering", () => {
  it("uses the April-to-March financial year", () => {
    expect(companyPoFinancialYearLabel(new Date(2026, 11, 4))).toBe("26-27");
    expect(companyPoFinancialYearLabel(new Date(2026, 3, 1))).toBe("26-27");
    expect(companyPoFinancialYearLabel(new Date(2026, 2, 31))).toBe("25-26");
  });

  it("formats CDT, CT and Mumbai (CMT) numbers", () => {
    expect(formatCompanyPoNumber("CDT", 1, "26-27")).toBe("CDT PO/26-27/001");
    expect(formatCompanyPoNumber("CT", 1, "26-27")).toBe("CT PO/26-27/001");
    expect(formatCompanyPoNumber("CMT", 1, "26-27")).toBe("CDT PO/26-27/001M");
  });

  it("resolves the entity from new and legacy numbers", () => {
    expect(entityCodeFromCompanyPoNumber("CDT PO/26-27/001")).toBe("CDT");
    expect(entityCodeFromCompanyPoNumber("CT PO/26-27/001")).toBe("CT");
    expect(entityCodeFromCompanyPoNumber("CDT PO/26-27/001M")).toBe("CMT");
    expect(entityCodeFromCompanyPoNumber("PO/CDT/017")).toBe("CDT");
    expect(entityCodeFromCompanyPoNumber("PO/CMT/004")).toBe("CMT");
    expect(entityCodeFromCompanyPoNumber("")).toBeNull();
    expect(entityCodeFromCompanyPoNumber(null)).toBeNull();
  });
});
