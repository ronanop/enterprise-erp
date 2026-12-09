import { describe, expect, it } from "vitest";

import {
  autoEmployerContributionForCtc,
  guessSalaryAssignColumnMapping,
  parseSalaryAssignImportWithMapping,
} from "@/lib/salary-assign-import";
import { computeCtcSplit, amountsFromSplit, EXCEL_DEFAULTS } from "@/lib/salary-structure-excel";

describe("salary-assign-import", () => {
  it("maps code + CTC only and auto-fills employer PF", () => {
    const matrix = [
      ["Employee Code", "Monthly CTC"],
      ["CT5354", "200000"],
      ["ct1001", "36,000"],
    ];
    const mapping = guessSalaryAssignColumnMapping(matrix[0]);
    expect(mapping).toEqual(["employee_code", "monthly_ctc"]);
    const { rows, errors } = parseSalaryAssignImportWithMapping(matrix, 0, mapping);
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      employeeCode: "CT5354",
      monthlyCtc: 200000,
      employerAuto: true,
    });
    expect(rows[0].employerContribution).toBe(autoEmployerContributionForCtc(200000));
    expect(rows[0].employerContribution).toBeGreaterThan(0);
    expect(rows[1].employeeCode).toBe("CT1001");
    expect(rows[1].monthlyCtc).toBe(36000);
    expect(rows[1].employerAuto).toBe(true);
  });

  it("still accepts optional employer_contribution override from sheet", () => {
    const matrix = [
      ["employee_code", "monthly_ctc", "employer_contribution"],
      ["CDPL5379", "200000", "3000"],
      ["CDPL0204", "35000", ""],
    ];
    const mapping = guessSalaryAssignColumnMapping(matrix[0]);
    const { rows } = parseSalaryAssignImportWithMapping(matrix, 0, mapping);
    expect(rows[0].employerContribution).toBe(3000);
    expect(rows[0].employerAuto).toBe(false);
    expect(rows[1].employerAuto).toBe(true);
    expect(rows[1].employerContribution).toBe(autoEmployerContributionForCtc(35000));
  });

  it("keeps Excel employer contribution 3000 and 0 when explicitly provided", () => {
    for (const er of [3000, 0]) {
      const split = computeCtcSplit({
        grossCtc: 200000,
        basicPercent: EXCEL_DEFAULTS.basicPercent,
        hraPercentOfBasic: EXCEL_DEFAULTS.hraPercentOfBasic,
        telephoneAllowance: 0,
        employerContribution: er,
      });
      const amounts = amountsFromSplit(split);
      expect(amounts.employerContribution).toBe(er);
      expect(amounts.employerContribution).not.toBe(1800);
      expect(split.specialAllowance).toBe(200000 - 120000 - 60000 - er);
    }
  });

  it("auto employer for capped CTC is 12% of ₹25k (= 3000, Excel MIN 3000)", () => {
    // High CTC → PF wage capped → EPS+EPF = 3000 (EDLI+Admin not in CTC)
    expect(autoEmployerContributionForCtc(200000)).toBe(3000);
  });
});
