import { describe, expect, it } from "vitest";

import type { PayslipRecord } from "@/types/payroll-management";
import { payslipFigures, payslipPdfContext, payslipProjection } from "@/utils/payslip-pdf";
import {
  looksFullMonthStructure,
  payslipDisplayNet,
  reconcilePayslipProration,
  repairPayslipNet,
} from "@/utils/payslip-proration";

function baseSlip(overrides: Partial<PayslipRecord> = {}): PayslipRecord {
  return {
    id: "s1",
    payslipCode: "PSL-000094",
    runId: "r1",
    employeeId: "emp-swati",
    employeeName: "Swati Katyal Dimri",
    employeeCode: "CDPL5379",
    month: "2026-12",
    monthLabel: "December 2026",
    department: "Finance",
    bankAccount: "",
    presentDays: 5,
    leaveDays: 0,
    unpaidLeaveDays: 0,
    periodDays: 30,
    payableDays: 23.5,
    lopDays: 6.5,
    lateCount: 0,
    earnings: [
      { label: "Basic", amount: 94000 },
      { label: "HRA", amount: 47000 },
      { label: "Special Allowance", amount: 14257 },
    ],
    deductions: [{ label: "Employee PF", amount: 3000 }],
    gross: 155257,
    totalDeductions: 3000,
    net: 152257,
    taxRegime: "new",
    generatedAt: "2026-12-31T00:00:00.000Z",
    ...overrides,
  };
}

describe("payslipDisplayNet / repairPayslipNet", () => {
  it("rebuilds list net when stored net is ₹0 but earnings exist", () => {
    const slip = baseSlip({
      earnings: [
        { label: "Basic", amount: 40500 },
        { label: "HRA", amount: 20250 },
        { label: "Special Allowance", amount: 5850 },
      ],
      deductions: [
        { label: "Employee PF", amount: 1800 },
        { label: "Tax", amount: 4780 },
      ],
      gross: 66600,
      totalDeductions: 6580,
      net: 0,
    });
    expect(payslipDisplayNet(slip)).toBe(60020);
    expect(repairPayslipNet(slip).net).toBe(60020);
  });
});

describe("looksFullMonthStructure", () => {
  it("does not treat LOP-prorated Basic 40,500 as full-month CTC", () => {
    const structure = { basic: 135000, hra: 67500, specialAllowance: 19500 };
    const earnings = [
      { label: "Basic", amount: 40500 },
      { label: "HRA", amount: 20250 },
      { label: "Special Allowance", amount: 5850 },
    ];
    expect(looksFullMonthStructure(earnings, 66600, structure, 9 / 30)).toBe(false);
    // Round-number heuristic alone must not win when structure proves proration.
    expect(looksFullMonthStructure(earnings, 66600, null, 9 / 30)).toBe(false);
  });

  it("still detects true full-month structure amounts under LOP days", () => {
    const structure = { basic: 135000, hra: 67500, specialAllowance: 19500 };
    const earnings = [
      { label: "Basic", amount: 135000 },
      { label: "HRA", amount: 67500 },
      { label: "Special Allowance", amount: 19500 },
    ];
    expect(looksFullMonthStructure(earnings, 222000, structure, 9 / 30)).toBe(true);
  });
});

describe("reconcilePayslipProration", () => {
  it("scales full-month structure earnings when LOP reduces payable days", () => {
    const fixed = reconcilePayslipProration(baseSlip(), {
      basic: 94000,
      hra: 47000,
      specialAllowance: 14257,
    });
    expect(fixed.gross).toBe(Math.round((155257 * 23.5) / 30));
    expect(fixed.net).toBe(fixed.gross - 3000);
    expect(fixed.earnings.find((r) => r.label === "Basic")?.amount).toBe(
      Math.round((94000 * 23.5) / 30),
    );
    expect(fixed.deductions.find((r) => /employee pf/i.test(r.label))?.amount).toBe(3000);
  });

  it("does not double-scale already prorated earnings", () => {
    const factor = 23.5 / 30;
    const prorated = baseSlip({
      earnings: [
        { label: "Basic", amount: Math.round(94000 * factor) },
        { label: "HRA", amount: Math.round(47000 * factor) },
        { label: "Special Allowance", amount: Math.round(14257 * factor) },
      ],
      gross: Math.round(155257 * factor),
      net: Math.round(155257 * factor) - 3000,
      totalDeductions: 3000,
    });
    const fixed = reconcilePayslipProration(prorated, {
      basic: 94000,
      hra: 47000,
      specialAllowance: 14257,
    });
    expect(fixed.gross).toBe(prorated.gross);
  });
});

describe("payslipFigures LOP repair", () => {
  it("shows prorated gross and keeps Other/Allowance out of total deductions", () => {
    const structure = { basic: 94000, hra: 47000, specialAllowance: 14257 };
    const figures = payslipFigures(baseSlip(), structure);
    expect(figures.monthlyGross).toBe(Math.round((155257 * 23.5) / 30));
    expect(figures.payableDays).toBe(23.5);
    expect(figures.lopDays).toBe(6.5);
    expect(figures.net).toBe(figures.monthlyGross - 3000);
    expect(figures.monthlyDeductions).toBe(3000);
    expect(figures.deductions.some((r) => /edli/i.test(r.label))).toBe(false);
    expect(figures.deductions.some((r) => /other/i.test(r.label))).toBe(false);
    expect(figures.employerEdli).toBe(125);
    expect(figures.employerAdmin).toBe(125);
    // Yearly figure still uses full-month rate × 12 (not shown on slip tables)
    expect(figures.yearlyGross).toBe(155257 * 12);
  });
});

describe("YTD + projection joining window", () => {
  it("aggregates prior months for the same employee code and projects full-month rate", () => {
    const nov = baseSlip({
      id: "s-nov",
      payslipCode: "PSL-000080",
      month: "2026-11",
      monthLabel: "November 2026",
      payableDays: 30,
      lopDays: 0,
      presentDays: 20,
      earnings: [
        { label: "Basic", amount: 94000 },
        { label: "HRA", amount: 47000 },
        { label: "Special Allowance", amount: 14257 },
      ],
      gross: 155257,
      totalDeductions: 3000,
      net: 152257,
    });
    const dec = baseSlip();
    const structure = { basic: 94000, hra: 47000, specialAllowance: 14257 };
    const ctx = payslipPdfContext(
      dec,
      [],
      [
        {
          id: "emp-swati",
          employeeCode: "CDPL5379",
          displayName: "Swati Katyal Dimri",
          joiningDate: "2026-08-10",
          departmentName: "Finance",
          designationName: "Key Account Manager",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "",
          companyName: "",
          extension: {
            employment: { joiningDate: "2026-08-10", employmentType: "permanent", location: "Delhi" },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: {},
          },
        } as never,
      ],
      [],
      [nov, dec],
      structure,
    );
    // Nov + Dec posted; Aug–Oct gap-filled at full recurring earn + EE ded into YTD.
    const decEarned = Math.round((155257 * 23.5) / 30);
    expect(ctx.missingMonths).toBe(3);
    expect(ctx.ytdEarnings).toBe(155257 + decEarned + 155257 * 3);
    expect(ctx.ytdDeductions).toBeGreaterThanOrEqual(3000 * 2);
    expect(ctx.ytdLabel.toLowerCase()).toContain("august");
    expect(ctx.projectionLabel.toLowerCase()).toContain("august");
    const figures = payslipFigures(dec, structure);
    const projection = payslipProjection(figures, ctx);
    // Remaining FY months only (gap already inside YTD).
    expect(projection.earnings).toBeGreaterThan(ctx.ytdEarnings ?? 0);
  });
});
