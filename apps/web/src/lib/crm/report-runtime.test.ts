import { describe, expect, it } from "vitest";

import {
  applyReportFilters,
  applyReportSearch,
  draftsToFilters,
  formatRelativeUpdated,
  paginateReportRows,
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
});
