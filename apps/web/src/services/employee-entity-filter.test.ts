import { describe, expect, it } from "vitest";

import { filterEmployees } from "@/services/employee-management-service";
import type {
  EmployeeListFilters,
  EmployeeRecord,
} from "@/types/employee-management";

const DIGITECH_ID = "company-digitech";
const TECH_ID = "company-technologies";

const entityLabelById = new Map([
  [DIGITECH_ID, "Cache Digitech"],
  [TECH_ID, "Cache Technologies"],
]);

function clientRecord(code: string, entityName: string): EmployeeRecord {
  return {
    id: code,
    employeeCode: code,
    displayName: code,
    // Bulk import stores every row under one selected legal entity, even
    // when the displayed Entity (from code prefix) differs.
    companyId: DIGITECH_ID,
    companyName: "Cache Digitech",
    tags: ["client_side"],
    extension: {
      tags: ["client_side"],
      employment: { entityId: DIGITECH_ID, entityName },
      personal: { gender: "" },
    },
  } as unknown as EmployeeRecord;
}

const baseFilters: EmployeeListFilters = {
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
  workforceScope: "client",
};

describe("employee Entity filter (Client list)", () => {
  const records = [
    clientRecord("CDPL0245", "Cache Digitech"),
    clientRecord("CT0241", "Cache Technologies"),
    clientRecord("CT5289", "Cache Technologies"),
  ];

  it("Cache Digitech filter does not leak Cache Technologies client rows", () => {
    const out = filterEmployees(
      records,
      "",
      { ...baseFilters, entityId: DIGITECH_ID },
      { entityLabelById },
    );
    expect(out.map((r) => r.employeeCode)).toEqual(["CDPL0245"]);
  });

  it("Cache Technologies filter shows CT client rows stored under Digitech", () => {
    const out = filterEmployees(
      records,
      "",
      { ...baseFilters, entityId: TECH_ID },
      { entityLabelById },
    );
    expect(out.map((r) => r.employeeCode)).toEqual(["CT0241", "CT5289"]);
  });
});
