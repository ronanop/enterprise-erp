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
    quote_no: "CD-2026-000012/Q1",
    quote_revision: 1,
    created_at: "2026-06-15T10:00:00Z",
    ...extras,
  } as Quote;
}

describe("quoteRefPrefixFromEntityName", () => {
  it("maps chosen Cache legal entities to letterhead codes", () => {
    expect(quoteRefPrefixFromEntityName("CACHE DIGITECH PVT LTD (Delhi)")).toBe("CDPL");
    expect(quoteRefPrefixFromEntityName("CACHE TECHNOLOGIES")).toBe("CT");
    expect(quoteRefPrefixFromEntityName("VYUHA AI LABS PRIVATE LIMITED")).toBe("VPL");
    expect(quoteRefPrefixFromEntityName("CALIPERS CONSULTING PRIVATE LIMITED")).toBe("CC");
  });
});

describe("sellerFromQuoteEntity", () => {
  it("sets companyCode from chosen entity name", () => {
    expect(sellerFromQuoteEntity(quoteStub("CACHE DIGITECH PVT LTD (Mumbai)")).companyCode).toBe(
      "CDPL",
    );
    expect(sellerFromQuoteEntity(quoteStub("CACHE TECHNOLOGIES")).companyCode).toBe("CT");
  });
});

describe("buildQuoteRef", () => {
  it("uses the quote number on PDF Ref instead of a synthetic code", () => {
    expect(buildQuoteRef(quoteStub("CACHE DIGITECH PVT LTD (Delhi)"))).toBe("CD-2026-12/Q1");
    expect(
      buildQuoteRef(
        quoteStub("CACHE TECHNOLOGIES", { quote_no: "CT-2026-000003/Q2" }),
      ),
    ).toBe("CT-2026-3/Q2");
    expect(buildQuoteRef(quoteStub("CACHE TECHNOLOGIES", { quote_no: null }))).toBe("-");
  });

  it("does not repeat the version when the deal quote number already carries it", () => {
    expect(
      buildQuoteRef(
        quoteStub("CACHE DIGITECH PVT LTD (Delhi)", {
          quote_no: "CD-2026-000012/Q3",
          quote_revision: 3,
        }),
      ),
    ).toBe("CD-2026-12/Q3");
  });

  it("appends the version to legacy quote numbers from V2 onwards", () => {
    expect(
      buildQuoteRef(
        quoteStub("CACHE TECHNOLOGIES", { quote_no: "QN/091126/01610", quote_revision: 2 }),
      ),
    ).toMatch(/ V2$/);
  });
});
