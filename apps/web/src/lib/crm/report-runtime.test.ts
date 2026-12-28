import { describe, expect, it } from "vitest";

import {
  formatReportPhoneZoho,
  isReportDateTimeColumn,
  parseReportDateValue,
} from "@/lib/crm/report-amount";
import {
  applyReportFilters,
  applyReportSearch,
  draftsToFilters,
  formatRelativeUpdated,
  mergePreservedOrder,
  moveListBlock,
  moveListItem,
  paginateReportRows,
  reportRowId,
  sortReportRows,
} from "@/lib/crm/report-runtime";

describe("report-runtime", () => {
  const rows = [
    { name: "Alpha", amount: 1000, city: "Delhi" },
    { name: "Beta", amount: 2500, city: "Mumbai" },
    { name: "Gamma", amount: 500, city: "Delhi" },
  ];

  it("filters with contains and AND", () => {
    const filtered = applyReportFilters(rows, [
      { field: "city", op: "eq", value: "Delhi" },
      { field: "name", op: "contains", value: "a" },
    ]);
    expect(filtered.map((r) => r.name)).toEqual(["Alpha", "Gamma"]);
  });

  it("searches across columns", () => {
    const hit = applyReportSearch(rows, [{ key: "name" }, { key: "city" }], "mum");
    expect(hit).toHaveLength(1);
    expect(hit[0]?.name).toBe("Beta");
  });

  it("sorts and paginates", () => {
    const sorted = sortReportRows(rows, "amount", "desc");
    expect(sorted[0]?.name).toBe("Beta");
    const page = paginateReportRows(sorted, 1, 2);
    expect(page.from).toBe(1);
    expect(page.to).toBe(2);
    expect(page.pageRows).toHaveLength(2);
  });

  it("formats relative updated", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    expect(formatRelativeUpdated(new Date("2026-12-14T11:59:30Z"), now)).toMatch(
      /less than a minute/i,
    );
  });

  it("skips incomplete drafts", () => {
    expect(
      draftsToFilters([
        { id: "1", field: "", op: "eq", value: "x" },
        { id: "2", field: "name", op: "is_empty", value: "" },
      ]),
    ).toEqual([{ field: "name", op: "is_empty", value: null }]);
  });

  it("filters by month and year", () => {
    const dated = [
      { name: "A", created_at: "2026-03-15T10:00:00Z" },
      { name: "B", created_at: "2026-04-01T10:00:00Z" },
      { name: "C", created_at: "2025-03-20T10:00:00Z" },
    ];
    expect(
      applyReportFilters(dated, [{ field: "created_at", op: "in_month", value: "2026-03" }]).map(
        (r) => r.name,
      ),
    ).toEqual(["A"]);
    expect(
      applyReportFilters(dated, [{ field: "created_at", op: "in_year", value: "2026" }]).map(
        (r) => r.name,
      ),
    ).toEqual(["A", "B"]);
  });

  it("reorders columns/rows and preserves selection blocks", () => {
    expect(moveListItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveListBlock(["a", "b", "c", "d"], ["b", "c"], "d")).toEqual(["a", "b", "c", "d"]);
    expect(moveListBlock(["a", "b", "c", "d"], ["a", "b"], "d")).toEqual(["c", "a", "b", "d"]);
    expect(mergePreservedOrder(["c", "a"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(reportRowId({ _record_id: "uuid-1" }, 9)).toBe("uuid-1");
    expect(reportRowId({}, 3)).toBe("row:3");
  });
});

describe("report Excel Zoho-style helpers", () => {
  it("classifies date vs datetime columns", () => {
    expect(isReportDateTimeColumn("created_at")).toBe(true);
    expect(isReportDateTimeColumn("updated_at")).toBe(true);
    expect(isReportDateTimeColumn("expected_closure_date")).toBe(false);
    expect(isReportDateTimeColumn("po_date")).toBe(false);
  });

  it("parses dates and formats phones like Zoho", () => {
    const d = parseReportDateValue("2026-12-20T09:01:00Z");
    expect(d).toBeInstanceOf(Date);
    expect(formatReportPhoneZoho("9867566032")).toBe("(986) 756-6032");
    expect(formatReportPhoneZoho("919867566032")).toBe("(986) 756-6032");
    expect(formatReportPhoneZoho("(986) 756-6032")).toBe("(986) 756-6032");
  });
});
