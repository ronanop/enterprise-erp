import { describe, expect, it } from "vitest";

import type { PayslipRecord } from "@/types/payroll-management";
import { monthLabel } from "@/types/payroll-management";
import {
  buildPayslipView,
  createPayslipPdf,
  distributeExactRupees,
  payslipEstimatedTdsCopy,
  payslipFigures,
  payslipPdfContext,
  monthlyTdsByIncomeShare,
  payslipProjection,
  payslipRowAmount,
  resolveTotalWorkingDays,
  type PayslipPdfContext,
} from "@/utils/payslip-pdf";
import { calculatePf } from "@/lib/payroll-statutory";
import { tdsForTheYear } from "@/lib/salary-structure-excel";
import { formatInrPdf } from "@/utils/purchase-order-amount-words";

function slip(overrides: Partial<PayslipRecord> = {}): PayslipRecord {
  return {
    id: "slip-1",
    payslipCode: "PSL-1",
    runId: "run-1",
    employeeId: "emp-1",
    employeeName: "Asha Rao",
    month: "2025-12",
    monthLabel: "December 2025",
    department: "Engineering",
    bankAccount: "",
    presentDays: 21,
    leaveDays: 1,
    unpaidLeaveDays: 0,
    scheduledWorkingDays: 22,
    payableDays: 30,
    periodDays: 30,
    lopDays: 0,
    earnings: [
      { label: "Basic", amount: 30000 },
      { label: "HRA", amount: 15000 },
      { label: "Special Allowance", amount: 20000 },
      { label: "Bonus", amount: 5000 },
    ],
    deductions: [
      { label: "Employee PF", amount: 3600 },
      { label: "Employer PF", amount: 3600 },
      { label: "Professional Tax", amount: 200 },
    ],
    gross: 70000,
    totalDeductions: 3800,
    net: 66200,
    taxRegime: "new",
    generatedAt: "2025-12-31T00:00:00.000Z",
    ...overrides,
  };
}

function context(overrides: Partial<PayslipPdfContext> = {}): PayslipPdfContext {
  return {
    employeeCode: "E1",
    department: "Engineering",
    designation: "Engineer",
    location: "Pune",
    joiningDate: "01 Apr 2024",
    employmentType: "Permanent",
    pan: "ABCDE1234F",
    uan: "100",
    bankAccountNumber: "******1234",
    bankName: "HDFC Bank",
    ifsc: "HDFC0001",
    lateCount: "",
    paymentStatus: "Paid",
    entityName: "Cache Digitech",
    entityAddress: [],
    entityPan: "",
    entityTan: "",
    logoUrl: "",
    yearLabel: "April 2025 – March 2026",
    projectionLabel: "April 2025 – March 2026",
    missingMonths: 0,
    ytdLabel: "April 2025 – December 2025",
    ytdEarnings: 70000,
    ytdDeductions: 3800,
    ytdNet: 66200,
    ytdTds: null,
    ytdTdsEstimated: null,
    ytdPf: 3600,
    ytdProfessionalTax: 200,
    ytdLop: null,
    ytdMonths: 9,
    monthsLeft: 3,
    nextMonths: ["2026-01", "2026-02", "2026-03"],
    taxRegime: "new",
    ...overrides,
  };
}

describe("payslip company letterhead", () => {
  it("prints the company address, PAN, and TAN when the employee is not linked to a company", () => {
    const ctx = payslipPdfContext(slip(), [], [], [
      {
        id: "co-1",
        legalName: "Cache Digitech Pvt Ltd",
        companyName: "Cache Digitech",
        pan: "ABCDE1234F",
        tan: "PNEA12345B",
        logoUrl: "",
        addressLines: ["221B Baker Street", "Pune, Maharashtra, 411001"],
        fiscalStartMonth: 4,
      },
    ]);
    expect(ctx.entityName).toBe("Cache Digitech Pvt Ltd");
    expect(ctx.entityAddress).toEqual(["221B Baker Street", "Pune, Maharashtra, 411001"]);
    expect(ctx.entityPan).toBe("ABCDE1234F");
    expect(ctx.entityTan).toBe("PNEA12345B");
  });

  it("labels YTD through the payslip month and Annual Projection for the full FY", () => {
    const ctx = payslipPdfContext(slip({ month: "2026-11", monthLabel: "November 2026" }), [], [], [
      {
        id: "co-1",
        legalName: "Cache Digitech Pvt Ltd",
        companyName: "Cache Digitech",
        pan: "ABCDE1234F",
        tan: "PNEA12345B",
        logoUrl: "",
        addressLines: [],
        fiscalStartMonth: 4,
      },
    ]);
    expect(ctx.ytdLabel).toBe("April 2026 – November 2026");
    expect(ctx.yearLabel).toBe("April 2026 – March 2027");
  });
});

describe("payslipFigures", () => {
  it("uses scheduled working days and half-day 0.5 present/LOP display", () => {
    const figures = payslipFigures(
      slip({
        month: "2026-11",
        presentDays: 20.5,
        halfDays: 1,
        scheduledWorkingDays: 22,
        periodDays: 30,
        payableDays: 29.5,
        lopDays: 0.5,
        absentDays: 0,
        unpaidLeaveDays: 0,
      }),
    );
    expect(figures.salaryDays).toBe(30);
    expect(figures.totalWorkingDays).toBe(22);
    expect(figures.presentDays).toBe(20.5);
    expect(figures.lopDays).toBe(0.5);
    expect(figures.payableDays).toBe(29.5);
  });

  it("Total Working Days uses 21→20 cycle weekdays, never calendar 31", () => {
    // Nov 2026 pay cycle = 21 Oct – 20 Nov → 23 Mon–Fri (no RH in slip).
    expect(
      resolveTotalWorkingDays({
        month: "2026-11",
        scheduledWorkingDays: 0,
        weeklyOff: 0,
        holidays: 0,
      }),
    ).toBe(23);
    // Dec 2026 cycle = 21 Nov – 20 Dec → 20 weekdays.
    expect(
      resolveTotalWorkingDays({
        month: "2026-12",
        scheduledWorkingDays: 0,
        holidays: 0,
      }),
    ).toBe(20);

    const stale = payslipFigures(
      slip({
        month: "2026-11",
        presentDays: 31,
        scheduledWorkingDays: 0,
        periodDays: 31,
        payableDays: 31,
        lopDays: 0,
        holidays: 0,
      }),
    );
    expect(stale.totalWorkingDays).toBe(23);
    expect(stale.presentDays).toBe(23);
    expect(stale.payableDays).toBe(30);
    expect(stale.salaryDays).toBe(30);
  });

  it("annualizes recurring lines and keeps bonus as a one-time amount", () => {
    const figures = payslipFigures(slip());
    const basic = figures.earnings.find((row) => row.label === "Basic");
    const bonus = figures.earnings.find((row) => row.label === "Bonus");
    expect(figures.salaryDays).toBe(30);
    expect(figures.totalWorkingDays).toBe(22);
    expect(figures.payableDays).toBe(30);
    expect(basic?.yearly).toBe(360000);
    expect(bonus?.yearly).toBe(5000);
    expect(figures.yearlyGross).toBe(65000 * 12 + 5000);
    expect(figures.deductions.map((row) => row.label)).toEqual([
      "Employee PF",
      "Professional Tax",
    ]);
    // Total Deduction (B) stays employee-only; no Other / Allowance row.
    expect(figures.monthlyDeductions).toBe(3800);
    expect(figures.deductions.some((row) => /edli/i.test(row.label))).toBe(false);
    // Dec 2025 ceiling ₹15k → ER 12% (EPS+EPF) = 1800 (ignore stale labeled 3600)
    expect(figures.employerPf).toBe(1800);
    expect(figures.employerEdli).toBe(75);
    expect(figures.employerAdmin).toBe(75);
    expect(figures.employerContribution).toBe(1800 + figures.employerEsi);
    expect(figures.costToCompany).toBe(70000 + figures.employerContribution);
    expect(figures.employerEps).toBeGreaterThanOrEqual(0);
    expect(figures.net).toBe(66200);
    expect(figures.lopAmount).toBe(0);
  });

  it("hides bonus when the salary split already equals gross", () => {
    const figures = payslipFigures(
      slip({
        earnings: [
          { label: "Basic", amount: 30000 },
          { label: "HRA", amount: 15000 },
          { label: "Special Allowance", amount: 20000 },
          { label: "Bonus", amount: 5000 },
        ],
        gross: 65000,
        totalDeductions: 3600,
        net: 61400,
        deductions: [{ label: "Employee PF", amount: 3600 }],
      }),
    );
    expect(figures.earnings.map((row) => row.label)).toEqual(["Basic", "HRA", "Special Allowance"]);
    expect(figures.monthlyGross).toBe(65000);
  });

  it("keeps posted earned amounts so slip net matches list net (no LOP invent)", () => {
    const factor = 29 / 30;
    const gross = Math.round(65000 * factor);
    const net = gross - 3600;
    const figures = payslipFigures(
      slip({
        payableDays: 29,
        lopDays: 1,
        earnings: [
          { label: "Basic", amount: Math.round(30000 * factor) },
          { label: "HRA", amount: Math.round(15000 * factor) },
          { label: "Special Allowance", amount: Math.round(20000 * factor) },
        ],
        deductions: [{ label: "Employee PF", amount: 3600 }],
        gross,
        totalDeductions: 3600,
        net,
      }),
    );
    expect(figures.monthlyGross).toBe(
      Math.round(30000 * factor) + Math.round(15000 * factor) + Math.round(20000 * factor),
    );
    // Gap vs full-month rate for yearly/projection — not a Leave Without Pay deduction line.
    expect(figures.lopAmount).toBeGreaterThan(0);
    expect(figures.deductions.some((row) => /leave without pay/i.test(row.label))).toBe(false);
    expect(figures.net).toBe(net);
    expect(figures.payableDays).toBe(29);
  });
});

describe("payslip pdf", () => {
  it("keeps one payslip on a single page without the breakup charts", () => {
    const doc = createPayslipPdf(
      slip({
        earnings: [
          { label: "Basic", amount: 30000 },
          { label: "HRA", amount: 15000 },
          { label: "Special Allowance", amount: 5000 },
          { label: "Conveyance", amount: 3200 },
          { label: "Medical", amount: 1250 },
        ],
        deductions: [
          { label: "Employee PF", amount: 3600 },
          { label: "Professional Tax", amount: 200 },
          { label: "Leave without pay (4 days)", amount: 7500 },
        ],
        gross: 54450,
        totalDeductions: 11300,
        net: 43150,
        lopDays: 4,
        payableDays: 26,
      }),
      context({
        entityAddress: ["Line 1", "Line 2", "Pune, Maharashtra, 411001"],
        entityPan: "ABCDE1234F",
        entityTan: "PNEA12345B",
        nextMonths: ["2026-01", "2026-02", "2026-03"],
      }),
    );
    expect(doc.getNumberOfPages()).toBe(1);
    const raw = doc.output();
    expect(raw).toContain("Payslip For the Month");
    expect(raw).toContain("Employee Net Pay");
    expect(raw).toContain("NET PAYABLE SALARY");
    expect(raw).toContain("EARNINGS \\(A\\)");
    expect(raw).toContain("DEDUCTIONS \\(B\\)");
    expect(raw).toContain("MONTHLY");
    expect(raw).toContain("Net Payable Days");
    expect(raw).toContain("LOP Days");
  });
});

describe("payslipProjection", () => {
  it("adds the recurring structure for remaining FY months only", () => {
    const figures = payslipFigures(slip());
    const projection = payslipProjection(figures, context());
    // YTD 70k + 65k recurring × 3 remaining months (bonus is one-time, not in recurring).
    expect(projection.earnings).toBe(70000 + 65000 * 3);
    expect(projection.net).toBe(projection.earnings - projection.deductions);
    expect(projection.nextNet).toBe((65000 - 3800) * 3);
  });

  it("starts projection at June for a June joiner (Jun–Mar, not full FY)", () => {
    const figures = payslipFigures(
      slip({
        month: "2026-11",
        earnings: [
          { label: "Basic", amount: 46800 },
          { label: "HRA", amount: 23400 },
          { label: "Special Allowance", amount: 7800 },
        ],
        deductions: [{ label: "Employee PF", amount: 1800 }],
        gross: 78000,
        totalDeductions: 1800,
        net: 76200,
      }),
    );
    const ctx = context({
      ytdEarnings: 78000 * 6, // Jun–Nov actual
      ytdDeductions: 1800 * 6,
      ytdNet: 76200 * 6,
      ytdMonths: 6,
      monthsLeft: 4, // Dec–Mar
      missingMonths: 0,
      projectionLabel: "June 2026 – March 2027",
    });
    const projection = payslipProjection(figures, ctx, "new");
    expect(projection.earnings).toBe(780000); // Jun–Mar = 10 × 78k
    expect(projection.earnings).not.toBe(78000 * 12);
  });

  it("fills employer PF from Excel 13% of PF wage (not fixed ₹1900)", () => {
    // Default slip month 2025-12 → ceiling ₹15,000; wage Basic+Special (+50% rule) = code wages
    const figures = payslipFigures(
      slip({
        earnings: [
          { label: "Basic", amount: 16920 },
          { label: "HRA", amount: 8460 },
          { label: "Special Allowance", amount: 2820 },
        ],
        deductions: [{ label: "Employee PF", amount: 1800 }],
        gross: 28200,
        totalDeductions: 1800,
        net: 26400,
      }),
    );
    expect(figures.employerPf).toBe(1800);
    // Code wages ≤ ₹21k → ESI employer applies (CEIL)
    expect(figures.employerEsi).toBeGreaterThan(0);
    expect(figures.costToCompany).toBe(28200 + 1800 + figures.employerEsi);
  });

  it("uses ₹25k ceiling for employer PF after 17 Sep 2026", () => {
    const figures = payslipFigures(
      slip({
        month: "2026-11",
        earnings: [
          { label: "Basic", amount: 120000 },
          { label: "HRA", amount: 60000 },
          { label: "Special Allowance", amount: 17000 },
        ],
        deductions: [{ label: "Employee PF", amount: 3000 }],
        gross: 197000,
        totalDeductions: 3000,
        net: 194000,
      }),
    );
    // CTC employer = 12% (EPS+EPF) = 3000; Admin remapped to Other/Allowance (not in CTC / Net)
    expect(figures.employerPf).toBe(3000);
    expect(figures.employerEps).toBe(2083);
    expect(figures.employerEpf).toBe(917);
    expect(figures.employerEdli).toBe(125);
    expect(figures.employerAdmin).toBe(125);
    expect(figures.deductions.some((row) => /edli/i.test(row.label))).toBe(false);
    expect(figures.deductions.some((row) => /other/i.test(row.label))).toBe(false);
    expect(figures.monthlyDeductions).toBe(3000);
    expect(figures.employerEps + figures.employerEpf).toBe(3000);
    expect(
      figures.employerEps +
        figures.employerEpf +
        figures.employerEdli +
        figures.employerAdmin,
    ).toBe(3250);
    expect(figures.employerContribution).toBe(3000 + figures.employerEsi);
    expect(figures.costToCompany).toBe(197000 + 3000);
  });

  it("counts no-slip months since joining in projection (Scenario A)", () => {
    const figures = payslipFigures(
      slip({
        month: "2026-11",
        earnings: [
          { label: "Basic", amount: 120000 },
          { label: "HRA", amount: 60000 },
          { label: "Special Allowance", amount: 17000 },
        ],
        deductions: [{ label: "Employee PF", amount: 1800 }],
        gross: 193717,
        totalDeductions: 1800,
        net: 191917,
        payableDays: 29.5,
        periodDays: 30,
        lopDays: 0.5,
      }),
    );
    // Full-month restore → recurring 197000; YTD is actual Nov only.
    const ctx = context({
      ytdEarnings: 193717,
      ytdDeductions: 5083,
      ytdNet: 191917,
      ytdTds: null,
      ytdPf: 1800,
      ytdLop: 3283,
      ytdMonths: 1,
      monthsLeft: 4,
      nextMonths: ["2026-12", "2027-01", "2027-02"],
      yearLabel: "April 2026 – March 2027",
      ytdLabel: "April 2026 – November 2026",
    });
    const projection = payslipProjection(figures, ctx, "new");
    expect(projection.earnings).toBe(193717 + 197000 * 4);
    expect(projection.earnings).not.toBe(2360717);
    expect(projection.tax.estimatedAnnualTax).not.toBe(282286);
    expect(projection.tax.annualGross).toBe(projection.earnings);
    expect(ctx.nextMonths).toHaveLength(3);
    expect(projection.nextTdsSchedule).toHaveLength(3);
  });

  it("aggregates YTD from multiple processed slips (Scenario B)", () => {
    const nov = slip({
      id: "nov",
      month: "2026-11",
      monthLabel: "November 2026",
      status: "issued",
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
      deductions: [
        { label: "Employee PF", amount: 1800 },
        { label: "Income Tax (TDS)", amount: 56458 },
      ],
      gross: 193717,
      totalDeductions: 58258,
      net: 135459,
      payableDays: 29.5,
      periodDays: 30,
      lopDays: 0.5,
    });
    const prior = ["2026-08", "2026-09", "2026-10"].map((month, index) =>
      slip({
        id: `m-${index}`,
        month,
        monthLabel: month,
        status: "issued",
        earnings: [
          { label: "Basic", amount: 120000 },
          { label: "HRA", amount: 60000 },
          { label: "Special Allowance", amount: 17000 },
        ],
        deductions: [
          { label: "Employee PF", amount: 1800 },
          { label: "Income Tax (TDS)", amount: 10000 },
        ],
        gross: 197000,
        totalDeductions: 11800,
        net: 185200,
      }),
    );
    const ctx = payslipPdfContext(
      nov,
      [],
      [
        {
          id: "emp-1",
          employeeCode: "VPL5381",
          firstName: "Navin",
          lastName: "Nair",
          companyId: "co-1",
          joiningDate: "2026-08-11",
          extension: {
            employment: { joiningDate: "2026-08-11", employmentType: "permanent", location: "Delhi" },
            governmentIds: { pan: "", uan: "" },
            bank: {},
            companyBank: {},
            salary: { incomeTaxRegime: "new" },
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Vyuha.AI",
          companyName: "Vyuha.AI",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      [...prior, nov],
    );
    expect(ctx.ytdMonths).toBe(4);
    expect(ctx.ytdEarnings).toBe(197000 * 3 + 193717);
    expect(ctx.ytdTds).toBe(10000 * 3 + 56458);
    expect(ctx.monthsLeft).toBe(4);
    // Next Months TDS table capped at 3 (full FY remainder still in monthsLeft).
    expect(ctx.nextMonths).toEqual(["2026-12", "2027-01", "2027-02"]);
    // Joined 11 Aug 2026 → projection/YTD labels start August, not April.
    expect(ctx.projectionLabel).toBe("August 2026 – March 2027");
    expect(ctx.ytdLabel).toBe("August 2026 – November 2026");
    expect(ctx.missingMonths).toBe(0);
  });

  it("projects remaining months from posted earned gross without inventing LOP (Scenario C)", () => {
    const factor = 29.5 / 30;
    const high = slip({
      month: "2026-11",
      earnings: [
        { label: "Basic", amount: Math.round(120000 * factor) },
        { label: "HRA", amount: Math.round(60000 * factor) },
        { label: "Special Allowance", amount: Math.round(17000 * factor) },
      ],
      deductions: [{ label: "Employee PF", amount: 1800 }],
      gross: Math.round(197000 * factor),
      totalDeductions: 1800,
      net: Math.round(197000 * factor) - 1800,
      payableDays: 29.5,
      periodDays: 30,
      lopDays: 0.5,
    });
    const figures = payslipFigures(high);
    expect(figures.net).toBe(high.net);
    // lopAmount is the full-month vs earned gap for projection/yearly — not a deduction line.
    expect(figures.deductions.some((row) => /leave without pay/i.test(row.label))).toBe(false);
    const recurring =
      Math.round(120000 * factor) + Math.round(60000 * factor) + Math.round(17000 * factor);
    expect(figures.monthlyGross).toBe(recurring);
    const ctx = context({
      ytdEarnings: high.gross,
      ytdDeductions: 1800,
      ytdNet: high.net,
      ytdTds: null,
      ytdLop: 0,
      ytdMonths: 1,
      monthsLeft: 4,
      nextMonths: ["2026-12", "2027-01", "2027-02", "2027-03"],
    });
    const projection = payslipProjection(figures, ctx, "new");
    // YTD earned + full-month recurring × remaining (unscale LOP month for future pay).
    const fullMonthRecurring = Math.round(recurring / factor);
    expect(projection.earnings).toBe(high.gross + fullMonthRecurring * 4);
  });

  it("injects TDS into Deduction (B) and fills tax summary from projected gross", () => {
    const high = slip({
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
      deductions: [{ label: "Employee PF", amount: 1800 }],
      gross: 197000,
      totalDeductions: 1800,
      net: 195200,
      taxRegime: "new",
      month: "2026-09",
    });
    // YTD already has several posted months so projected gross clears the new-regime rebate.
    const ctx = context({
      ytdEarnings: 197000 * 5,
      ytdDeductions: 1800 * 5,
      ytdNet: 195200 * 5,
      ytdTds: null,
      ytdPf: 1800 * 5,
      ytdLop: null,
      ytdMonths: 5,
      monthsLeft: 6,
      nextMonths: ["2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"],
      yearLabel: "April 2026 – March 2027",
      ytdLabel: "April 2026 – September 2026",
    });
    const { figures, projection } = buildPayslipView(high, ctx);
    // Computed Tax is in Deduction (B) and folded into Net Payable (Gross − B).
    expect(figures.deductions.some((row) => row.label === "Tax")).toBe(true);
    expect(figures.monthlyDeductions).toBe(1800 + projection.monthTds);
    expect(figures.net).toBe(high.net - projection.monthTds);
    expect(figures.net).toBe(figures.monthlyGross - figures.monthlyDeductions);
    expect(projection.earnings).toBe(197000 * 5 + 197000 * 6);
    expect(projection.monthTds).toBeGreaterThan(0);
    expect(projection.tax.annualGross).toBe(projection.earnings);
    expect(projection.tax.standardDeduction).toBe(75000);
    expect(projection.tax.hraExemption).toBe(0);
    expect(projection.tax.section80C).toBe(0);
    expect(projection.tax.section80D).toBe(0);
    expect(projection.tax.taxableIncome).toBe(Math.max(0, projection.earnings - 75000));
    expect(projection.tax.estimatedAnnualTax).toBe(tdsForTheYear(projection.earnings));
    expect(projection.tdsYear).toBe(projection.tax.estimatedAnnualTax);
  });

  it("keeps an existing TDS line and uses it for YTD / balance (Scenario D)", () => {
    const withTds = slip({
      earnings: [
        { label: "Basic", amount: 30000 },
        { label: "HRA", amount: 15000 },
        { label: "Special Allowance", amount: 20000 },
      ],
      deductions: [
        { label: "Employee PF", amount: 3600 },
        { label: "Professional Tax", amount: 200 },
        { label: "Income Tax (TDS)", amount: 8750 },
      ],
      gross: 65000,
      totalDeductions: 12550,
      net: 52450,
      taxRegime: "old",
    });
    const ctx = context({
      ytdEarnings: 720000,
      ytdDeductions: 128804,
      ytdNet: 591196,
      ytdTds: 78750,
      ytdPf: 32400,
      ytdMonths: 9,
      monthsLeft: 3,
      nextMonths: ["2026-01", "2026-02", "2026-03"],
      taxRegime: "old",
    });
    const { figures, projection } = buildPayslipView(withTds, ctx);
    expect(figures.deductions.filter((row) => /^tax$/i.test(row.label))).toHaveLength(1);
    expect(figures.deductions.some((row) => /edli/i.test(row.label))).toBe(false);
    expect(projection.monthTds).toBe(8750);
    expect(projection.tax.ytdTds).toBe(78750);
    expect(projection.tax.standardDeduction).toBe(50000);
    expect(projection.tax.section80C).toBeGreaterThan(0);
    expect(projection.tax.estimatedAnnualTax).toBe(projection.tdsYear);
    expect(projection.tax.balanceTds).toBe(
      Math.max(0, projection.tax.estimatedAnnualTax - 78750),
    );
    // Next Months TDS total equals Balance TDS exactly (no ceil×n drift).
    expect(projection.nextTds).toBe(projection.tax.balanceTds);
    const schedule = distributeExactRupees(projection.tax.balanceTds, 3);
    expect(schedule.reduce((a, b) => a + b, 0)).toBe(projection.tax.balanceTds);
  });

  it("excludes void/draft slips from YTD (Scenario F)", () => {
    const current = slip({
      id: "ok",
      month: "2026-11",
      status: "issued",
      gross: 193717,
      totalDeductions: 1800,
      net: 191917,
      deductions: [{ label: "Employee PF", amount: 1800 }],
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
    });
    const voided = slip({
      id: "void",
      month: "2026-10",
      status: "void",
      gross: 197000,
      totalDeductions: 1800,
      net: 195200,
      deductions: [{ label: "Employee PF", amount: 1800 }],
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
    });
    const draft = slip({
      id: "draft",
      month: "2026-09",
      status: "draft",
      gross: 197000,
      totalDeductions: 1800,
      net: 195200,
      deductions: [{ label: "Employee PF", amount: 1800 }],
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
    });
    const ctx = payslipPdfContext(current, [], [], [{
      id: "co-1",
      legalName: "Co",
      companyName: "Co",
      pan: "",
      tan: "",
      logoUrl: "",
      addressLines: [],
      fiscalStartMonth: 4,
    }], [voided, draft, current]);
    // Draft/void months are not gap-filled; FY months with no slip at all are.
    // Apr–Aug missing (Sep draft, Oct void, Nov issued) → 5 gap months.
    expect(ctx.missingMonths).toBe(5);
    expect(ctx.ytdMonths).toBe(1 + 5);
    expect(ctx.ytdEarnings).toBe(193717 + 197000 * 5);
    // Gap months also get recurring EE deductions (PF 1800).
    expect(ctx.ytdDeductions).toBe(1800 + 1800 * 5);
    expect(ctx.ytdNet).toBe(191917 + (197000 - 1800) * 5);
  });

  it("shows display-only Tax and gap-fills YTD for Aug joiner with Nov-only slip", () => {
    const nov = slip({
      id: "navin-nov",
      employeeCode: "VPL5381",
      employeeName: "Navin Narayanan Nair",
      month: "2026-11",
      monthLabel: "November 2026",
      status: "issued",
      gross: 197000,
      totalDeductions: 3000,
      net: 194000,
      deductions: [{ label: "Employee PF", amount: 3000 }],
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
    });
    const ctx = payslipPdfContext(
      nov,
      [],
      [
        {
          id: "emp-navin",
          employeeCode: "VPL5381",
          displayName: "Navin Narayanan Nair",
          joiningDate: "2026-08-11",
          departmentName: "Technical",
          designationName: "VP AI Practice",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "co-1",
          companyName: "Co",
          extension: {
            employment: {
              joiningDate: "2026-08-11",
              employmentType: "permanent",
              location: "Delhi",
            },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: {},
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Co",
          companyName: "Co",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      [nov],
    );
    expect(ctx.missingMonths).toBe(3); // Aug–Oct
    expect(ctx.ytdEarnings).toBe(197000 + 197000 * 3);
    expect(ctx.ytdDeductions).toBe(3000 + 3000 * 3);
    expect(ctx.ytdPf).toBe(3000 * 4);
    expect(ctx.ytdNet).toBe(194000 + (197000 - 3000) * 3);
    const view = buildPayslipView(nov, ctx);
    const { figures, projection } = view;
    expect(figures.deductions.some((row) => row.label === "Tax")).toBe(true);
    const other = figures.deductions.find((row) => /other/i.test(row.label));
    expect(other?.label).toBe("Other / Allowance (none)");
    expect(other?.blank).toBe(true);
    expect(payslipRowAmount(other!, (n) => `Rs. ${n}`)).toBe("");
    expect(figures.deductions[figures.deductions.length - 1]).toBe(other);
    expect(figures.monthlyDeductions).toBe(3000 + projection.monthTds);
    expect(figures.net).toBe(194000 - projection.monthTds);
    expect(projection.monthTds).toBeGreaterThan(0);
    expect(projection.earnings).toBe((ctx.ytdEarnings ?? 0) + 197000 * 4);
    // YTD Total Deductions = 4 months PF + this month's Tax; Projected = YTD + 4×PF + balance TDS.
    expect(view.ytdDeductions).toBe(12000 + projection.monthTds);
    expect(view.ytdNet).toBe((ctx.ytdNet ?? 0) - projection.monthTds);
    expect(projection.deductions).toBe(
      (view.ytdDeductions ?? 0) + 3000 * 4 + projection.tax.balanceTds,
    );
    expect(projection.net).toBe(projection.earnings - projection.deductions);
  });

  it("keeps the Tax row (₹0) on a low-pay month and orders PF, Tax, Other / Allowance", () => {
    const low = slip({
      gross: 13133,
      totalDeductions: 1096,
      net: 12037,
      deductions: [{ label: "Employee PF", amount: 1096 }],
      earnings: [
        { label: "Basic", amount: 8000 },
        { label: "HRA", amount: 4000 },
        { label: "Special Allowance", amount: 1133 },
      ],
    });
    const { figures, projection } = buildPayslipView(
      low,
      context({ monthsLeft: 6, ytdEarnings: 998108, ytdFromApi: false }),
    );
    expect(projection.monthTds).toBe(0);
    const labels = figures.deductions.map((row) => row.label);
    expect(labels).toEqual(["Employee PF", "Tax", "Other / Allowance (none)"]);
    expect(figures.deductions.find((row) => row.label === "Tax")?.monthly).toBe(0);
    expect(figures.monthlyDeductions).toBe(1096);
  });

  it("computes month TDS as this month's income share of the balance tax", () => {
    // Low-pay month: net before TDS 12,037 < 20,000 → TDS 0, balance deferred.
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 235320,
        currentMonthGross: 13133,
        futureGrossPool: 6 * 196995,
        mandatoryDeductions: 1096,
      }),
    ).toBe(0);
    // Net 23,200 (>= 20,000) → income share applies.
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 235320,
        currentMonthGross: 25000,
        futureGrossPool: 6 * 196995,
        mandatoryDeductions: 1800,
      }),
    ).toBe(4875); // 235,320 × 25,000 ÷ (25,000 + 11,81,970) = 4,874.6 → 4,875
    // Last month (March): low-pay rule off, full balance (capped at gross - mandatory).
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 15000,
        currentMonthGross: 15000,
        futureGrossPool: 0,
        mandatoryDeductions: 1800,
        isLastMonth: true,
      }),
    ).toBe(13200);
    // Full-pay month == balance / (months left + 1).
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 70000,
        currentMonthGross: 100000,
        futureGrossPool: 600000,
        mandatoryDeductions: 1800,
      }),
    ).toBe(10000);
    // Guardrail (last month): never more than gross - mandatory deductions.
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 50000,
        currentMonthGross: 20000,
        futureGrossPool: 0,
        mandatoryDeductions: 1800,
        isLastMonth: true,
      }),
    ).toBe(18200);
    expect(
      monthlyTdsByIncomeShare({
        balanceTax: 91000,
        currentMonthGross: 25000,
        futureGrossPool: 1350000,
        mandatoryDeductions: 1800,
      }),
    ).toBe(1655);
  });

  it("prefers backend fySummary over client recalculation", () => {
    const withApi = slip({
      fySummary: {
        ytd: {
          earnings: 784717,
          deductions: 72000,
          net: 712717,
          tds: 86000,
          pf_employee: 7200,
          lop: 3283,
          months: 4,
        },
        projection: {
          earnings: 1572717,
          deductions: 200000,
          net: 1372717,
          tds_year: 108844,
          month_tds: 20000,
          balance_months: 4,
          remaining_tds_total: 80000,
          remaining_net_total: 400000,
          next_months: ["2026-12", "2027-01", "2027-02", "2027-03"],
          next_month_tds: 20000,
        },
        tax: {
          regime: "new",
          annual_gross: 1572717,
          standard_deduction: 75000,
          hra_exemption: 0,
          section_80c: 0,
          section_80d: 0,
          taxable_income: 1497717,
          estimated_annual_tax: 108844,
          ytd_tds: 86000,
          balance_tds: 22844,
        },
      },
    });
    const { projection } = buildPayslipView(withApi, context({ monthsLeft: 4 }));
    expect(projection.earnings).toBe(1572717);
    expect(projection.tax.estimatedAnnualTax).toBe(108844);
    expect(projection.monthTds).toBe(20000);
    expect(projection.nextTds).toBe(22844);
    // Schedule shows next 3 installments only; full Balance TDS stays on nextTds.
    const full = distributeExactRupees(22844, 4);
    expect(projection.nextTdsSchedule).toEqual(full.slice(0, 3));
    expect((projection.nextTdsSchedule ?? []).reduce((a, b) => a + b, 0)).toBe(
      full.slice(0, 3).reduce((a, b) => a + b, 0),
    );
  });
});

describe("distributeExactRupees", () => {
  it("sums exactly to Balance TDS with no ceil drift", () => {
    expect(distributeExactRupees(22844, 4).reduce((a, b) => a + b, 0)).toBe(22844);
    expect(distributeExactRupees(100, 3)).toEqual([34, 33, 33]);
    expect(distributeExactRupees(0, 5)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe("Sep 2026 split-month PF period inputs", () => {
  it("uses cycle periodStart/periodEnd (21→20) not calendar Sep 1–30", () => {
    const wage = 137000;
    const cycle = calculatePf(wage, "2026-08-21", "2026-09-20", 30);
    const calendar = calculatePf(wage, "2026-09-01", "2026-09-30", 30);
    expect(cycle.eePf).not.toBe(calendar.eePf);
    const figures = payslipFigures(
      slip({
        month: "2026-09",
        periodStart: "2026-08-21",
        periodEnd: "2026-09-20",
        payableDays: 30,
        periodDays: 30,
        earnings: [
          { label: "Basic", amount: 120000 },
          { label: "HRA", amount: 60000 },
          { label: "Special Allowance", amount: 17000 },
        ],
        deductions: [{ label: "Employee PF", amount: cycle.eePf }],
        gross: 197000,
        totalDeductions: cycle.eePf,
        net: 197000 - cycle.eePf,
        employerContribution: cycle.erEps + cycle.erEpf,
      }),
    );
    // Employer EPS+EPF on the slip must match cycle-period calculatePf, not calendar month.
    expect(figures.employerEps + figures.employerEpf).toBe(cycle.erEps + cycle.erEpf);
    expect(figures.employerEps + figures.employerEpf).not.toBe(
      calendar.erEps + calendar.erEpf,
    );
  });
});

describe("YTD Tax label + Net/Deduction (B) consistency", () => {
  it("includes renamed Tax label in YTD TDS rollup", () => {
    const aug = slip({
      id: "a",
      employeeCode: "VPL5381",
      month: "2026-08",
      status: "issued",
      gross: 131333,
      totalDeductions: 1800,
      net: 129533,
      deductions: [{ label: "Employee PF", amount: 1800 }],
    });
    const sep = slip({
      id: "b",
      employeeCode: "VPL5381",
      month: "2026-09",
      status: "issued",
      gross: 197000,
      totalDeductions: 11955,
      net: 185045,
      deductions: [
        { label: "Employee PF", amount: 1955 },
        { label: "Tax", amount: 10000 },
      ],
    });
    const oct = slip({
      id: "c",
      employeeCode: "VPL5381",
      month: "2026-10",
      status: "issued",
      gross: 197000,
      totalDeductions: 23000,
      net: 174000,
      deductions: [
        { label: "Employee PF", amount: 3000 },
        { label: "Tax", amount: 20000 },
      ],
    });
    const ctx = payslipPdfContext(
      oct,
      [],
      [
        {
          id: "emp-1",
          employeeCode: "VPL5381",
          displayName: "Navin",
          joiningDate: "2026-08-11",
          departmentName: "Technical",
          designationName: "VP",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "co-1",
          companyName: "Co",
          extension: {
            employment: { joiningDate: "2026-08-11", employmentType: "permanent", location: "Delhi" },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: { incomeTaxRegime: "new" },
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Co",
          companyName: "Co",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      [aug, sep, oct],
    );
    expect(ctx.ytdTds).toBe(10000 + 20000);
  });

  it("keeps Net Payable = Gross − Deduction (B) when Tax is posted", () => {
    const withTax = slip({
      month: "2026-10",
      gross: 197000,
      totalDeductions: 23000,
      net: 174000,
      deductions: [
        { label: "Employee PF", amount: 3000 },
        { label: "Income Tax (TDS)", amount: 20000 },
      ],
      earnings: [
        { label: "Basic", amount: 120000 },
        { label: "HRA", amount: 60000 },
        { label: "Special Allowance", amount: 17000 },
      ],
    });
    const { figures } = buildPayslipView(withTax, context({ monthsLeft: 5, ytdTds: 30000 }));
    expect(figures.deductions.some((row) => row.label === "Tax")).toBe(true);
    expect(figures.monthlyDeductions).toBe(23000);
    expect(figures.net).toBe(figures.monthlyGross - figures.monthlyDeductions);
  });
});

describe("VPL5381 Aug–Dec 2026 YTD TDS cumulative", () => {
  const taxes = [4967, 16729, 19517, 21894, 26840] as const;
  const months = ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"] as const;

  function navinSlips(): PayslipRecord[] {
    return months.map((month, i) => {
      const tax = taxes[i];
      const pf = month === "2026-08" ? 1800 : month === "2026-09" ? 1955 : 3000;
      const gross = month === "2026-08" ? 71612 : 222000;
      return slip({
        id: `navin-${month}`,
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        employeeName: "Navin Narayanan Nair",
        month,
        monthLabel: monthLabel(month),
        status: "issued",
        gross,
        totalDeductions: pf + tax,
        net: gross - pf - tax,
        deductions: [
          { label: "Employee PF", amount: pf },
          { label: "Tax", amount: tax },
        ],
        earnings: [
          { label: "Basic", amount: Math.round(gross * 0.55) },
          { label: "HRA", amount: Math.round(gross * 0.27) },
          { label: "Special Allowance", amount: gross - Math.round(gross * 0.55) - Math.round(gross * 0.27) },
        ],
        periodStart:
          month === "2026-09"
            ? "2026-08-21"
            : undefined,
        periodEnd: month === "2026-09" ? "2026-09-20" : undefined,
      });
    });
  }

  it("Dec YTD TDS = sum of Aug–Dec Tax (₹89,947), not current month only", () => {
    const all = navinSlips();
    const dec = all[4];
    const ctx = payslipPdfContext(
      dec,
      [],
      [
        {
          id: "emp-navin",
          employeeCode: "VPL5381",
          displayName: "Navin Narayanan Nair",
          joiningDate: "2026-08-11",
          departmentName: "Technical",
          designationName: "VP",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "co-1",
          companyName: "Co",
          extension: {
            employment: { joiningDate: "2026-08-11", employmentType: "permanent", location: "Delhi" },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: { incomeTaxRegime: "new" },
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Co",
          companyName: "Co",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      all,
    );
    const expectedYtdTds = taxes.reduce((a, b) => a + b, 0);
    expect(expectedYtdTds).toBe(89947);
    expect(ctx.ytdTds).toBe(89947);
    const { projection, ytdDeductions, ytdNet } = buildPayslipView(dec, ctx);
    expect(projection.tax.ytdTds).toBe(89947);
    expect(projection.tax.balanceTds).toBe(
      Math.max(0, projection.tax.estimatedAnnualTax - 89947),
    );
    expect(projection.nextTds).toBe(projection.tax.balanceTds);
    // YTD deductions include cumulative Tax (not PF_YTD + current Tax only).
    const pfYtd = 1800 + 1955 + 3000 + 3000 + 3000;
    expect(ytdDeductions).toBeGreaterThanOrEqual(pfYtd + expectedYtdTds - 5);
    expect(ytdNet).not.toBeNull();
    expect((ytdDeductions ?? 0) + (ytdNet ?? 0)).toBeCloseTo(ctx.ytdEarnings ?? 0, -1);
  });

  it("reconstructs cumulative YTD TDS when Tax was never stored on slip JSON", () => {
    // Real bug: Tax is PDF-injected only — stored deductions are PF-only, net = gross − PF.
    const all = months.map((month, i) => {
      const pf = month === "2026-08" ? 1800 : month === "2026-09" ? 1955 : 3000;
      const gross =
        month === "2026-08"
          ? 71612
          : month === "2026-11"
            ? 211258
            : month === "2026-12"
              ? 207200
              : 222000;
      return slip({
        id: `navin-notax-${month}`,
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        employeeName: "Navin Narayanan Nair",
        month,
        monthLabel: monthLabel(month),
        status: "issued",
        gross,
        totalDeductions: pf,
        net: gross - pf,
        deductions: [{ label: "Employee PF", amount: pf }],
        earnings: [
          { label: "Basic", amount: Math.round(gross * 0.55) },
          { label: "HRA", amount: Math.round(gross * 0.27) },
          {
            label: "Special Allowance",
            amount: gross - Math.round(gross * 0.55) - Math.round(gross * 0.27),
          },
        ],
      });
    });
    const dec = all[4];
    const ctx = payslipPdfContext(
      dec,
      [],
      [
        {
          id: "emp-navin",
          employeeCode: "VPL5381",
          displayName: "Navin Narayanan Nair",
          joiningDate: "2026-08-11",
          departmentName: "Technical",
          designationName: "VP",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "co-1",
          companyName: "Co",
          extension: {
            employment: {
              joiningDate: "2026-08-11",
              employmentType: "permanent",
              location: "Delhi",
            },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: { incomeTaxRegime: "new" },
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Co",
          companyName: "Co",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      all,
    );
    // Must not collapse to Dec-only Tax (~26k); cumulative across Aug–Dec.
    expect(ctx.ytdTds).toBeGreaterThan(50000);
    expect(ctx.effectiveMonthTds).toBeGreaterThan(0);
    const { projection, figures, ytdDeductions } = buildPayslipView(dec, ctx);
    expect(projection.tax.ytdTds).toBe(ctx.ytdTds);
    const monthTax =
      figures.deductions.find((r) => r.label === "Tax" || /tds/i.test(r.label))?.monthly ?? 0;
    expect(projection.tax.ytdTds).toBeGreaterThan(monthTax);
    expect(projection.tax.balanceTds).toBe(
      Math.max(0, projection.tax.estimatedAnnualTax - (projection.tax.ytdTds ?? 0)),
    );
    const pfYtd = 1800 + 1955 + 3000 + 3000 + 3000;
    // YTD deductions = PF_YTD + prior reconstructed Tax + current display Tax.
    expect(ytdDeductions).toBeGreaterThanOrEqual(pfYtd + (ctx.ytdTds ?? 0) - 5);
  });

  it("keeps API fy_summary TDS when client pool reconstructs a higher figure", () => {
    const all = navinSlips();
    const dec = {
      ...all[4],
      fySummary: {
        ytd: {
          earnings: 900000,
          deductions: 3000 + 26840,
          net: 870000,
          tds: 26840,
          tds_estimated: 0,
          pf_employee: 12755,
          months: 5,
        },
        projection: {
          earnings: 1600000,
          deductions: 200000,
          net: 1400000,
          tds_year: 120000,
          month_tds: 26840,
          balance_months: 3,
          remaining_tds_total: 93000,
          next_months: ["2027-01", "2027-02", "2027-03"],
        },
        tax: {
          regime: "new",
          annual_gross: 1600000,
          standard_deduction: 75000,
          estimated_annual_tax: 120000,
          ytd_tds: 26840,
          ytd_tds_estimated: 0,
          balance_tds: 93160,
        },
      },
    };
    const ctx = payslipPdfContext(
      dec,
      [],
      [
        {
          id: "emp-navin",
          employeeCode: "VPL5381",
          displayName: "Navin",
          joiningDate: "2026-08-11",
          departmentName: "Technical",
          designationName: "VP",
          locationName: "Delhi",
          employmentType: "permanent",
          companyId: "co-1",
          companyName: "Co",
          extension: {
            employment: { joiningDate: "2026-08-11", employmentType: "permanent", location: "Delhi" },
            governmentIds: {},
            bank: {},
            companyBank: {},
            salary: { incomeTaxRegime: "new" },
          },
        } as never,
      ],
      [
        {
          id: "co-1",
          legalName: "Co",
          companyName: "Co",
          pan: "",
          tan: "",
          logoUrl: "",
          addressLines: [],
          fiscalStartMonth: 4,
        },
      ],
      all,
    );
    // API-first: do not Math.max client reconstruct over fy_summary.
    expect(ctx.ytdFromApi).toBe(true);
    expect(ctx.ytdTds).toBe(26840);
    const { projection } = buildPayslipView(dec, ctx);
    expect(projection.tax.ytdTds).toBe(26840);
    expect(projection.tax.balanceTds).toBe(93160);
  });
});

describe("Sep 2026 EE/ER PF parity without stored period dates", () => {
  it("falls back to 21→20 cycle so ER matches EE wage base", () => {
    const wage = 137000;
    const cycle = calculatePf(wage, "2026-08-21", "2026-09-20", 30);
    const figures = payslipFigures(
      slip({
        month: "2026-09",
        // No periodStart/End — must still use cutover cycle, not calendar Sep.
        payableDays: 30,
        periodDays: 30,
        earnings: [
          { label: "Basic", amount: 120000 },
          { label: "HRA", amount: 60000 },
          { label: "Special Allowance", amount: 17000 },
        ],
        deductions: [{ label: "Employee PF", amount: cycle.eePf }],
        gross: 197000,
        totalDeductions: cycle.eePf,
        net: 197000 - cycle.eePf,
        employerContribution: 2360, // stale calendar EE — must not drive EPS/EPF lines
      }),
    );
    expect(figures.employerEps + figures.employerEpf).toBe(cycle.erEps + cycle.erEpf);
    expect(figures.employerEps + figures.employerEpf).not.toBe(2360);
  });
});

describe("payslip INR formatting", () => {
  it("formats thousands with commas not dots", () => {
    expect(formatInrPdf(3000)).toBe("3,000.00");
    expect(formatInrPdf(3000)).not.toMatch(/3\.000/);
    expect(formatInrPdf(89947)).toBe("89,947.00");
  });
});

describe("VPL5381 API-first PDF path (Aug–Dec 2026)", () => {
  const structure = { basic: 135000, hra: 67500, specialAllowance: 19500 };
  const joining = {
    id: "emp-navin",
    employeeCode: "VPL5381",
    displayName: "Navin Narayanan Nair",
    joiningDate: "2026-08-11",
    departmentName: "Technical",
    designationName: "VP",
    locationName: "Delhi",
    employmentType: "permanent",
    companyId: "co-1",
    companyName: "Co",
    extension: {
      employment: {
        joiningDate: "2026-08-11",
        employmentType: "permanent",
        location: "Delhi",
      },
      governmentIds: {},
      bank: {},
      companyBank: {},
      salary: { incomeTaxRegime: "new" },
    },
  } as never;
  const company = {
    id: "co-1",
    legalName: "Co",
    companyName: "Co",
    pan: "",
    tan: "",
    logoUrl: "",
    addressLines: [],
    fiscalStartMonth: 4,
  };

  function navinLivePool() {
    return [
      slip({
        id: "013",
        payslipCode: "PAYS-000013",
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        month: "2026-08",
        monthLabel: "August 2026",
        status: "issued",
        lopDays: 21,
        payableDays: 9,
        periodDays: 30,
        earnings: [
          { label: "Basic", amount: 40500 },
          { label: "HRA", amount: 20250 },
          { label: "Special Allowance", amount: 5850 },
        ],
        deductions: [{ label: "Employee PF", amount: 1800 }],
        gross: 66600,
        totalDeductions: 1800,
        net: 64800,
      }),
      slip({
        id: "014",
        payslipCode: "PAYS-000014",
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        month: "2026-09",
        status: "issued",
        earnings: [
          { label: "Basic", amount: 135000 },
          { label: "HRA", amount: 67500 },
          { label: "Special Allowance", amount: 19500 },
        ],
        deductions: [
          { label: "Employee PF", amount: 1955 },
          { label: "Income Tax (TDS)", amount: 16616 },
        ],
        gross: 222000,
        totalDeductions: 18571,
        net: 203429,
      }),
      slip({
        id: "015",
        payslipCode: "PAYS-000015",
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        month: "2026-10",
        status: "issued",
        deductions: [
          { label: "Employee PF", amount: 3000 },
          { label: "Income Tax (TDS)", amount: 16616 },
        ],
        gross: 222000,
        totalDeductions: 19616,
        net: 202384,
      }),
      slip({
        id: "016",
        payslipCode: "PAYS-000016",
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        month: "2026-11",
        status: "issued",
        lopDays: 1.5,
        payableDays: 28.5,
        periodDays: 30,
        deductions: [
          { label: "Employee PF", amount: 3000 },
          { label: "Income Tax (TDS)", amount: 14886 },
        ],
        gross: 210900,
        totalDeductions: 17886,
        net: 193014,
      }),
      slip({
        id: "017",
        payslipCode: "PAYS-000017",
        employeeId: "emp-navin",
        employeeCode: "VPL5381",
        month: "2026-12",
        status: "issued",
        lopDays: 1,
        payableDays: 29,
        periodDays: 30,
        earnings: [
          { label: "Basic", amount: 130500 },
          { label: "HRA", amount: 65250 },
          { label: "Special Allowance", amount: 18850 },
        ],
        deductions: [
          { label: "Employee PF", amount: 3000 },
          { label: "Income Tax (TDS)", amount: 15461 },
        ],
        gross: 214600,
        totalDeductions: 18461,
        net: 196139,
      }),
    ];
  }

  it("PAYS-000013 injects API month_tds 4,780 — not heuristic 14,539", () => {
    const pool = navinLivePool();
    const aug = {
      ...pool[0],
      fySummary: {
        fiscal_start_month: 4,
        tax_regime: "new",
        ytd: {
          earnings: 66600,
          deductions: 6580,
          net: 60020,
          tds: 4780,
          tds_estimated: 4780,
          pf_employee: 1800,
          lop: 155400,
          months: 1,
        },
        projection: {
          earnings: 1620600,
          deductions: 130710,
          net: 1489890,
          tds_year: 116310,
          month_tds: 4780,
          balance_months: 7,
          remaining_tds_total: 111530,
          next_months: ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"],
        },
        tax: {
          regime: "new",
          estimated_annual_tax: 116310,
          ytd_tds: 4780,
          ytd_tds_estimated: 4780,
          balance_tds: 111530,
        },
      },
    };
    const ctx = payslipPdfContext(aug, [], [joining], [company], [aug], structure);
    expect(ctx.ytdFromApi).toBe(true);
    expect(ctx.effectiveMonthTds).toBe(4780);
    expect(ctx.ytdTds).toBe(4780);
    expect(ctx.ytdTdsEstimated).toBe(4780);
    expect(ctx.ytdDeductions).toBe(6580);
    expect(ctx.ytdLop).toBe(155400);
    const { figures, projection, ytdDeductions } = buildPayslipView(aug, ctx);
    const taxLine = figures.deductions.find((r) => r.label === "Tax" || /tds/i.test(r.label));
    expect(taxLine?.monthly).toBe(4780);
    expect(taxLine?.monthly).not.toBe(14539);
    expect(projection.monthTds).toBe(4780);
    expect(projection.tax.ytdTds).toBe(4780);
    expect(ytdDeductions).toBe(6580);
    expect(ytdDeductions).not.toBe(6580 + 155400);
  });

  it("PAYS-000017 matches live API YTD / projection / tax (no LOP in deductions)", () => {
    const pool = navinLivePool();
    const dec = {
      ...pool[4],
      fySummary: {
        fiscal_start_month: 4,
        tax_regime: "new",
        ytd_label: "August 2026 – December 2026",
        projection_label: "August 2026 – March 2027",
        ytd: {
          earnings: 936100,
          deductions: 81114,
          net: 854986,
          tds: 68359,
          tds_estimated: 4780,
          tds_includes_estimated: true,
          pf_employee: 12755,
          lop: 173900,
          months: 5,
        },
        projection: {
          earnings: 1602100,
          deductions: 135185,
          net: 1466915,
          tds_year: 113430,
          month_tds: 15461,
          balance_months: 3,
          remaining_tds_total: 45071,
          remaining_net_total: 611965,
          next_months: ["2027-01", "2027-02", "2027-03"],
        },
        tax: {
          regime: "new",
          annual_gross: 1602100,
          standard_deduction: 75000,
          estimated_annual_tax: 113430,
          ytd_tds: 68359,
          ytd_tds_estimated: 4780,
          ytd_tds_includes_estimated: true,
          balance_tds: 45071,
        },
      },
    };
    const ctx = payslipPdfContext(dec, [], [joining], [company], pool, structure);
    expect(ctx.ytdFromApi).toBe(true);
    expect(ctx.ytdDeductions).toBe(81114);
    expect(ctx.ytdDeductions).not.toBe(255050);
    expect(ctx.ytdNet).toBe(854986);
    expect(ctx.ytdTds).toBe(68359);
    expect(ctx.ytdTdsEstimated).toBe(4780);
    expect(ctx.ytdLop).toBe(173900);
    const { projection, ytdDeductions, ytdNet } = buildPayslipView(dec, ctx);
    expect(ytdDeductions).toBe(81114);
    expect(ytdNet).toBe(854986);
    expect(projection.tax.ytdTds).toBe(68359);
    expect(projection.tax.ytdTdsEstimated).toBe(4780);
    expect(projection.tax.balanceTds).toBe(45071);
    expect(projection.deductions).toBe(135185);
    expect(projection.net).toBe(1466915);
    expect(projection.deductions).not.toBe(309085);
  });

  it("strips LOP-inflated API deductions back to cash EE", () => {
    const pool = navinLivePool();
    const dec = {
      ...pool[4],
      fySummary: {
        ytd: {
          earnings: 936100,
          // Bug shape: cash 81,114 + LOP 1,73,900
          deductions: 255014,
          net: 681086,
          tds: 68359,
          pf_employee: 12755,
          lop: 173900,
          months: 5,
        },
        projection: {
          earnings: 1602100,
          deductions: 309085,
          net: 1293015,
          tds_year: 113430,
          month_tds: 15461,
          balance_months: 3,
          remaining_tds_total: 45071,
          next_months: ["2027-01", "2027-02", "2027-03"],
        },
        tax: {
          estimated_annual_tax: 113430,
          ytd_tds: 68359,
          balance_tds: 45071,
        },
      },
    };
    const ctx = payslipPdfContext(dec, [], [joining], [company], pool, structure);
    expect(ctx.ytdFromApi).toBe(false);
    expect(ctx.ytdDeductions).toBeLessThan(100000);
    expect(ctx.ytdDeductions).not.toBe(255014);
    expect((ctx.ytdDeductions ?? 0) + (ctx.ytdLop ?? 0)).toBeGreaterThan(200000);
  });
});

describe("estimated TDS audit labels", () => {
  it("labels YTD TDS as estimated and builds Form 26AS audit note", () => {
    const copy = payslipEstimatedTdsCopy(4780, (n) => `₹${n.toLocaleString("en-IN")}`);
    expect(copy.ytdTaxDeductionLabel).toBe("Tax Deduction (TDS, incl. estimated)");
    expect(copy.taxSummaryYtdLabel).toBe("TDS Deducted (YTD, incl. estimated)");
    expect(copy.estimatedLineLabel).toBe("Estimated TDS (not cash deposited)");
    expect(copy.estimatedAmount).toBe(4780);
    expect(copy.auditNote).toMatch(/estimated TDS of ₹4,780/);
    expect(copy.auditNote).toMatch(/Form 26AS\/24Q/);
  });

  it("keeps plain labels when no estimated TDS", () => {
    const copy = payslipEstimatedTdsCopy(0, String);
    expect(copy.ytdTaxDeductionLabel).toBe("Tax Deduction (TDS)");
    expect(copy.taxSummaryYtdLabel).toBe("TDS Deducted (YTD)");
    expect(copy.estimatedLineLabel).toBeNull();
    expect(copy.auditNote).toBeNull();
  });

  it("propagates API ytd_tds_estimated into tax summary", () => {
    const row = slip({
      month: "2026-08",
      deductions: [{ label: "Employee PF", amount: 1800 }],
      gross: 66600,
      totalDeductions: 1800,
      net: 64800,
      fySummary: {
        tax_regime: "new",
        ytd: {
          earnings: 66600,
          deductions: 6580,
          net: 60020,
          tds: 4780,
          tds_estimated: 4780,
          tds_includes_estimated: true,
          months: 1,
        },
        projection: {
          earnings: 1602100,
          deductions: 135185,
          net: 1466915,
          tds_year: 113430,
          month_tds: 4780,
          balance_months: 7,
          remaining_tds_total: 108650,
          remaining_net_total: 0,
          next_months: ["2026-09", "2026-10", "2026-11"],
        },
        tax: {
          regime: "new",
          annual_gross: 1602100,
          standard_deduction: 75000,
          estimated_annual_tax: 113430,
          ytd_tds: 4780,
          ytd_tds_estimated: 4780,
          ytd_tds_includes_estimated: true,
          balance_tds: 108650,
        },
      },
    });
    const { projection } = buildPayslipView(
      row,
      context({
        ytdTds: 4780,
        ytdTdsEstimated: 4780,
        ytdFromApi: true,
        monthsLeft: 7,
        nextMonths: ["2026-09", "2026-10", "2026-11"],
      }),
    );
    expect(projection.tax.ytdTds).toBe(4780);
    expect(projection.tax.ytdTdsEstimated).toBe(4780);
  });
});

