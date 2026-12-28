import { describe, expect, it } from "vitest";

import { assignUniquePosToItemPlanRows, type OvfItemPlanSplitRow } from "@/utils/ovf-stock";

function planRow(overrides: Partial<OvfItemPlanSplitRow> = {}): OvfItemPlanSplitRow {
  return {
    id: "row-1",
    product_name: "FG-120G",
    distributor_name: "REDINGTON LIMITED",
    distributor_vendor_id: null,
    distributor_state: "Haryana",
    source: "purchase_order",
    action: "create_po",
    api_line_index: 0,
    qty: 2,
    create_qty: 2,
    po_qty: 2,
    book_qty: 0,
    on_hand_qty: 0,
    allocated_qty: 0,
    in_stock: false,
    po_started: false,
    ...overrides,
  };
}

describe("assignUniquePosToItemPlanRows", () => {
  it("stamps an OVF PO onto the vendor line even when item-plan state differs", () => {
    const next = assignUniquePosToItemPlanRows(
      [planRow()],
      [
        {
          id: "po-423",
          vendor_name: "REDINGTON LIMITED",
          company_po_number: "CDT PO/26-27/423",
          source_of_supply: "Maharashtra",
          total_qty: 2,
          lines: [{ product_name: "FG-120G", quantity: 2 }],
        },
      ],
    );
    expect(next).toHaveLength(1);
    expect(next[0]?.linked_po_id).toBe("po-423");
    expect(next[0]?.linked_po_label).toBe("CDT PO/26-27/423");
    expect(next[0]?.po_started).toBe(true);
  });

  it("matches PO product names that were saved as name + description", () => {
    const next = assignUniquePosToItemPlanRows(
      [planRow()],
      [
        {
          id: "po-1",
          vendor_name: "REDINGTON LIMITED",
          company_po_number: "CDT PO/26-27/1",
          source_of_supply: "Haryana",
          total_qty: 2,
          lines: [{ product_name: "FG-120G - optics", quantity: 2 }],
        },
      ],
    );
    expect(next[0]?.linked_po_id).toBe("po-1");
  });

  it("does not steal a second vendor's PO", () => {
    const next = assignUniquePosToItemPlanRows(
      [planRow({ distributor_name: "ACME DISTRIBUTORS" })],
      [
        {
          id: "po-redington",
          vendor_name: "REDINGTON LIMITED",
          company_po_number: "CDT PO/26-27/423",
          source_of_supply: "Haryana",
          total_qty: 2,
          lines: [{ product_name: "FG-120G", quantity: 2 }],
        },
      ],
    );
    expect(next[0]?.linked_po_id).toBeFalsy();
  });
});
