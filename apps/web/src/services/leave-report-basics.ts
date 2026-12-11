/**
 * Slim leave payload for HR reports — skips holidays / adjustments / ensureCompOff.
 */

import { resourceService } from "@/services/api-client";
import {
  loadEmployeeDirectory,
  type EmployeeDirectoryResult,
} from "@/services/employee-management-service";
import type {
  LeaveBalanceRecord,
  LeaveRequestRecord,
  LeaveRequestExtension,
} from "@/types/leave-management";

type HrRow = Record<string, unknown>;

async function listAllRows(apiPath: string, maxPages = 20): Promise<HrRow[]> {
  const all: HrRow[] = [];
  const seenFirstIds = new Set<string>();
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await resourceService
      .list(apiPath, { page, page_size: 200 })
      .catch(() => ({ data: [] }));
    const rows = (Array.isArray(res.data) ? res.data : []) as HrRow[];
    const firstId = rows[0] ? String(rows[0].id ?? "") : "";
    if (page > 1 && firstId && seenFirstIds.has(firstId)) break;
    if (firstId) seenFirstIds.add(firstId);
    all.push(...rows);
    if (rows.length < 200) break;
  }
  return all;
}

export type LeaveReportBasics = {
  requests: LeaveRequestRecord[];
  balances: LeaveBalanceRecord[];
  employees: EmployeeDirectoryResult["options"]["employees"];
  employeeTags: Map<string, string[]>;
};

export async function loadLeaveReportBasics(): Promise<LeaveReportBasics> {
  const [reqRows, balRows, typeRows, empDir] = await Promise.all([
    listAllRows("/hr/leave-requests"),
    listAllRows("/hr/leave-balances"),
    listAllRows("/hr/leave-types"),
    loadEmployeeDirectory().catch(
      () =>
        ({
          records: [],
          options: {
            branches: [],
            departments: [],
            designations: [],
            managers: [],
            shifts: [],
            locations: [],
            companies: [],
            managementGroups: [],
            employees: [],
          },
          errors: [],
        }) as EmployeeDirectoryResult,
    ),
  ]);

  const typeById = new Map(
    typeRows.map((row) => [
      String(row.id),
      {
        name: String(row.leave_type_name ?? row.leave_type_code ?? ""),
        code: String(row.leave_type_code ?? ""),
      },
    ]),
  );
  const empById = new Map(empDir.records.map((e) => [e.id, e]));
  const employeeTags = new Map<string, string[]>();
  for (const e of empDir.records) {
    const tags = [
      ...new Set(
        [...(e.tags ?? []), ...(e.extension?.tags ?? [])]
          .map((t) => String(t || "").trim().toLowerCase())
          .filter(Boolean),
      ),
    ];
    employeeTags.set(e.id, tags);
  }

  const requests: LeaveRequestRecord[] = reqRows.map((row) => {
    const id = String(row.id);
    const emp = empById.get(String(row.employee_id));
    const lt = typeById.get(String(row.leave_type_id));
    const apiStatus = String(row.status ?? "draft");
    const ext: LeaveRequestExtension = {
      session: "full_day",
      contactDuringLeave: "",
      emergencyContact: "",
      delegateToEmployeeId: "",
      delegateToName: "",
      attachmentName: "",
      approvalStage:
        apiStatus === "submitted"
          ? "manager_review"
          : apiStatus === "manager_approved"
            ? "hr_review"
            : (apiStatus as LeaveRequestExtension["approvalStage"]),
      approvalHistory: [],
      comments: "",
      color: "#059669",
    };
    return {
      id,
      documentNumber: String(row.document_number ?? ""),
      employeeId: String(row.employee_id ?? ""),
      employeeName: emp?.displayName || "",
      employeeCode: emp?.employeeCode || "",
      departmentName: emp?.departmentName || "",
      branchId: String(row.branch_id ?? emp?.branchId ?? ""),
      leaveTypeId: String(row.leave_type_id ?? ""),
      leaveTypeName: lt?.name || "",
      leaveTypeCode: lt?.code || "",
      fromDate: String(row.start_date ?? row.from_date ?? "").slice(0, 10),
      toDate: String(row.end_date ?? row.to_date ?? "").slice(0, 10),
      totalDays: Number(row.days_count ?? row.total_days ?? 0),
      appliedOn: String(row.created_at ?? "").slice(0, 10),
      status: apiStatus,
      approverName: "",
      reason: String(row.reason ?? ""),
      version: Number(row.version ?? 1),
      extension: ext,
    };
  });

  const balances: LeaveBalanceRecord[] = balRows.map((row) => {
    const emp = empById.get(String(row.employee_id));
    const lt = typeById.get(String(row.leave_type_id));
    return {
      id: String(row.id),
      employeeId: String(row.employee_id ?? ""),
      employeeName: emp?.displayName || "",
      employeeCode: emp?.employeeCode || "",
      branchId: String(row.branch_id ?? emp?.branchId ?? ""),
      leaveTypeId: String(row.leave_type_id ?? ""),
      leaveTypeName: lt?.name || "",
      leaveTypeCode: lt?.code || "",
      balanceYear: Number(row.balance_year ?? new Date().getFullYear()),
      allocated: Number(
        row.allocated_days ??
          row.allocated ??
          (Number(row.opening_balance ?? 0) + Number(row.accrued ?? 0)),
      ),
      used: Number(row.used_days ?? row.used ?? 0),
      pending: Number(row.pending_days ?? row.pending ?? 0),
      available: Number(
        row.available_days ?? row.available ?? row.closing_balance ?? 0,
      ),
      carryForward: Number(row.carry_forward_days ?? row.carry_forward ?? 0),
      encashed: Number(row.encashed_days ?? row.encashed ?? 0),
      opening: Number(row.opening_balance ?? row.opening ?? 0),
      accrued: Number(row.accrued_days ?? row.accrued ?? 0),
      closing: Number(row.closing_balance ?? row.closing ?? 0),
      version: Number(row.version ?? 1),
    };
  });

  return {
    requests,
    balances,
    employees: empDir.records.map((e) => ({
      id: e.id,
      label: e.displayName,
      code: e.employeeCode,
    })),
    employeeTags,
  };
}
