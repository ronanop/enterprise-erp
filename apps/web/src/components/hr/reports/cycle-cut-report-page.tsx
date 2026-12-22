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
import { ApiClientError, apiClient, formatApiError } from "@/services/api-client";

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

type CycleCutApiRow = {
  employee_id: string;
  employee_code?: string;
  employee_name?: string;
  department?: string;
  tags?: string[];
  opening_leave_bal?: number;
  closing_leave_bal?: number;
  leave_applied?: number;
  leave_applied_days?: number;
  leave_approved?: number;
  leave_approved_days?: number;
  leave_rejected?: number;
  leave_pending?: number;
  leave_pending_days?: number;
  regularization_applied?: number;
  regularization_approved?: number;
  regularization_rejected?: number;
  regularization_pending?: number;
  present?: number;
  half?: number;
  od?: number;
  leave_days?: number;
  absent?: number;
  payable_like?: number;
};

const thClass =
  "border border-border bg-muted/50 px-3 py-2 text-left align-bottom font-medium";
const tdClass = "border border-border px-3 py-2 align-middle";

function mapCycleCutRow(row: CycleCutApiRow): CycleCutRow {
  return {
    employeeId: String(row.employee_id || ""),
    employeeCode: row.employee_code || "—",
    employeeName: row.employee_name || row.employee_code || row.employee_id,
    department: row.department || "—",
    tags: Array.isArray(row.tags) ? row.tags : [],
    openingLeaveBal: Number(row.opening_leave_bal ?? 0) || 0,
    closingLeaveBal: Number(row.closing_leave_bal ?? 0) || 0,
    leaveApplied: Number(row.leave_applied ?? 0) || 0,
    leaveAppliedDays: Number(row.leave_applied_days ?? 0) || 0,
    leaveApproved: Number(row.leave_approved ?? 0) || 0,
    leaveApprovedDays: Number(row.leave_approved_days ?? 0) || 0,
    leaveRejected: Number(row.leave_rejected ?? 0) || 0,
    leavePending: Number(row.leave_pending ?? 0) || 0,
    leavePendingDays: Number(row.leave_pending_days ?? 0) || 0,
    regularizationApplied: Number(row.regularization_applied ?? 0) || 0,
    regularizationApproved: Number(row.regularization_approved ?? 0) || 0,
    regularizationRejected: Number(row.regularization_rejected ?? 0) || 0,
    regularizationPending: Number(row.regularization_pending ?? 0) || 0,
    present: Number(row.present ?? 0) || 0,
    half: Number(row.half ?? 0) || 0,
    od: Number(row.od ?? 0) || 0,
    leaveDays: Number(row.leave_days ?? 0) || 0,
    absent: Number(row.absent ?? 0) || 0,
    payableLike: Number(row.payable_like ?? 0) || 0,
  };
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
      const res = await apiClient<{ rows: CycleCutApiRow[] }>("/hr/reports/cycle-cut", {
        query: { date_from: cycle.start, date_to: cycle.end },
      });
      const payload = res.data?.rows ?? [];
      setRows(payload.map(mapCycleCutRow).filter((row) => row.employeeId));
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
