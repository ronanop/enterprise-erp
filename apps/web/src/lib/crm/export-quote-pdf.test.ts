import { describe, expect, it } from "vitest";

import {
  buildQuoteRef,
  quoteRefPrefixFromEntityName,
  sellerFromQuoteEntity,
} from "@/lib/crm/export-quote-pdf";
import type { Quote } from "@/services/sales-crm-service";

function quoteStub(entityName: string, extras?: Partial<Quote>): Quote {
  return {
    entity_name: entityName,
    entity_address: "L-31",
    entity_gst: "07AAACC4248H1ZU",
    quote_revision: 1,
    created_at: "2026-06-15T10:00:00Z",
    ...extras,
  } as Quote;
}

describe("quoteRefPrefixFromEntityName", () => {
  it("maps chosen Cache legal entities to Ref prefixes", () => {
    expect(quoteRefPrefixFromEntityName("CACHE DIGITECH PVT LTD (Delhi)")).toBe("CDPL");
    expect(quoteRefPrefixFromEntityName("Cache Digitech Pvt Ltd")).toBe("CDPL");
    expect(quoteRefPrefixFromEntityName("CACHE TECHNOLOGIES")).toBe("CT");
    expect(quoteRefPrefixFromEntityName("VYUHA AI LABS PRIVATE LIMITED")).toBe("VPL");
    expect(quoteRefPrefixFromEntityName("CALIPERS CONSULTING PRIVATE LIMITED")).toBe("CC");
    expect(quoteRefPrefixFromEntityName("")).toBe("CT");
  });
});

describe("sellerFromQuoteEntity", () => {
  it("sets companyCode from chosen entity name for PDF Ref", () => {
    expect(sellerFromQuoteEntity(quoteStub("CACHE DIGITECH PVT LTD (Mumbai)")).companyCode).toBe(
      "CDPL",
    );
    expect(sellerFromQuoteEntity(quoteStub("CACHE TECHNOLOGIES")).companyCode).toBe("CT");
    expect(sellerFromQuoteEntity(quoteStub("VYUHA AI LABS PRIVATE LIMITED")).companyCode).toBe(
      "VPL",
    );
    expect(
      sellerFromQuoteEntity(quoteStub("CALIPERS CONSULTING PRIVATE LIMITED")).companyCode,
    ).toBe("CC");
  });
});

describe("buildQuoteRef", () => {
  it("builds Ref from the quote entity even when seller code would be CT", () => {
    expect(buildQuoteRef(quoteStub("CACHE DIGITECH PVT LTD (Delhi)"))).toBe("CDPL/26-27/V1");
    expect(buildQuoteRef(quoteStub("CACHE TECHNOLOGIES"))).toBe("CT/26-27/V1");
    expect(buildQuoteRef(quoteStub("VYUHA AI LABS PRIVATE LIMITED"))).toBe("VPL/26-27/V1");
    expect(buildQuoteRef(quoteStub("CALIPERS CONSULTING PRIVATE LIMITED"))).toBe("CC/26-27/V1");
  });
});
