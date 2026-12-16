import { describe, expect, it } from "vitest";

import { canonicalEntityCode, resolveCompanyEntity } from "@/config/company-entities";
import {
  companyPoFinancialYearLabel,
  companyPoLocationByEntityCode,
  entityCodeFromCompanyPoNumber,
  formatCompanyBillingAddress,
  formatCompanyPoNumber,
  stripGstPanFromAddress,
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

  it("uses Mumbai GST/PAN when entity is CMT even if stored code is CDT", () => {
    expect(canonicalEntityCode("CDT", "CDT PO/26-27/079M")).toBe("CMT");
    expect(canonicalEntityCode("CMT", "CDT PO/26-27/079M")).toBe("CMT");
    const entity = resolveCompanyEntity("CDT", "CDT PO/26-27/079M");
    const location = companyPoLocationByEntityCode(entity.entityCode);
    expect(location.gstin).toBe("27AAACC4248H1ZS");
    expect(location.pan).toBe("AAACC4248H");
  });

  it("uses Cache Technologies GST/PAN on CT POs, not DigiTech", () => {
    expect(canonicalEntityCode("CT", "CT PO/26-27/245")).toBe("CT");
    expect(canonicalEntityCode("CDT", "CT PO/26-27/245")).toBe("CT");
    expect(canonicalEntityCode("Cache Technologies", "CT  PO/26-27/245")).toBe("CT");
    const entity = resolveCompanyEntity("Cache Technologies", "CT PO/26-27/245");
    expect(entity.gstin).toBe("07AAWPG7418G2ZC");
    expect(entity.pan).toBe("AAWPG7418G");
    const location = companyPoLocationByEntityCode(entity.entityCode);
    expect(location.gstin).toBe("07AAWPG7418G2ZC");
    expect(location.pan).toBe("AAWPG7418G");
    const billing = formatCompanyBillingAddress(location);
    expect(billing).not.toMatch(/GSTIN/i);
    expect(billing).not.toMatch(/\bPAN\b/);
  });

  it("keeps GST/PAN out of billing address text", () => {
    const mumbai = companyPoLocationByEntityCode("CMT");
    const billing = formatCompanyBillingAddress(mumbai);
    expect(billing).toContain("Eastern Court");
    expect(billing).not.toMatch(/GSTIN/i);
    expect(billing).not.toMatch(/\bPAN\b/);
    expect(
      stripGstPanFromAddress(
        `${billing}\nGSTIN/UIN: 27AAACC4248H1ZS\nPAN: AAACC4248H`,
      ),
    ).toBe(billing);
  });
});
