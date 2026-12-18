"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, Loader2, RefreshCw } from "lucide-react";

import { HrAuthBanner, HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import {
  employeeMatchesWorkforceFilter,
  ReportLoadingBar,
  ReportWorkforceToggle,
  useReportPaging,
  type ReportWorkforceFilter,
} from "@/components/hr/reports/report-list-controls";
import { SetupField, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isAuthenticated } from "@/lib/auth";
import {
  buildPayrollCycle,
  listPayrollCycleOptions,
  readPayrollCutoverDay,
} from "@/lib/payroll-cycle";
import { downloadXlsx } from "@/lib/spreadsheet";
import { ApiClientError, formatApiError, resourceService } from "@/services/api-client";
import { loadAttendanceDirectory } from "@/services/attendance-management-service";
import { loadLeaveReportBasics } from "@/services/leave-report-basics";

type CutMode = "snapshot_21" | "month_end";

type CycleCutRow = {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  tags: string[];
  openingLeaveBal: number;
  closingLeaveBal: number;
  leaveApplied: number;
  leaveAppliedDays: number;
  leaveApproved: number;
  leaveApprovedDays: number;
  leaveRejected: number;
  leavePending: number;
  leavePendingDays: number;
  regularizationApplied: number;
  regularizationApproved: number;
  regularizationRejected: number;
  regularizationPending: number;
  present: number;
  half: number;
  od: number;
  leaveDays: number;
  absent: number;
  payableLike: number;
};

type QueueRow = {
  id: string;
  employee_id?: string;
  status?: string;
  duty_date?: string;
  attendance_date?: string;
  created_at?: string;
  [key: string]: unknown;
};

function overlaps(from: string, to: string, start: string, end: string): boolean {
  return from <= end && to >= start;
}

function statusBucket(status: string): "approved" | "rejected" | "pending" | "other" {
  const s = status.toLowerCase();
  if (s === "approved" || s === "manager_approved") return "approved";
  if (s === "rejected" || s === "cancelled") return "rejected";
  if (s === "draft" || s === "submitted" || s === "pending") return "pending";
  return "other";
}

const thClass =
  "border border-border bg-muted/50 px-3 py-2 text-left align-bottom font-medium";
const tdClass = "border border-border px-3 py-2 align-middle";

async function listQueue(path: string): Promise<QueueRow[]> {
  try {
    const res = await resourceService.list<QueueRow>(path, { page_size: 500 });
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}

export function CycleCutReportPage() {
  const cutover = readPayrollCutoverDay();
  const cycles = useMemo(() => listPayrollCycleOptions(12, cutover), [cutover]);
  const [anchor, setAnchor] = useState(cycles[0]?.value ?? "");
  const [mode, setMode] = useState<CutMode>("snapshot_21");
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<CycleCutRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [authError, setAuthError] = useState(false);

  const cycle = useMemo(
    () =>
      cycles.find((c) => c.value === anchor)?.cycle ??
      buildPayrollCycle(anchor || "2026-11", cutover),
    [cycles, anchor, cutover],
  );

  const load = useCallback(async () => {
    if (!isAuthenticated()) {
      setAuthError(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setAuthError(false);
    try {
      const [attendance, leave, corrections, onDuty] = await Promise.all([
        loadAttendanceDirectory(
          { dateFrom: cycle.start, dateTo: cycle.end },
          null,
          { includePunches: false },
        ),
        loadLeaveReportBasics(),
        listQueue("/hr/attendance-corrections"),
        listQueue("/hr/on-duty-requests"),
      ]);

      const byId = new Map<string, CycleCutRow>();
      const deptByEmp = new Map(
        (attendance.options.employees ?? []).map((e) => [e.id, e.departmentName || "—"]),
      );

      for (const e of leave.employees) {
        byId.set(e.id, {
          employeeId: e.id,
          employeeCode: e.code || "—",
          employeeName: String(e.label || "").split(" · ")[0] || e.code || e.id,
          department: deptByEmp.get(e.id) || "—",
          tags: leave.employeeTags.get(e.id) ?? [],
          openingLeaveBal: 0,
          closingLeaveBal: 0,
          leaveApplied: 0,
          leaveAppliedDays: 0,
          leaveApproved: 0,
          leaveApprovedDays: 0,
          leaveRejected: 0,
          leavePending: 0,
          leavePendingDays: 0,
          regularizationApplied: 0,
          regularizationApproved: 0,
          regularizationRejected: 0,
          regularizationPending: 0,
          present: 0,
          half: 0,
          od: 0,
          leaveDays: 0,
          absent: 0,
          payableLike: 0,
        });
      }

      // Ensure attendance-only employees still appear.
      for (const e of attendance.options.employees) {
        if (byId.has(e.id)) continue;
        byId.set(e.id, {
          employeeId: e.id,
          employeeCode: e.code || "—",
          employeeName: String(e.label || "").split(" · ")[0] || e.code || e.id,
          department: e.departmentName || "—",
          tags: e.tags ?? leave.employeeTags.get(e.id) ?? [],
          openingLeaveBal: 0,
          closingLeaveBal: 0,
          leaveApplied: 0,
          leaveAppliedDays: 0,
          leaveApproved: 0,
          leaveApprovedDays: 0,
          leaveRejected: 0,
          leavePending: 0,
          leavePendingDays: 0,
          regularizationApplied: 0,
          regularizationApproved: 0,
          regularizationRejected: 0,
          regularizationPending: 0,
          present: 0,
          half: 0,
          od: 0,
          leaveDays: 0,
          absent: 0,
          payableLike: 0,
        });
      }

      for (const bal of leave.balances) {
        const row = byId.get(bal.employeeId);
        if (!row) continue;
        row.closingLeaveBal += Number(bal.available ?? 0) || 0;
        row.openingLeaveBal +=
          (Number(bal.opening ?? 0) || 0) +
          (Number(bal.carryForward ?? 0) || 0) +
          (Number(bal.allocated ?? 0) || 0);
      }

      for (const r of leave.requests) {
        const row = byId.get(r.employeeId);
        if (!row) continue;
        const from = (r.fromDate || "").slice(0, 10);
        const to = (r.toDate || from).slice(0, 10);
        if (!from || !overlaps(from, to, cycle.start, cycle.end)) continue;
        const days = Number(r.totalDays ?? 0) || 0;
        row.leaveApplied += 1;
        row.leaveAppliedDays += days;
        const bucket = statusBucket(r.status || "");
        if (bucket === "approved") {
          row.leaveApproved += 1;
          row.leaveApprovedDays += days;
        } else if (bucket === "rejected") {
          row.leaveRejected += 1;
        } else if (bucket === "pending") {
          row.leavePending += 1;
          row.leavePendingDays += days;
        }
      }

      for (const r of attendance.records) {
        const row = byId.get(r.employeeId);
        if (!row) continue;
        const d = (r.attendanceDate || "").slice(0, 10);
        if (d < cycle.start || d > cycle.end) continue;
        const st = (r.status || r.apiStatus || "").toLowerCase();
        if (st === "present" || st === "late" || st === "work_from_home" || st === "early_exit") {
          row.present += 1;
        } else if (st === "half_day") {
          row.half += 1;
        } else if (st === "on_duty") {
          row.od += 1;
        } else if (st === "leave") {
          row.leaveDays += 1;
        } else if (st === "absent" || st === "missed_punch" || st === "miss_punch") {
          row.absent += 1;
        }
      }

      const odFromAttendance = new Set(
        [...byId.values()].filter((r) => r.od > 0).map((r) => r.employeeId),
      );
      for (const od of onDuty) {
        const empId = String(od.employee_id || "");
        const row = byId.get(empId);
        if (!row || odFromAttendance.has(empId)) continue;
        const d = String(od.duty_date || "").slice(0, 10);
        if (d && (d < cycle.start || d > cycle.end)) continue;
        if (statusBucket(String(od.status || "")) === "approved") row.od += 1;
      }

      for (const c of corrections) {
        const empId = String(c.employee_id || "");
        const row = byId.get(empId);
        if (!row) continue;
        const d = String(c.attendance_date || c.created_at || "").slice(0, 10);
        if (d && d.length >= 10 && (d < cycle.start || d > cycle.end)) continue;
        row.regularizationApplied += 1;
        const bucket = statusBucket(String(c.status || ""));
        if (bucket === "approved") row.regularizationApproved += 1;
        else if (bucket === "rejected") row.regularizationRejected += 1;
        else if (bucket === "pending") row.regularizationPending += 1;
      }

      const next = [...byId.values()]
        .map((row) => ({
          ...row,
          openingLeaveBal: Math.round(row.openingLeaveBal * 10) / 10,
          closingLeaveBal: Math.round(row.closingLeaveBal * 10) / 10,
          payableLike: Math.round((row.present + row.half * 0.5 + row.leaveDays) * 10) / 10,
        }))
        .sort((a, b) =>
          a.employeeName.localeCompare(b.employeeName, undefined, { sensitivity: "base" }),
        );
      setRows(next);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) setAuthError(true);
      else toast(formatApiError(err, "Couldn't load cycle cut report."), "error");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [cycle.start, cycle.end]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (!employeeMatchesWorkforceFilter(r.tags, workforce)) return false;
      if (!q) return true;
      return [r.employeeCode, r.employeeName, r.department].join(" ").toLowerCase().includes(q);
    });
  }, [rows, search, workforce]);

  const { pageRows, Pagination, total } = useReportPaging(filtered);

  const totals = useMemo(() => {
    return filtered.reduce(
      (acc, r) => {
        acc.leaveApplied += r.leaveApplied;
        acc.regularizationApplied += r.regularizationApplied;
        acc.present += r.present;
        acc.absent += r.absent;
        acc.leavePending += r.leavePending;
        return acc;
      },
      { leaveApplied: 0, regularizationApplied: 0, present: 0, absent: 0, leavePending: 0 },
    );
  }, [filtered]);

  async function exportExcel() {
    if (!filtered.length) {
      toast("Nothing to export.", "error");
      return;
    }
    setExporting(true);
    try {
      // Full filtered set — not just the current page.
      const sheetRows =
        mode === "snapshot_21"
          ? filtered.map((r) => ({
              Code: r.employeeCode,
              Employee: r.employeeName,
              Department: r.department,
              Workforce: employeeMatchesWorkforceFilter(r.tags, "client") ? "Client" : "Office",
              "Leave — Applied": r.leaveApplied,
              "Leave — Applied days": r.leaveAppliedDays,
              "Leave — Pending": r.leavePending,
              "Leave — Pending days": r.leavePendingDays,
              "Regularization — Applied": r.regularizationApplied,
              "Regularization — Pending": r.regularizationPending,
              Present: r.present,
              "Half day": r.half,
              OD: r.od,
              Absent: r.absent,
            }))
          : filtered.map((r) => ({
              Code: r.employeeCode,
              Employee: r.employeeName,
              Department: r.department,
              Workforce: employeeMatchesWorkforceFilter(r.tags, "client") ? "Client" : "Office",
              "Present (final)": r.present,
              "Half day": r.half,
              "Payable (P+H/2+L)": r.payableLike,
              "Leave approved": r.leaveApproved,
              "Leave approved days": r.leaveApprovedDays,
              "Leave rejected": r.leaveRejected,
              "Leave pending": r.leavePending,
              "Regularization approved": r.regularizationApproved,
              "Regularization rejected": r.regularizationRejected,
              "Regularization pending": r.regularizationPending,
              OD: r.od,
              Absent: r.absent,
              "Closing leave bal": r.closingLeaveBal,
            }));
      await downloadXlsx(
        `cycle-cut-${workforce}-${mode}-${cycle.start}_to_${cycle.end}.xlsx`,
        [{ name: mode === "snapshot_21" ? "21st Snapshot" : "Month End", rows: sheetRows }],
      );
      toast(`Excel downloaded (${filtered.length} employees)`);
    } catch {
      toast("Could not download Excel", "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-5">
      <SetupToastHost />
      <PageHeader
        title="Cycle cut report"
        description="21st snapshot and month-end close — leave, present, OD, absent, and regularization per employee."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading || exporting || !filtered.length}
              onClick={() => void exportExcel()}
            >
              {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <FileSpreadsheet className="size-3.5" />}
              Excel
            </Button>
            <Button
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              Refresh
            </Button>
          </div>
        }
      />

      {authError ? <HrAuthBanner /> : null}

      <div className="grid gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2">
          <SetupField label="Pay cycle">
            <SetupSelect value={anchor} onChange={(e) => setAnchor(e.target.value)}>
              {cycles.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </SetupSelect>
          </SetupField>
        </div>
        <SetupField label="Report cut">
          <SetupSelect value={mode} onChange={(e) => setMode(e.target.value as CutMode)}>
            <option value="snapshot_21">21st snapshot</option>
            <option value="month_end">Month-end close</option>
          </SetupSelect>
        </SetupField>
        <SetupField label="Search">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name or code…"
            className="h-8 cursor-pointer transition-colors duration-200"
          />
        </SetupField>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <ReportWorkforceToggle value={workforce} onChange={setWorkforce} />
        <HrStatusBadge status={cycle.label} />
        <span className="text-xs text-muted-foreground">
          {mode === "snapshot_21" ? "21st snapshot" : "Month-end"} · showing {pageRows.length} of{" "}
          {total}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          Leave applied {totals.leaveApplied} · Reg. {totals.regularizationApplied} · Present{" "}
          {totals.present} · Pending leave {totals.leavePending}
        </span>
      </div>

      {loading ? <ReportLoadingBar label="Loading cycle cut…" /> : null}
      {!loading && !filtered.length ? (
        <HrEmptyState
          title="No employees for this filter"
          description="Try All / Office / Client, or pick another pay cycle."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] border-collapse text-left text-sm">
              <thead className="bg-muted/50 text-[11px] uppercase text-muted-foreground">
                {mode === "snapshot_21" ? (
                  <>
                    <tr>
                      <th rowSpan={2} className={thClass}>
                        Code
                      </th>
                      <th rowSpan={2} className={thClass}>
                        Employee
                      </th>
                      <th rowSpan={2} className={thClass}>
                        Dept
                      </th>
                      <th colSpan={2} className={`${thClass} text-center`}>
                        Leave
                      </th>
                      <th colSpan={2} className={`${thClass} text-center`}>
                        Regularization
                      </th>
                      <th rowSpan={2} className={`${thClass} text-right`}>
                        Present
                      </th>
                      <th rowSpan={2} className={`${thClass} text-right`}>
                        OD
                      </th>
                      <th rowSpan={2} className={`${thClass} text-right`}>
                        Absent
                      </th>
                    </tr>
                    <tr>
                      <th className={`${thClass} text-right normal-case tracking-normal`}>Applied</th>
                      <th className={`${thClass} text-right normal-case tracking-normal`}>Pending</th>
                      <th className={`${thClass} text-right normal-case tracking-normal`}>Applied</th>
                      <th className={`${thClass} text-right normal-case tracking-normal`}>Pending</th>
                    </tr>
                  </>
                ) : (
                  <tr>
                    <th className={thClass}>Code</th>
                    <th className={thClass}>Employee</th>
                    <th className={thClass}>Dept</th>
                    <th className={`${thClass} text-right`}>Present</th>
                    <th className={`${thClass} text-right`}>Payable</th>
                    <th className={`${thClass} text-right`}>Leave OK</th>
                    <th className={`${thClass} text-right`}>Leave rejected</th>
                    <th className={`${thClass} text-right`}>Leave pending</th>
                    <th className={`${thClass} text-right`}>Reg. OK</th>
                    <th className={`${thClass} text-right`}>Reg. pending</th>
                    <th className={`${thClass} text-right`}>OD</th>
                    <th className={`${thClass} text-right`}>Absent</th>
                    <th className={`${thClass} text-right`}>Closing leave</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 10 }, (_, i) => (
                      <tr key={`loading-${i}`} className="bg-card">
                        {Array.from(
                          { length: mode === "snapshot_21" ? 10 : 13 },
                          (_, j) => (
                            <td key={j} className={`${tdClass} h-10`} />
                          ),
                        )}
                      </tr>
                    ))
                  : pageRows.map((r) =>
                      mode === "snapshot_21" ? (
                        <tr key={r.employeeId} className="bg-card hover:bg-muted/20">
                          <td className={`${tdClass} font-medium`}>{r.employeeCode}</td>
                          <td className={tdClass}>{r.employeeName}</td>
                          <td className={`${tdClass} text-muted-foreground`}>{r.department}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.leaveApplied}
                            {r.leaveAppliedDays > 0 ? (
                              <span className="text-muted-foreground"> · {r.leaveAppliedDays}d</span>
                            ) : null}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.leavePending}
                            {r.leavePendingDays > 0 ? (
                              <span className="text-muted-foreground"> · {r.leavePendingDays}d</span>
                            ) : null}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.regularizationApplied}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.regularizationPending}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.present}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.od}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.absent}</td>
                        </tr>
                      ) : (
                        <tr key={r.employeeId} className="bg-card hover:bg-muted/20">
                          <td className={`${tdClass} font-medium`}>{r.employeeCode}</td>
                          <td className={tdClass}>{r.employeeName}</td>
                          <td className={`${tdClass} text-muted-foreground`}>{r.department}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.present}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.payableLike}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.leaveApproved}
                            <span className="text-muted-foreground"> / {r.leaveApprovedDays}d</span>
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.leaveRejected}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.leavePending}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.regularizationApproved}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>
                            {r.regularizationPending}
                          </td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.od}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.absent}</td>
                          <td className={`${tdClass} text-right tabular-nums`}>{r.closingLeaveBal}</td>
                        </tr>
                      ),
                    )}
              </tbody>
            </table>
          </div>
          {!loading ? Pagination : null}
        </div>
      )}
      {!loading ? (
        <p className="text-[11px] text-muted-foreground">
          Screen shows 10 rows per page. Excel export always includes the full Office/Client filter
          result ({filtered.length} row{filtered.length === 1 ? "" : "s"}).
        </p>
      ) : null}
    </div>
  );
}
