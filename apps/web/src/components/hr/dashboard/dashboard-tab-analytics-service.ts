import { defaultManagementFilters } from "@/components/hr/reports/management/types";
import type { DashboardAnalyticsTabId } from "@/components/hr/dashboard/dashboard-tab-switcher";
import { ApiClientError, apiClient, resourceService } from "@/services/api-client";
import { loadAttendanceDirectory } from "@/services/attendance-management-service";
import {
  buildAttendanceDashboard,
  buildEmployeeScope,
  type AttendanceManagementDashboard,
} from "@/services/management-report-service";
import { loadLeaveReportBasics, type LeaveReportBasics } from "@/services/leave-report-basics";
import { loadHrEssInbox } from "@/services/hr-ess-inbox-service";
import { readPayrollCutoverDay } from "@/lib/payroll-cycle";
import {
  findPayrollRunForMonth,
  formatInr,
  listPayrollRunEmployeeLines,
  loadPayrollDirectory,
  previewPayrollRunEmployees,
} from "@/services/payroll-management-service";
import { loadEmployeeDirectory } from "@/services/employee-management-service";
import type { AttendanceRecord } from "@/types/attendance-management";
import type { LeaveRequestRecord } from "@/types/leave-management";
import type { PayrollRunEmployeeLine } from "@/types/payroll-management";
import type { NamedCount } from "@/types/hr-executive-dashboard";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function monthStart(iso = todayIso()): string {
  return `${iso.slice(0, 7)}-01`;
}

function sumNamed(rows: NamedCount[]): number {
  return rows.reduce((s, r) => s + (Number(r.value) || 0), 0);
}

function countByLabel(
  records: AttendanceRecord[],
  picker: (r: AttendanceRecord) => string,
): NamedCount[] {
  const map = new Map<string, number>();
  for (const r of records) {
    const label = picker(r) || "Unassigned";
    map.set(label, (map.get(label) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 12);
}

function deptAttendancePct(records: AttendanceRecord[]): NamedCount[] {
  const presentByDept = new Map<string, number>();
  const totalByDept = new Map<string, number>();
  for (const r of records) {
    const dept = r.extension.departmentName || "Unassigned";
    totalByDept.set(dept, (totalByDept.get(dept) ?? 0) + 1);
    if (["present", "late", "work_from_home", "on_duty"].includes(r.status)) {
      presentByDept.set(dept, (presentByDept.get(dept) ?? 0) + 1);
    }
  }
  return [...totalByDept.entries()]
    .map(([label, total]) => ({
      label,
      value: total ? Math.round(((presentByDept.get(label) ?? 0) / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);
}

function hoursDistribution(records: AttendanceRecord[]): NamedCount[] {
  const buckets = new Map<string, number>([
    ["0–4 h", 0],
    ["4–6 h", 0],
    ["6–8 h", 0],
    ["8+ h", 0],
  ]);
  for (const r of records) {
    const h = Number(r.workingHours) || 0;
    if (h < 4) buckets.set("0–4 h", (buckets.get("0–4 h") ?? 0) + 1);
    else if (h < 6) buckets.set("4–6 h", (buckets.get("4–6 h") ?? 0) + 1);
    else if (h < 8) buckets.set("6–8 h", (buckets.get("6–8 h") ?? 0) + 1);
    else buckets.set("8+ h", (buckets.get("8+ h") ?? 0) + 1);
  }
  return [...buckets.entries()].map(([label, value]) => ({ label, value }));
}

function deductionSum(line: PayrollRunEmployeeLine, pattern: RegExp): number {
  return line.deductionItems.reduce(
    (s, d) => (pattern.test(d.label) ? s + (Number(d.amount) || 0) : s),
    0,
  );
}

function employerPfFromLine(line: PayrollRunEmployeeLine): number {
  if (line.employerContribution && line.employerContribution > 0) {
    return line.employerContribution;
  }
  const fromDed = line.deductionItems.find((d) => /employer\s*pf/i.test(d.label));
  return fromDed ? Number(fromDed.amount) || 0 : 0;
}

function aggregatePayrollLines(lines: PayrollRunEmployeeLine[]) {
  let gross = 0;
  let net = 0;
  let employerPf = 0;
  let tds = 0;
  const earningsMap = new Map<string, number>();
  const deptSpend = new Map<string, number>();
  for (const line of lines) {
    gross += Number(line.gross) || 0;
    net += Number(line.net) || 0;
    employerPf += employerPfFromLine(line);
    tds += deductionSum(line, /tds|income\s*tax/i);
    for (const e of line.earnings) {
      const key = e.label || "Other";
      earningsMap.set(key, (earningsMap.get(key) ?? 0) + (Number(e.amount) || 0));
    }
    const dept = line.department || "Unassigned";
    deptSpend.set(dept, (deptSpend.get(dept) ?? 0) + (Number(line.net) || 0));
  }
  const componentDistribution: NamedCount[] = [...earningsMap.entries()]
    .map(([label, value]) => ({ label, value: Math.round(value) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);
  const deptExpenditure: NamedCount[] = [...deptSpend.entries()]
    .map(([label, value]) => ({ label, value: Math.round(value) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);
  return {
    gross: Math.round(gross),
    net: Math.round(net),
    employerPf: Math.round(employerPf),
    tds: Math.round(tds),
    payrollCost: Math.round(gross + employerPf),
    componentDistribution,
    deptExpenditure,
    employeeCount: lines.length,
  };
}

function leaveStatusBucket(status: string): string {
  const s = status.toLowerCase();
  if (["approved", "manager_approved"].includes(s)) return "Approved";
  if (["rejected", "cancelled"].includes(s)) return "Rejected";
  if (["draft", "submitted", "manager_review", "hr_review", "director_review", "send_back", "info_requested"].includes(s)) {
    return "Pending";
  }
  return status || "Other";
}

function dateInRange(iso: string, from: string, to: string): boolean {
  const d = iso.slice(0, 10);
  return (!from || d >= from) && (!to || d <= to);
}

function leaveSpansToday(req: LeaveRequestRecord, today: string): boolean {
  if (!["approved", "manager_approved"].includes(req.status.toLowerCase())) return false;
  return dateInRange(today, req.fromDate, req.toDate) || (req.fromDate <= today && req.toDate >= today);
}

export type AttendanceTabData = {
  today: AttendanceManagementDashboard;
  month: AttendanceManagementDashboard;
  pendingRegularization: number;
  byShift: NamedCount[];
  byLocation: NamedCount[];
  hoursDistribution: NamedCount[];
  deptAttendancePct: NamedCount[];
};

export type PayrollTabData = {
  month: string;
  monthLabel: string;
  totals: ReturnType<typeof aggregatePayrollLines>;
  statusMix: NamedCount[];
  monthlyTrend: NamedCount[];
  formatted: {
    gross: string;
    net: string;
    employerPf: string;
    tds: string;
    payrollCost: string;
  };
};

export type LeaveTabData = {
  basics: LeaveReportBasics;
  kpis: {
    total: number;
    approved: number;
    pending: number;
    rejected: number;
    onLeaveToday: number;
  };
  byType: NamedCount[];
  byStatus: NamedCount[];
  byDept: NamedCount[];
  monthlyTrend: NamedCount[];
  balanceSummary: NamedCount[];
  upcomingApproved: LeaveRequestRecord[];
};

export type AuditLogRow = {
  id: string;
  entity_name: string;
  entity_id: string;
  operation: string;
  performed_at: string;
  performed_by?: string | null;
};

export type AuditEventRow = {
  id: string;
  event_type: string;
  severity: string;
  performed_at: string;
};

export type AuditTabData = {
  permissionDenied: boolean;
  logs: AuditLogRow[];
  events: AuditEventRow[];
  kpis: {
    totalEvents: number;
    successful: number;
    failed: number;
    unauthorizedAttempts: number;
  };
  byModule: NamedCount[];
  dailyTrend: NamedCount[];
  monthlyTrend: NamedCount[];
  recentCritical: AuditLogRow[];
  documentCount: number | null;
};

export type DashboardTabAnalyticsCache = Partial<{
  attendance: AttendanceTabData;
  payroll: PayrollTabData;
  leave: LeaveTabData;
  audit: AuditTabData;
}>;

async function loadAttendanceTabData(): Promise<AttendanceTabData> {
  const today = todayIso();
  const from = monthStart(today);
  const filters = defaultManagementFilters();
  const empDir = await loadEmployeeDirectory().catch(() => null);
  const scope = buildEmployeeScope(empDir);

  const [todayDir, monthDir, inbox] = await Promise.all([
    loadAttendanceDirectory({ dateFrom: today, dateTo: today }, null, { includePunches: false }),
    loadAttendanceDirectory({ dateFrom: from, dateTo: today }, null, { includePunches: false }),
    loadHrEssInbox().catch(() => []),
  ]);

  const todayDash = buildAttendanceDashboard(todayDir, { ...filters, dateFrom: today, dateTo: today }, scope);
  const monthDash = buildAttendanceDashboard(monthDir, { ...filters, dateFrom: from, dateTo: today }, scope);
  const monthRecords = monthDir.records ?? [];

  const pendingFromInbox = inbox.filter(
    (i) => i.category === "attendance_correction" && i.pending,
  ).length;
  const pendingFromRecords = monthRecords.filter(
    (r) => r.approvalStatus === "pending" || r.extension.approvalStatus === "pending",
  ).length;

  return {
    today: todayDash,
    month: monthDash,
    pendingRegularization: pendingFromInbox + pendingFromRecords,
    byShift: countByLabel(monthRecords, (r) => r.extension.shiftName || "No shift"),
    byLocation: countByLabel(monthRecords, (r) => r.extension.location || r.location || "No location"),
    hoursDistribution: hoursDistribution(monthRecords),
    deptAttendancePct: deptAttendancePct(monthRecords),
  };
}

async function loadPayrollTabData(): Promise<PayrollTabData> {
  const today = todayIso();
  const month = today.slice(0, 7);
  const dir = await loadPayrollDirectory();
  const matched = findPayrollRunForMonth(dir.runs, month);
  let lines: PayrollRunEmployeeLine[] = [];
  if (matched) {
    lines = listPayrollRunEmployeeLines(matched.id, {
      start: matched.cycleStart,
      end: matched.cycleEnd,
    });
  } else {
    const preview = await previewPayrollRunEmployees(month, readPayrollCutoverDay(), {
      workforceCategory: "office",
    });
    lines = preview.lines;
  }

  const totals = aggregatePayrollLines(lines);
  const statusMix: NamedCount[] = [
    { label: "Draft", value: dir.runs.filter((r) => r.status === "draft").length },
    { label: "Processing", value: dir.runs.filter((r) => r.status === "processing").length },
    {
      label: "Approved / Paid",
      value: dir.runs.filter((r) =>
        ["approved", "paid", "locked", "pending_hr", "pending_finance"].includes(r.status),
      ).length,
    },
    { label: "Locked", value: dir.runs.filter((r) => r.status === "locked").length },
  ].filter((r) => r.value > 0);

  const monthlyTrend: NamedCount[] = [...dir.runs]
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-6)
    .map((r) => ({ label: r.monthLabel || r.month, value: Math.round(r.netTotal) }));

  return {
    month,
    monthLabel: matched?.monthLabel || month,
    totals,
    statusMix,
    monthlyTrend,
    formatted: {
      gross: formatInr(totals.gross),
      net: formatInr(totals.net),
      employerPf: formatInr(totals.employerPf),
      tds: formatInr(totals.tds),
      payrollCost: formatInr(totals.payrollCost),
    },
  };
}

function buildLeaveTabData(basics: LeaveReportBasics): LeaveTabData {
  const today = todayIso();
  const requests = basics.requests;
  const kpis = {
    total: requests.length,
    approved: requests.filter((r) => leaveStatusBucket(r.status) === "Approved").length,
    pending: requests.filter((r) => leaveStatusBucket(r.status) === "Pending").length,
    rejected: requests.filter((r) => leaveStatusBucket(r.status) === "Rejected").length,
    onLeaveToday: requests.filter((r) => leaveSpansToday(r, today)).length,
  };

  const byType = new Map<string, number>();
  const byStatus = new Map<string, number>();
  const byDept = new Map<string, number>();
  const byMonth = new Map<string, number>();
  for (const r of requests) {
    const type = r.leaveTypeName || r.leaveTypeCode || "Leave";
    byType.set(type, (byType.get(type) ?? 0) + 1);
    const st = leaveStatusBucket(r.status);
    byStatus.set(st, (byStatus.get(st) ?? 0) + 1);
    const dept = r.departmentName || "Unassigned";
    byDept.set(dept, (byDept.get(dept) ?? 0) + 1);
    const m = (r.fromDate || r.appliedOn).slice(0, 7);
    if (m) byMonth.set(m, (byMonth.get(m) ?? 0) + r.totalDays);
  }

  const balanceSummary = new Map<string, { available: number; used: number }>();
  for (const b of basics.balances) {
    const key = b.leaveTypeName || b.leaveTypeCode || "Leave";
    const prev = balanceSummary.get(key) ?? { available: 0, used: 0 };
    balanceSummary.set(key, {
      available: prev.available + (Number(b.available) || 0),
      used: prev.used + (Number(b.used) || 0),
    });
  }

  const upcomingApproved = requests
    .filter((r) => {
      if (leaveStatusBucket(r.status) !== "Approved") return false;
      return r.fromDate >= today;
    })
    .sort((a, b) => a.fromDate.localeCompare(b.fromDate))
    .slice(0, 8);

  return {
    basics,
    kpis,
    byType: [...byType.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
    byStatus: [...byStatus.entries()].map(([label, value]) => ({ label, value })),
    byDept: [...byDept.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 10),
    monthlyTrend: [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-6)
      .map(([label, value]) => ({ label, value: Math.round(value) })),
    balanceSummary: [...balanceSummary.entries()].map(([label, v]) => ({
      label,
      value: Math.round(v.available),
    })),
    upcomingApproved,
  };
}

async function loadLeaveTabData(): Promise<LeaveTabData> {
  const basics = await loadLeaveReportBasics();
  return buildLeaveTabData(basics);
}

async function loadAuditTabData(): Promise<AuditTabData> {
  let permissionDenied = false;
  let logs: AuditLogRow[] = [];
  let events: AuditEventRow[] = [];
  let documentCount: number | null = null;

  try {
    const res = await apiClient<AuditLogRow[]>("/audit/logs");
    logs = (Array.isArray(res.data) ? res.data : []).map((row) => ({
      id: String(row.id),
      entity_name: String(row.entity_name ?? ""),
      entity_id: String(row.entity_id ?? ""),
      operation: String(row.operation ?? ""),
      performed_at: String(row.performed_at ?? ""),
      performed_by: row.performed_by != null ? String(row.performed_by) : null,
    }));
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 403) {
      permissionDenied = true;
    }
  }

  if (!permissionDenied) {
    try {
      const evRes = await apiClient<AuditEventRow[]>("/audit/events");
      events = (Array.isArray(evRes.data) ? evRes.data : []).map((e) => ({
        id: String(e.id),
        event_type: String(e.event_type ?? ""),
        severity: String(e.severity ?? ""),
        performed_at: String(e.performed_at ?? ""),
      }));
    } catch {
      events = [];
    }
  }

  try {
    const docs = await resourceService.list<Record<string, unknown>>("/hr/employee-documents", {
      page: 1,
      page_size: 200,
    });
    const rows = Array.isArray(docs.data) ? docs.data : [];
    documentCount = rows.length < 200 ? rows.length : null;
  } catch {
    documentCount = null;
  }

  const failedOps = logs.filter((l) => /fail|error|denied/i.test(l.operation)).length;
  const successful = logs.length - failedOps;
  const unauthorizedAttempts = events.filter(
    (e) =>
      /unauthor|forbidden|denied|login.*fail/i.test(e.event_type) ||
      /high|critical/i.test(e.severity),
  ).length;

  const byModuleMap = new Map<string, number>();
  const byDay = new Map<string, number>();
  const byMonth = new Map<string, number>();
  for (const l of logs) {
    const mod = l.entity_name || "Unknown";
    byModuleMap.set(mod, (byModuleMap.get(mod) ?? 0) + 1);
    const day = l.performed_at.slice(0, 10);
    if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
    const mo = l.performed_at.slice(0, 7);
    if (mo) byMonth.set(mo, (byMonth.get(mo) ?? 0) + 1);
  }

  const recentCritical = [...logs]
    .filter((l) => /delete|reject|fail|security/i.test(l.operation))
    .sort((a, b) => b.performed_at.localeCompare(a.performed_at))
    .slice(0, 12);

  return {
    permissionDenied,
    logs,
    events,
    kpis: {
      totalEvents: logs.length,
      successful,
      failed: failedOps,
      unauthorizedAttempts,
    },
    byModule: [...byModuleMap.entries()]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10),
    dailyTrend: [...byDay.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([label, value]) => ({ label: label.slice(5), value })),
    monthlyTrend: [...byMonth.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-6)
      .map(([label, value]) => ({ label, value })),
    recentCritical,
    documentCount,
  };
}

export type AsyncTabId = keyof DashboardTabAnalyticsCache;

export async function loadDashboardTabAnalytics(
  tab: AsyncTabId,
): Promise<DashboardTabAnalyticsCache[AsyncTabId]> {
  switch (tab) {
    case "attendance":
      return loadAttendanceTabData();
    case "payroll":
      return loadPayrollTabData();
    case "leave":
      return loadLeaveTabData();
    case "audit":
      return loadAuditTabData();
    default:
      return undefined;
  }
}

export { sumNamed };