import { describe, expect, it } from "vitest";

import {
  currentQuoteVendorQuoteAttachments,
  isQuotePendingApproval,
} from "@/lib/crm/quote-approval-attachments";
import type { Attachment } from "@/services/sales-crm-service";

function att(partial: Partial<Attachment> & Pick<Attachment, "id" | "category" | "file_name">): Attachment {
  return {
    entity_type: "quote",
    entity_id: "q1",
    file_path: "",
    content_type: null,
    size: 1,
    source: "upload",
    uploaded_by: null,
    company_id: "c1",
    branch_id: "b1",
    created_at: "2026-12-24T10:00:00Z",
    ...partial,
  };
}

describe("currentQuoteVendorQuoteAttachments", () => {
  it("keeps only vendor quotes from the current revision", () => {
    const rows = currentQuoteVendorQuoteAttachments(
      [
        att({
          id: "old",
          category: "vendor_quote",
          file_name: "old.msg",
          created_at: "2026-12-01T10:00:00Z",
        }),
        att({
          id: "boq",
          category: "boq",
          file_name: "boq.xlsx",
          created_at: "2026-12-24T11:00:00Z",
        }),
        att({
          id: "oem",
          category: "oem_quote",
          file_name: "oem.msg",
          created_at: "2026-12-24T11:00:00Z",
        }),
        att({
          id: "new",
          category: "vendor_quote",
          file_name: "latest.msg",
          created_at: "2026-12-24T12:00:00Z",
        }),
      ],
      "2026-12-20T00:00:00Z",
    );
    expect(rows.map((row) => row.id)).toEqual(["new"]);
  });

  it("falls back to all quote vendor quotes when revision dating would hide every file", () => {
    const rows = currentQuoteVendorQuoteAttachments(
      [
        att({
          id: "vq",
          category: "vendor_quote",
          file_name: "vq.msg",
          created_at: "2026-12-01T10:00:00Z",
        }),
      ],
      "2026-12-20T00:00:00Z",
    );
    expect(rows.map((row) => row.id)).toEqual(["vq"]);
  });
});

describe("isQuotePendingApproval", () => {
  it("detects quotes waiting on approver action", () => {
    expect(isQuotePendingApproval({ quote_stage: "internal_approval" })).toBe(true);
    expect(isQuotePendingApproval({ approval_status: "pending" })).toBe(true);
    expect(isQuotePendingApproval({ locked: true })).toBe(true);
    expect(isQuotePendingApproval({ quote_stage: "draft", approval_status: "not_required" })).toBe(
      false,
    );
  });
});
