import { describe, expect, it } from "vitest";

import {
  normalizeImportDateToIso,
  parseEmployeeImportMatrix,
} from "@/lib/employee-import-map";

describe("employee import date normalization (YYYY-MM-DD)", () => {
  it.each([
    ["1998-07-15", "1998-07-15"],
    ["9-Oct-09", "2009-10-09"],
    ["10-Oct-94", "1994-10-10"],
    ["27-Jan-79", "1979-01-27"],
    ["Thursday, February 22, 1990", "1990-02-22"],
    ["Wednesday, June 30, 1976", "1976-06-30"],
    ["22/02/1990", "1990-02-22"],
    ["35991", "1998-07-15"],
  ])("normalizes %s -> %s", (raw, expected) => {
    expect(normalizeImportDateToIso(raw)).toBe(expected);
  });

  it("returns empty for unrecognised values", () => {
    expect(normalizeImportDateToIso("NA")).toBe("");
    expect(normalizeImportDateToIso("not-a-date")).toBe("");
    expect(normalizeImportDateToIso("")).toBe("");
  });

  it("carries DOJ/DOB as ISO in parsed import rows", () => {
    const matrix = [
      ["EMPLOYEE ID", "NAME", "DOJ", "DOB"],
      ["CT2701", "Rohitash Kumar", "3-Apr-23", "Wednesday, July 15, 1998"],
    ];
    const { rows, errors } = parseEmployeeImportMatrix(matrix);
    expect(errors).toEqual([]);
    expect(rows[0].joining_date).toBe("2023-04-03");
    expect(rows[0].dob).toBe("1998-07-15");
  });
});
