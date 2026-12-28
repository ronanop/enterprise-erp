import { describe, expect, it } from "vitest";

import { crmUploadSizeError } from "@/lib/crm/attachment-upload-limits";

const MB = 1024 * 1024;

describe("crmUploadSizeError", () => {
  it("accepts files within the limits", () => {
    expect(crmUploadSizeError([{ name: "quote.eml", size: 25 * MB }])).toBeNull();
  });

  it("rejects a single oversized file", () => {
    expect(crmUploadSizeError([{ name: "quote.eml", size: 26 * MB }])).toContain("quote.eml");
  });

  it("rejects an oversized batch", () => {
    const files = [
      { name: "a.pdf", size: 21 * MB },
      { name: "b.pdf", size: 21 * MB },
    ];
    expect(crmUploadSizeError(files)).toContain("40 MB");
  });
});
