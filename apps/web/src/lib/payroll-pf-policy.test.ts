import { describe, expect, it } from "vitest";

import {
  DEFAULT_PAYROLL_PF_POLICY,
  structureOrPolicyPfRows,
} from "@/lib/payroll-pf-policy";

describe("structureOrPolicyPfRows", () => {
  const ctx = { monthlyBasic: 25000, cycleBasic: 20000, factor: 0.8 };

  it("uses salary-structure employee PF (prorated under Excel default pf_on_lop)", () => {
    const rows = structureOrPolicyPfRows(1296, DEFAULT_PAYROLL_PF_POLICY, ctx);
    // default pf_on_lop = percentage_of_pf_wage → 1296 × 0.8
    expect(rows).toEqual([{ label: "Employee PF", amount: 1037 }]);
  });

  it("keeps structure PF fixed when policy pf_on_lop is fixed", () => {
    const rows = structureOrPolicyPfRows(
      1296,
      { ...DEFAULT_PAYROLL_PF_POLICY, pf_on_lop: "fixed" },
      ctx,
    );
    expect(rows).toEqual([{ label: "Employee PF", amount: 1296 }]);
  });

  it("prorates structure PF when policy pf_on_lop is prorated", () => {
    const rows = structureOrPolicyPfRows(
      1800,
      { ...DEFAULT_PAYROLL_PF_POLICY, pf_on_lop: "prorated" },
      ctx,
    );
    expect(rows).toEqual([{ label: "Employee PF", amount: 1440 }]);
  });

  it("falls back to statutory % of cycle basic when structure PF is 0", () => {
    const rows = structureOrPolicyPfRows(0, DEFAULT_PAYROLL_PF_POLICY, ctx);
    // statutory_percent + percentage_of_pf_wage → cycleBasic 20000 × 12% = 2400
    expect(rows.some((r) => r.label === "Employee PF" && r.amount === 2400)).toBe(true);
  });
});
