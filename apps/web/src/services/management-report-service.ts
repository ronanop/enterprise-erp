/**
 * Management reports — filter options + dashboard APIs (with client fallbacks).
 */

import {
  emptyFilterOptions,
  type ManagementFilterOptions,
  type ManagementReportFilters,
  type NamedMetric,
} from "@/components/hr/reports/management/types";
import { employeeMatchesWorkforceFilter } from "@/components/hr/reports/report-list-controls";
import { apiClient, resourceService } from "@/services/api-client";
import {
  loadAttendanceDirectory,
  type AttendanceDirectory,
} from "@/services/attendance-management-service";
import {
  loadEmployeeDirectory,
  type EmployeeDirectoryResult,
} from "@/services/employee-management-service";
import { loadLeaveReportBasics, type LeaveReportBasics } from "@/services/leave-report-basics";
import type { AttendanceRecord } from "@/types/attendance-management";
import type { LeaveRequestRecord } from "@/types/leave-management";

export async function loadManagementFilterOptions(): Promise<ManagementFilterOptions> {
  const base = emptyFilterOptions();
  try {
    const [empDir, companies] = await Promise.all([
      loadEmployeeDirectory().catch(() => null),
      resourceService
        .list<Record<string, unknown>>("/hrms/legal-entities", { page_size: 200 })
        .catch(() => null),
    ]);
    const records = empDir?.records ?? [];
    const companyRows = Array.isArray(companies?.data) ? companies.data : [];
    return {
      ...base,
      entities: companyRows.map((r) => ({
        id: String(r.id ?? ""),
        label: String(r.legal_name ?? r.company_name ?? r.name ?? r.id ?? "Entity"),
      })).filter((o) => o.id),
      branches: (empDir?.options.branches ?? []).map((b) => ({
        id: b.id,
        label: b.label,
      })),
      locations: (empDir?.options.locations ?? []).map((l) => ({
        id: l.id,
        label: l.label,
      })),
      departments: (empDir?.options.departments ?? []).map((d) => ({
        id: d.id,
        label: d.label,
      })),
      employees: records.map((e) => ({
        id: e.id,
        label: `${e.displayName} · ${e.employeeCode}`,
      })),
    };
  } catch {
    return base;
  }
}

export type EmployeeScope = {
  tagsById: Map<string, string[]>;
  branchById: Map<string, string>;
  deptById: Map<string, string>;
  locationById: Map<string, string>;
  companyById: Map<string, string>;
  statusById: Map<string, string>;
  records: EmployeeDirectoryResult["records"];
};

export function buildEmployeeScope(empDir: EmployeeDirectoryResult | null): EmployeeScope {
  const tagsById = new Map<string, string[]>();
  const branchById = new Map<string, string>();
  const deptById = new Map<string, string>();
  const locationById = new Map<string, string>();
  const companyById = new Map<string, string>();
  const statusById = new Map<string, string>();
  for (const e of empDir?.records ?? []) {
    tagsById.set(e.id, [
      ...new Set(
        [...(e.tags ?? []), ...(e.extension?.tags ?? [])]
          .map((t) => String(t || "").trim().toLowerCase())
          .filter(Boolean),
      ),
    ]);
    if (e.branchId) branchById.set(e.id, e.branchId);
    if (e.departmentId) deptById.set(e.id, e.departmentId);
    if (e.locationId) locationById.set(e.id, String(e.locationId));
    if (e.companyId) companyById.set(e.id, String(e.companyId));
    statusById.set(e.id, String(e.status || "active").toLowerCase());
  }
  return {
    tagsById,
    branchById,
    deptById,
    locationById,
    companyById,
    statusById,
    records: empDir?.records ?? [],
  };
}

export function employeeInManagementFilters(
  employeeId: string,
  filters: ManagementReportFilters,
  scope: EmployeeScope,
): boolean {
  if (filters.employeeId && employeeId !== filters.employeeId) return false;
  if (!employeeMatchesWorkforceFilter(scope.tagsById.get(employeeId), filters.employeeType)) {
    return false;
  }
  if (filters.branchId && scope.branchById.get(employeeId) !== filters.branchId) return false;
  if (filters.departmentId && scope.deptById.get(employeeId) !== filters.departmentId) {
    return false;
  }
  if (filters.locationId && scope.locationById.get(employeeId) !== filters.locationId) {
    return false;
  }
  if (filters.entityId && scope.companyById.get(employeeId) !== filters.entityId) return false;
  if (filters.employmentStatus && filters.employmentStatus !== "all") {
    const st = scope.statusById.get(employeeId) || "active";
    if (st !== filters.employmentStatus) return false;
  }
  return true;
}

function topNamed(map: Map<string, number>, limit = 8): NamedMetric[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([label, value]) => ({ label: label || "Unassigned", value }));
}

/* ---------- Attendance dashboard (client aggregate + optional API) ---------- */

export type AttendanceManagementDashboard = {
  kpis: {
    activeEmployees: number;
    present: number;
    absent: number;
    onLeave: number;
    wfh: number;
    late: number;
    earlyCheckout: number;
    missingPunch: number;
    attendancePct: number;
    totalHours: number;
    avgHours: number;
    shortfallHours: number;
    extraHours: number;
  };
  dailyTrend: NamedMetric[];
  deptPct: NamedMetric[];
  statusMix: NamedMetric[];
  records: AttendanceRecord[];
  generatedAt: string;
};

export function buildAttendanceDashboard(
  directory: AttendanceDirectory | null,
  filters: ManagementReportFilters,
  scope: EmployeeScope,
): AttendanceManagementDashboard {
  const all = (directory?.records ?? []).filter((r) =>
    employeeInManagementFilters(r.employeeId, filters, scope),
  );
  const present = all.filter((r) =>
    ["present", "late", "on_duty"].includes(r.status),
  ).length;
  const absent = all.filter((r) => r.status === "absent").length;
  const onLeave = all.filter((r) => r.status === "leave").length;
  const wfh = all.filter((r) => r.status === "work_from_home").length;
  const late = all.filter((r) => r.status === "late" || r.extension.isLate).length;
  const earlyCheckout = all.filter((r) => r.extension.isEarlyExit).length;
  const missingPunch = all.filter(
    (r) => r.status === "missed_punch" || r.extension.missedPunch,
  ).length;
  const denom = present + absent + onLeave + wfh;
  const attendancePct = denom ? Math.round((present / denom) * 1000) / 10 : 0;
  const totalHours = all.reduce((s, r) => s + (Number(r.workingHours) || 0), 0);
  const empIds = new Set(all.map((r) => r.employeeId));
  const avgHours = empIds.size ? Math.round((totalHours / empIds.size) * 10) / 10 : 0;

  const byDay = new Map<string, number>();
  const byDeptPresent = new Map<string, number>();
  const byDeptTotal = new Map<string, number>();
  for (const r of all) {
    const d = String(r.attendanceDate).slice(0, 10);
    if (["present", "late", "on_duty", "work_from_home"].includes(r.status)) {
      byDay.set(d, (byDay.get(d) ?? 0) + 1);
    }
    const dept = r.extension.departmentName || "Unassigned";
    byDeptTotal.set(dept, (byDeptTotal.get(dept) ?? 0) + 1);
    if (["present", "late", "on_duty", "work_from_home"].includes(r.status)) {
      byDeptPresent.set(dept, (byDeptPresent.get(dept) ?? 0) + 1);
    }
  }
  const deptPct: NamedMetric[] = [...byDeptTotal.entries()]
    .map(([label, total]) => ({
      label,
      value: total ? Math.round(((byDeptPresent.get(label) ?? 0) / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);

  return {
    kpis: {
      activeEmployees: empIds.size,
      present,
      absent,
      onLeave,
      wfh,
      late,
      earlyCheckout,
      missingPunch,
      attendancePct,
      totalHours: Math.round(totalHours * 10) / 10,
      avgHours,
      shortfallHours: 0,
      extraHours: Math.round(
        all.reduce((s, r) => s + (Number(r.overtimeHours) || 0), 0) * 10,
      ) / 10,
    },
    dailyTrend: [...byDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, value]) => ({ label: label.slice(5), value })),
    deptPct,
    statusMix: [
      { label: "Present", value: present },
      { label: "Absent", value: absent },
      { label: "Leave", value: onLeave },
      { label: "WFH", value: wfh },
      { label: "Late", value: late },
    ],
    records: all,
    generatedAt: new Date().toISOString(),
  };
}

export async function loadAttendanceManagementDashboard(
  filters: ManagementReportFilters,
): Promise<{ dashboard: AttendanceManagementDashboard; scope: EmployeeScope }> {
  const [directory, empDir] = await Promise.all([
    loadAttendanceDirectory(
      { dateFrom: filters.dateFrom, dateTo: filters.dateTo },
      null,
      { includePunches: false },
    ),
    loadEmployeeDirectory().catch(() => null),
  ]);
  const scope = buildEmployeeScope(empDir);
  try {
    const qs = new URLSearchParams();
    if (filters.dateFrom) qs.set("date_from", filters.dateFrom);
    if (filters.dateTo) qs.set("date_to", filters.dateTo);
    if (filters.entityId) qs.set("company_id", filters.entityId);
    if (filters.departmentId) qs.set("department_id", filters.departmentId);
    if (filters.branchId) qs.set("branch_id", filters.branchId);
    if (filters.employeeId) qs.set("employee_id", filters.employeeId);
    const res = await apiClient<AttendanceManagementDashboard>(
      `/hr/reports/management/attendance?${qs.toString()}`,
    );
    if (res.data?.kpis) {
      // Merge detail rows from directory so UI table stays rich.
      const client = buildAttendanceDashboard(directory, filters, scope);
      return {
        dashboard: {
          ...res.data,
          records: client.records.length ? client.records : res.data.records ?? [],
        },
        scope,
      };
    }
  } catch {
    /* client aggregate */
  }
  return { dashboard: buildAttendanceDashboard(directory, filters, scope), scope };
}

/* ---------- OT dashboard ---------- */

export type OtRow = {
  id: string;
  employee_id: string;
  status: string;
  allotment_date?: string | null;
  allotment_type?: string | null;
  hours?: number | string | null;
  reason?: string | null;
  approved_by?: string | null;
};

export type OtManagementDashboard = {
  kpis: {
    totalHours: number;
    employeeCount: number;
    approvedHours: number;
    pendingHours: number;
    rejectedCount: number;
    avgHours: number;
  };
  byDept: NamedMetric[];
  byStatus: NamedMetric[];
  monthlyTrend: NamedMetric[];
  rows: OtRow[];
  names: Record<string, string>;
  generatedAt: string;
};

export function buildOtDashboard(
  rows: OtRow[],
  filters: ManagementReportFilters,
  scope: EmployeeScope,
): OtManagementDashboard {
  const filtered = rows.filter((r) => {
    if (!employeeInManagementFilters(r.employee_id, filters, scope)) return false;
    const d = String(r.allotment_date ?? "").slice(0, 10);
    if (filters.dateFrom && d && d < filters.dateFrom) return false;
    if (filters.dateTo && d && d > filters.dateTo) return false;
    return true;
  });
  const hoursOf = (r: OtRow) => {
    const n = Number(r.hours);
    return Number.isFinite(n) ? n : 0;
  };
  const totalHours = filtered.reduce((s, r) => s + hoursOf(r), 0);
  const approvedHours = filtered
    .filter((r) => String(r.status).toLowerCase() === "approved")
    .reduce((s, r) => s + hoursOf(r), 0);
  const pendingHours = filtered
    .filter((r) => ["draft", "submitted"].includes(String(r.status).toLowerCase()))
    .reduce((s, r) => s + hoursOf(r), 0);
  const rejectedCount = filtered.filter(
    (r) => String(r.status).toLowerCase() === "rejected",
  ).length;
  const empIds = new Set(filtered.map((r) => r.employee_id));
  const byDept = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const byMonth = new Map<string, number>();
  const names: Record<string, string> = {};
  for (const e of scope.records) {
    names[e.id] = `${e.displayName} · ${e.employeeCode}`;
  }
  for (const r of filtered) {
    const emp = scope.records.find((e) => e.id === r.employee_id);
    const dept = emp?.departmentName || "Unassigned";
    byDept.set(dept, (byDept.get(dept) ?? 0) + hoursOf(r));
    const st = String(r.status || "draft");
    byStatus.set(st, (byStatus.get(st) ?? 0) + 1);
    const m = String(r.allotment_date ?? "").slice(0, 7);
    if (m) byMonth.set(m, (byMonth.get(m) ?? 0) + hoursOf(r));
  }
  return {
    kpis: {
      totalHours: Math.round(totalHours * 10) / 10,
      employeeCount: empIds.size,
      approvedHours: Math.round(approvedHours * 10) / 10,
      pendingHours: Math.round(pendingHours * 10) / 10,
      rejectedCount,
      avgHours: empIds.size ? Math.round((totalHours / empIds.size) * 10) / 10 : 0,
    },
    byDept: topNamed(byDept),
    byStatus: topNamed(byStatus),
    monthlyTrend: [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, value]) => ({ label, value: Math.round(value * 10) / 10 })),
    rows: filtered,
    names,
    generatedAt: new Date().toISOString(),
  };
}

async function listAllOtRows(dateFrom?: string, dateTo?: string): Promise<OtRow[]> {
  const all: OtRow[] = [];
  const seenFirstIds = new Set<string>();
  for (let page = 1; page <= 20; page += 1) {
    const res = await resourceService
      .list<OtRow>("/hr/ot-allotments", {
        page,
        page_size: 200,
        ...(dateFrom ? { date_from: dateFrom } : {}),
        ...(dateTo ? { date_to: dateTo } : {}),
      })
      .catch(() => ({ data: [] as OtRow[] }));
    const rows = Array.isArray(res.data) ? res.data : [];
    const firstId = rows[0] ? String(rows[0].id ?? "") : "";
    if (page > 1 && firstId && seenFirstIds.has(firstId)) break;
    if (firstId) seenFirstIds.add(firstId);
    all.push(...rows);
    if (rows.length < 200) break;
  }
  return all;
}

export async function loadOtManagementDashboard(
  filters: ManagementReportFilters,
): Promise<OtManagementDashboard> {
  // Full list + client date/workforce filter (matches leave report / ESS visibility).
  const [rows, empDir] = await Promise.all([
    listAllOtRows(),
    loadEmployeeDirectory().catch(() => null),
  ]);
  const scope = buildEmployeeScope(empDir);
  return buildOtDashboard(rows, filters, scope);
}

/* ---------- Leave dashboard ---------- */

export type LeaveManagementDashboard = {
  kpis: {
    totalRequests: number;
    approved: number;
    pending: number;
    rejected: number;
    cancelled: number;
    totalDays: number;
    avgDays: number;
    currentlyOnLeave: number;
    entitlement: number;
    availed: number;
    balance: number;
    zeroBalanceEmployees: number;
  };
  byType: NamedMetric[];
  byDept: NamedMetric[];
  byStatus: NamedMetric[];
  monthly: NamedMetric[];
  requests: LeaveRequestRecord[];
  generatedAt: string;
};

export function buildLeaveDashboard(
  basics: LeaveReportBasics,
  filters: ManagementReportFilters,
  scope: EmployeeScope,
): LeaveManagementDashboard {
  const today = new Date().toISOString().slice(0, 10);
  const requests = basics.requests.filter((r) => {
    if (!employeeInManagementFilters(r.employeeId, filters, scope)) return false;
    // Overlap with selected range (same idea as ESS inbox — don't drop mid-range leaves).
    const start = String(r.fromDate ?? "").slice(0, 10);
    const end = String(r.toDate ?? start).slice(0, 10);
    if (filters.dateFrom && end && end < filters.dateFrom) return false;
    if (filters.dateTo && start && start > filters.dateTo) return false;
    return true;
  });
  const statusOf = (r: LeaveRequestRecord) => String(r.status || "").toLowerCase();
  const approved = requests.filter((r) => statusOf(r) === "approved").length;
  const pending = requests.filter((r) =>
    ["draft", "submitted", "manager_approved"].includes(statusOf(r)),
  ).length;
  const rejected = requests.filter((r) => statusOf(r) === "rejected").length;
  const cancelled = requests.filter((r) => statusOf(r) === "cancelled").length;
  const totalDays = requests.reduce((s, r) => s + (Number(r.totalDays) || 0), 0);
  const empIds = new Set(requests.map((r) => r.employeeId));
  const currentlyOnLeave = requests.filter((r) => {
    if (statusOf(r) !== "approved") return false;
    const a = String(r.fromDate ?? "").slice(0, 10);
    const b = String(r.toDate ?? "").slice(0, 10);
    return a <= today && b >= today;
  }).length;

  const balances = basics.balances.filter((b) =>
    employeeInManagementFilters(b.employeeId, filters, scope),
  );
  const entitlement = balances.reduce((s, b) => s + (Number(b.allocated) || 0), 0);
  const availed = balances.reduce((s, b) => s + (Number(b.used) || 0), 0);
  const balance = balances.reduce((s, b) => s + (Number(b.available) || 0), 0);
  const byEmpBal = new Map<string, number>();
  for (const b of balances) {
    byEmpBal.set(b.employeeId, (byEmpBal.get(b.employeeId) ?? 0) + (Number(b.available) || 0));
  }
  let zeroBalanceEmployees = 0;
  for (const v of byEmpBal.values()) {
    if (v <= 0) zeroBalanceEmployees += 1;
  }

  const byType = new Map<string, number>();
  const byDept = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const monthly = new Map<string, number>();
  for (const r of requests) {
    byType.set(r.leaveTypeName || "Other", (byType.get(r.leaveTypeName || "Other") ?? 0) + 1);
    byDept.set(
      r.departmentName || "Unassigned",
      (byDept.get(r.departmentName || "Unassigned") ?? 0) + (Number(r.totalDays) || 0),
    );
    byStatus.set(statusOf(r) || "draft", (byStatus.get(statusOf(r) || "draft") ?? 0) + 1);
    const m = String(r.fromDate ?? "").slice(0, 7);
    if (m) monthly.set(m, (monthly.get(m) ?? 0) + (Number(r.totalDays) || 0));
  }

  return {
    kpis: {
      totalRequests: requests.length,
      approved,
      pending,
      rejected,
      cancelled,
      totalDays: Math.round(totalDays * 10) / 10,
      avgDays: empIds.size ? Math.round((totalDays / empIds.size) * 10) / 10 : 0,
      currentlyOnLeave,
      entitlement: Math.round(entitlement * 10) / 10,
      availed: Math.round(availed * 10) / 10,
      balance: Math.round(balance * 10) / 10,
      zeroBalanceEmployees,
    },
    byType: topNamed(byType),
    byDept: topNamed(byDept),
    byStatus: topNamed(byStatus),
    monthly: [...monthly.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, value]) => ({ label, value: Math.round(value * 10) / 10 })),
    requests,
    generatedAt: new Date().toISOString(),
  };
}

export async function loadLeaveManagementDashboard(
  filters: ManagementReportFilters,
): Promise<LeaveManagementDashboard> {
  const [basics, empDir] = await Promise.all([
    loadLeaveReportBasics(),
    loadEmployeeDirectory().catch(() => null),
  ]);
  const scope = buildEmployeeScope(empDir);
  // Prefer tags from leave basics when present
  for (const [id, tags] of basics.employeeTags.entries()) {
    scope.tagsById.set(id, tags);
  }
  return buildLeaveDashboard(basics, filters, scope);
}

export function formatReportTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleString("en-IN");
  } catch {
    return iso;
  }
}
