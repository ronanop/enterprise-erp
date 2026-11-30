import { describe, expect, it } from "vitest";

import {
  buildOrgChildrenByParent,
  buildReportingChildrenByParent,
  countDescendants,
  designationRank,
  pickDefaultOrgRoot,
  reportingForestRoots,
} from "@/lib/hr/org-chart-hierarchy";

function person(
  id: string,
  designation: string,
  managerId: string | null = null,
): {
  id: string;
  designation: string;
  first_name: string;
  last_name: string;
  reporting_manager_id: string | null;
} {
  return {
    id,
    designation,
    first_name: id,
    last_name: designation,
    reporting_manager_id: managerId,
  };
}

describe("designationRank", () => {
  it("ranks CEO above CFO above Head above IC", () => {
    expect(designationRank("CEO")).toBeLessThan(designationRank("CFO"));
    expect(designationRank("CFO")).toBeLessThan(designationRank("Accounts & Finance head"));
    expect(designationRank("Accounts & Finance head")).toBeLessThan(designationRank("Software Engineer"));
  });

  it("does not treat EA to CEO as the CEO root title", () => {
    expect(designationRank("EA to CEO")).toBeGreaterThan(designationRank("CEO"));
    expect(designationRank("EA to CEO")).toBe(80);
  });
});

describe("buildOrgChildrenByParent", () => {
  it("uses reporting manager as the primary link", () => {
    const rows = [
      person("ceo", "CEO"),
      person("cfo", "CFO", "ceo"),
      person("head", "Finance Head", "cfo"),
    ];
    const map = buildOrgChildrenByParent(rows);
    expect(map.get("ceo")?.map((c) => c.id)).toEqual(["cfo"]);
    expect(map.get("ceo")?.[0]?.kind).toBe("reporting");
    expect(map.get("cfo")?.map((c) => c.id)).toEqual(["head"]);
    expect(countDescendants("ceo", map)).toBe(2);
  });

  it("connects disconnected branches under the company root by designation", () => {
    const rows = [
      person("ceo", "CEO"),
      person("ea", "EA to CEO", "ceo"),
      person("purchase", "Senior Purchase Manager", "ceo"),
      // Disconnected finance branch (no path to CEO via reporting)
      person("finhead", "Accounts & Finance head"),
      person("acct", "Accountant", "finhead"),
      person("cfo", "CFO"),
    ];
    const map = buildOrgChildrenByParent(rows);
    expect(pickDefaultOrgRoot(rows, map)).toBe("ceo");

    const ceoKids = map.get("ceo") ?? [];
    const ceoKidIds = ceoKids.map((c) => c.id);
    expect(ceoKidIds).toEqual(expect.arrayContaining(["ea", "purchase"]));
    // Disconnected leaders should appear under CEO (directly or via closer superior).
    expect(ceoKidIds).toEqual(expect.arrayContaining(["cfo"]));
    const underCfo = (map.get("cfo") ?? []).some((c) => c.id === "finhead");
    const underCeo = ceoKidIds.includes("finhead");
    expect(underCfo || underCeo).toBe(true);
    // Full company should be reachable from CEO.
    expect(countDescendants("ceo", map)).toBe(rows.length - 1);
  });

  it("does not invent a cycle or self-parent", () => {
    const rows = [person("a", "Manager", "a"), person("b", "CEO")];
    const map = buildOrgChildrenByParent(rows);
    expect(map.get("a")?.some((c) => c.id === "a")).toBeFalsy();
    expect(pickDefaultOrgRoot(rows, map)).toBe("b");
  });

  it("does not dump unassigned ICs as flat designation children under the CEO", () => {
    const rows = [
      person("ceo", "CEO"),
      person("mgr", "Engineering Manager", "ceo"),
      person("ic1", "Software Engineer", "mgr"),
      person("orphan1", "Network Engineer"),
      person("orphan2", "SOC Analyst"),
      person("orphan3", "Support Engineer"),
    ];
    const map = buildOrgChildrenByParent(rows);
    const ceoKids = map.get("ceo") ?? [];
    expect(ceoKids.map((c) => c.id)).toEqual(["mgr"]);
    expect(ceoKids.every((c) => c.kind === "reporting")).toBe(true);
    expect((map.get("mgr") ?? []).map((c) => c.id)).toEqual(["ic1"]);

    const reportingOnly = buildReportingChildrenByParent(rows);
    const roots = reportingForestRoots(rows, reportingOnly).map((r) => r.id);
    expect(roots).toEqual(expect.arrayContaining(["ceo", "orphan1", "orphan2", "orphan3"]));
    expect(pickDefaultOrgRoot(rows, map)).toBe("ceo");
  });

  it("prefers the manager with the largest reporting tree as default root", () => {
    const rows = [
      person("ceo", "CEO"),
      person("vp", "VP Engineering", "ceo"),
      person("a", "Engineer", "vp"),
      person("b", "Engineer", "vp"),
      person("c", "Engineer", "vp"),
    ];
    const map = buildReportingChildrenByParent(rows);
    expect(pickDefaultOrgRoot(rows, map)).toBe("ceo");
    expect((map.get("vp") ?? []).map((c) => c.id).sort()).toEqual(["a", "b", "c"]);
  });
});
