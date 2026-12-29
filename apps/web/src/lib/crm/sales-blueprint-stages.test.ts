import { describe, expect, it } from "vitest";

import {
  resolveSalesStageLabel,
  salesStageToneFromLabel,
  salesStageToneFromState,
} from "@/lib/crm/sales-blueprint-stages";
import type { Opportunity, Quote } from "@/services/sales-crm-service";

describe("salesStageToneFromLabel", () => {
  it("marks pre-PO path including Deal Won as orange band", () => {
    expect(salesStageToneFromLabel("Lead Open")).toBe("pre_po");
    expect(salesStageToneFromLabel("Quote Created")).toBe("pre_po");
    expect(salesStageToneFromLabel("Deal Won")).toBe("pre_po");
    expect(salesStageToneFromLabel("Quote Accepted")).toBe("pre_po");
  });

  it("marks Customer PO / OVF path as green band", () => {
    expect(salesStageToneFromLabel("Customer PO Attached")).toBe("post_po");
    expect(salesStageToneFromLabel("Customer PO Sent for Approval")).toBe("post_po");
    expect(salesStageToneFromLabel("Customer PO Approved")).toBe("post_po");
    expect(salesStageToneFromLabel("Customer PO Approved / OVF Ready")).toBe("post_po");
    expect(salesStageToneFromLabel("OVF Ready")).toBe("post_po");
    expect(salesStageToneFromLabel("OVF Created")).toBe("post_po");
    expect(salesStageToneFromLabel("OVF Shared to SCM")).toBe("post_po");
    expect(salesStageToneFromLabel("PO Received")).toBe("post_po");
  });

  it("marks lost as lost", () => {
    expect(salesStageToneFromLabel("Deal Lost")).toBe("lost");
    expect(salesStageToneFromLabel("Lost Deal")).toBe("lost");
  });
});

describe("salesStageToneFromState", () => {
  it("classifies raw keys", () => {
    expect(salesStageToneFromState("won")).toBe("pre_po");
    expect(salesStageToneFromState("accepted", "quote")).toBe("pre_po");
    expect(salesStageToneFromState("po_approval")).toBe("post_po");
    expect(salesStageToneFromState("draft", "ovf")).toBe("post_po");
    expect(salesStageToneFromState("lost")).toBe("lost");
  });
});

describe("resolveSalesStageLabel timeline parity", () => {
  const opp = {
    blueprint_state: "po_pending",
    status: "open",
    customer_po_attached: false,
    customer_po_approved: false,
  } as Opportunity;

  it("keeps Quote Accepted (not Deal Won) after quote accept", () => {
    const quote = { quote_stage: "accepted", quote_revision: 2, locked: false } as Quote;
    expect(
      resolveSalesStageLabel({
        entityType: "opportunity",
        blueprintState: "po_pending",
        opportunity: opp,
        quotes: [quote],
      }),
    ).toBe("Quote Accepted");
  });

  it("shows Customer PO Attached when PO is on the opportunity", () => {
    expect(
      resolveSalesStageLabel({
        entityType: "opportunity",
        blueprintState: "po_pending",
        opportunity: { ...opp, customer_po_attached: true } as Opportunity,
        quotes: [{ quote_stage: "accepted", quote_revision: 1 } as Quote],
      }),
    ).toBe("Customer PO Attached");
  });

  it("shows imported Zoho Deal Won opportunities as OVF Shared to SCM", () => {
    expect(
      resolveSalesStageLabel({
        entityType: "opportunity",
        blueprintState: "won",
        opportunity: {
          ...opp,
          status: "won",
          blueprint_state: "won",
          custom_fields: { zoho_id: "zcrm_1", zoho_stage: "Deal Won" },
        } as Opportunity,
      }),
    ).toBe("OVF Shared to SCM");
  });

  it("keeps native won opportunities on Deal Won", () => {
    expect(
      resolveSalesStageLabel({
        entityType: "opportunity",
        blueprintState: "won",
        opportunity: {
          ...opp,
          status: "won",
          blueprint_state: "won",
          custom_fields: {},
        } as Opportunity,
      }),
    ).toBe("Deal Won");
  });

  it("maps lead new/open to Lead Open", () => {
    expect(resolveSalesStageLabel({ entityType: "lead", blueprintState: "new" })).toBe(
      "Lead Open",
    );
    expect(resolveSalesStageLabel({ entityType: "lead", blueprintState: "open" })).toBe(
      "Lead Open",
    );
  });
});
