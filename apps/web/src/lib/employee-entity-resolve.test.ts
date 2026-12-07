import { describe, expect, it, beforeEach } from "vitest";

import {
  buildPrefixLabelMap,
  matchPrefixLabel,
  setEmployeeCodePrefixMap,
} from "@/lib/employee-entity-resolve";
import { excelEntityCell, excelOrganisationCell } from "@/lib/employee-table-columns";
import { filterEmployees } from "@/services/employee-management-service";
import type { EmployeeListFilters, EmployeeRecord } from "@/types/employee-management";

const VYUHA_ID = "company-vyuha";
const DIGITECH_ID = "company-digitech";
const TECH_ID = "company-technologies";

beforeEach(() => {
  setEmployeeCodePrefixMap(
    buildPrefixLabelMap([
      { label: "Cache Digitech", empPrefix: "CDPL" },
      { label: "Cache Technologies", empPrefix: "CT" },
      { label: "Vyuha.AI", empPrefix: "VPL" },
    ]),
  );
});

function row(code: string, companyId: string, companyName: string): EmployeeRecord {
  return {
    id: code,
    employeeCode: code,
    displayName: code,
    companyId,
    companyName,
    officialEmail: code.startsWith("VPL") ? "person@vyuha.ai" : "x@cache.com",
    tags: [],
    extension: {
      tags: [],
      employment: { entityId: companyId, entityName: companyName },
      personal: { gender: "" },
    },
  } as unknown as EmployeeRecord;
}

describe("entity prefix resolve from Legal Entity setup", () => {
  it("maps VPL to Vyuha.AI not Cache Digitech", () => {
    expect(matchPrefixLabel("VPL5354")).toBe("Vyuha.AI");
    expect(excelEntityCell(row("VPL5354", VYUHA_ID, "Vyuha.AI"))).toBe("Vyuha.AI");
  });

  it("keeps CDPL / CT Cache mappings", () => {
    expect(matchPrefixLabel("CDPL0245")).toBe("Cache Digitech");
    expect(matchPrefixLabel("CT5301")).toBe("Cache Technologies");
  });

  it("does not let CT steal CDPL", () => {
    expect(matchPrefixLabel("CDPL100")).toBe("Cache Digitech");
  });
});

describe("filter / search for Vyuha", () => {
  const records = [
    row("VPL5354", VYUHA_ID, "Vyuha.AI"),
    row("CDPL0245", DIGITECH_ID, "Cache Digitech"),
    row("CT0241", TECH_ID, "Cache Technologies"),
  ];
  const entityLabelById = new Map([
    [VYUHA_ID, "Vyuha.AI"],
    [DIGITECH_ID, "Cache Digitech"],
    [TECH_ID, "Cache Technologies"],
  ]);
  const base: EmployeeListFilters = {
    branchId: "",
    entityId: "",
    organisation: "",
    deployedAt: "",
    departmentId: "",
    designation: "",
    employmentType: "",
    status: "",
    reportingManagerId: "",
    location: "",
    joiningFrom: "",
    gender: "",
    workforceScope: "",
  };

  it("entity filter Vyuha.AI returns VPL rows", () => {
    const out = filterEmployees(records, "", { ...base, entityId: VYUHA_ID }, { entityLabelById });
    expect(out.map((r) => r.employeeCode)).toEqual(["VPL5354"]);
  });

  it("search vyuh finds VPL by company/email/entity", () => {
    const out = filterEmployees(records, "vyuh", base, { entityLabelById });
    expect(out.map((r) => r.employeeCode)).toEqual(["VPL5354"]);
  });

  it("organisation cell for VPL is not Cache", () => {
    expect(excelOrganisationCell(row("VPL5354", VYUHA_ID, "Vyuha.AI"))).not.toBe("Cache");
  });
});
