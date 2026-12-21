import { beforeEach, describe, expect, it } from "vitest";

import type { PayslipRecord } from "@/types/payroll-management";
import {
  persistPayslipTaxAmounts,
  reconcilePayslipsAgainstApi,
} from "@/services/payroll-management-service";

const STORAGE_KEY = "erp_pay_payslips_v1";

function slip(partial: Partial<PayslipRecord> & Pick<PayslipRecord, "id" | "month">): PayslipRecord {
  return {
    payslipCode: partial.payslipCode || partial.id,
    runId: "run-1",
    employeeId: "emp-navin",
    employeeName: "Navin",
    employeeCode: "VPL5381",
    monthLabel: partial.month,
    department: "",
    bankAccount: "",
    presentDays: 0,
    leaveDays: 0,
    earnings: [{ label: "Basic", amount: partial.gross ?? 66600 }],
    deductions: [{ label: "Employee PF", amount: 1800 }],
    gross: 66600,
    totalDeductions: 1800,
    net: 64800,
    taxRegime: "new",
    status: "issued",
    generatedAt: "2026-08-01T00:00:00.000Z",
    ...partial,
  };
}

describe("payslip local cache poisoning guards", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
  });

  it("persistPayslipTaxAmounts does not write heuristic Tax into localStorage", () => {
    const aug = slip({
      id: "013",
      payslipCode: "PAYS-000013",
      month: "2026-08",
      deductions: [{ label: "Employee PF", amount: 1800 }],
      totalDeductions: 1800,
      net: 64800,
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify([aug]));
    persistPayslipTaxAmounts([{ slipId: "013", monthTds: 14539 }]);
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]") as PayslipRecord[];
    expect(stored).toHaveLength(1);
    expect(stored[0].deductions.some((d) => /tax|tds/i.test(d.label))).toBe(false);
    expect(stored[0].totalDeductions).toBe(1800);
    expect(stored[0].net).toBe(64800);
  });

  it("reconcilePayslipsAgainstApi prefers server slip and drops local injected Tax", () => {
    const api = slip({
      id: "013",
      payslipCode: "PAYS-000013",
      month: "2026-08",
      deductions: [{ label: "Employee PF", amount: 1800 }],
      totalDeductions: 1800,
      net: 64800,
      fySummary: {
        ytd: { earnings: 66600, deductions: 6580, net: 60020, tds: 4780, months: 1 },
        projection: { earnings: 1620600, deductions: 130710, net: 1489890, month_tds: 4780 },
        tax: { ytd_tds: 4780, ytd_tds_estimated: 4780, balance_tds: 111530, estimated_annual_tax: 116310 },
      },
    });
    const localPoisoned = slip({
      id: "013-local",
      payslipCode: "PAYS-000013",
      month: "2026-08",
      deductions: [
        { label: "Employee PF", amount: 1800 },
        { label: "Tax", amount: 14539 },
      ],
      totalDeductions: 16339,
      net: 50261,
      // no fySummary — old client inject
    });
    const merged = reconcilePayslipsAgainstApi([api], [localPoisoned]);
    expect(merged).toHaveLength(1);
    expect(merged[0].fySummary?.tax?.ytd_tds).toBe(4780);
    expect(merged[0].fySummary?.projection?.month_tds).toBe(4780);
    expect(merged[0].deductions.some((d) => d.label === "Tax" && d.amount === 14539)).toBe(false);
    expect(merged[0].totalDeductions).toBe(1800);
    expect(merged[0].net).toBe(64800);
  });

  it("reconcile keeps API fySummary when local is richer by deduction count", () => {
    const api = slip({
      id: "017",
      month: "2026-12",
      gross: 214600,
      net: 196139,
      totalDeductions: 18461,
      deductions: [
        { label: "Employee PF", amount: 3000 },
        { label: "Income Tax (TDS)", amount: 15461 },
      ],
      fySummary: {
        ytd: { earnings: 936100, deductions: 81114, net: 854986, tds: 68359, lop: 173900 },
        projection: { earnings: 1602100, deductions: 135185, net: 1466915 },
        tax: { ytd_tds: 68359, ytd_tds_estimated: 4780, balance_tds: 45071 },
      },
    });
    const local = slip({
      id: "017-local",
      month: "2026-12",
      gross: 214600,
      net: 196139,
      totalDeductions: 18461,
      deductions: [
        { label: "Employee PF", amount: 3000 },
        { label: "Income Tax (TDS)", amount: 15461 },
        { label: "Other / Allowance", amount: 1 },
      ],
    });
    const merged = reconcilePayslipsAgainstApi([api], [local]);
    expect(merged[0].fySummary?.ytd?.deductions).toBe(81114);
    expect(merged[0].fySummary?.tax?.ytd_tds).toBe(68359);
    expect(merged[0].fySummary?.ytd?.lop).toBe(173900);
  });
});
