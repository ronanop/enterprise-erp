import { describe, expect, it } from "vitest";

import { poNeedsDraftWatermark } from "@/utils/procurement-po-lifecycle-status";

describe("poNeedsDraftWatermark", () => {
  it("stamps draft and submitted POs awaiting approval", () => {
    expect(poNeedsDraftWatermark({ status: "draft" })).toBe(true);
    expect(poNeedsDraftWatermark({ status: "submitted" })).toBe(true);
    expect(
      poNeedsDraftWatermark({
        status: "submitted",
        scm_approval_stage: "accept_po",
      }),
    ).toBe(true);
    expect(
      poNeedsDraftWatermark({
        status: "submitted",
        scm_approval_stage: "management",
      }),
    ).toBe(true);
  });

  it("keeps the stamp until management issues the PO", () => {
    expect(
      poNeedsDraftWatermark({
        status: "approved",
        scm_approval_stage: "management",
      }),
    ).toBe(true);
    expect(poNeedsDraftWatermark({ status: "approved" })).toBe(true);
    expect(
      poNeedsDraftWatermark({
        status: "draft",
        workflow_status: "in_progress",
      }),
    ).toBe(true);
  });

  it("drops the stamp after the PO is issued to the vendor", () => {
    expect(poNeedsDraftWatermark({ status: "sent" })).toBe(false);
    expect(poNeedsDraftWatermark({ status: "partially_received" })).toBe(false);
    expect(poNeedsDraftWatermark({ status: "received" })).toBe(false);
    expect(poNeedsDraftWatermark({ status: "closed" })).toBe(false);
    expect(poNeedsDraftWatermark({ status: "cancelled" })).toBe(false);
  });
});
