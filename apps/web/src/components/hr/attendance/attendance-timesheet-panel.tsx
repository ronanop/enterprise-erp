"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileSpreadsheet, FileText, Loader2, Search } from "lucide-react";

import { HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import {
  employeeMatchesWorkforceFilter,
  ReportWorkforceToggle,
  useReportPaging,
  type ReportWorkforceFilter,
} from "@/components/hr/reports/report-list-controls";
import { SetupField, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { toast } from "@/components/hr/setup/setup-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildAttendanceTimesheet,
  timesheetDateHeader,
  timesheetFileBase,
  timesheetToSpreadsheetRows,
  type TimesheetDayCode,
  type TimesheetMatrix,
} from "@/lib/attendance-timesheet";
import {
  buildPayrollCycle,
  listPayrollCycleOptions,
  readPayrollCutoverDay,
} from "@/lib/payroll-cycle";
import { downloadXlsx } from "@/lib/spreadsheet";
import { cn } from "@/lib/utils";
import {
  loadAttendanceDirectory,
  type AttendanceDirectory,
} from "@/services/attendance-management-service";
import { loadEmployeeDirectory } from "@/services/employee-management-service";
import { formatApiError } from "@/services/api-client";
import { downloadTimesheetReportPdf } from "@/utils/timesheet-report-pdf";

type PeriodMode = "cycle" | "month";

function monthOptions(count = 12) {
  const now = new Date();
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleString("en-IN", { month: "long", year: "numeric" });
    out.push({ value, label });
  }
  return out;
}

function dayCellClass(code: TimesheetDayCode): string {
  switch (code) {
    case "P":
    case "WFH":
    case "Late":
    case "EE":
    case "MP":
      return "bg-emerald-50 text-emerald-900";
    case "H":
      return "bg-amber-50 text-amber-900";
    case "L":
      return "bg-sky-50 text-sky-900";
    case "A":
      return "bg-rose-50 text-rose-900";
    case "WO":
    case "HOL":
      return "bg-muted/60 text-muted-foreground";
    default:
      return "text-muted-foreground/70";
  }
}

type Props = {
  /** Seed employees / options from parent when available. */
  directory: AttendanceDirectory | null;
};

export function AttendanceTimesheetPanel({ directory }: Props) {
  const cutover = readPayrollCutoverDay();
  const cycles = useMemo(() => listPayrollCycleOptions(12, cutover), [cutover]);
  const months = useMemo(() => monthOptions(12), []);

  const [periodMode, setPeriodMode] = useState<PeriodMode>("cycle");
  const [cycleAnchor, setCycleAnchor] = useState(cycles[0]?.value ?? "");
  const [monthAnchor, setMonthAnchor] = useState(months[0]?.value ?? "");
  const [search, setSearch] = useState("");
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [matrix, setMatrix] = useState<TimesheetMatrix | null>(null);
  const [tagsById, setTagsById] = useState<Map<string, string[]>>(new Map());

  const period = useMemo(() => {
    if (periodMode === "cycle") {
      const c =
        cycles.find((x) => x.value === cycleAnchor)?.cycle ??
        buildPayrollCycle(cycleAnchor || months[0]?.value || "2026-11", cutover);
      return { start: c.start, end: c.end, label: c.label };
    }
    const ym = monthAnchor || months[0]?.value || "2026-11";
    const [y, m] = ym.split("-").map(Number);
    const start = `${ym}-01`;
    const last = new Date(y, m, 0).getDate();
    const end = `${ym}-${String(last).padStart(2, "0")}`;
    const label = `${timesheetDateHeader(start, true)} – ${timesheetDateHeader(end, true)}`;
    return { start, end, label };
  }, [periodMode, cycleAnchor, monthAnchor, cycles, months, cutover]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [next, empDir] = await Promise.all([
        loadAttendanceDirectory(
          { dateFrom: period.start, dateTo: period.end },
          directory,
          { includePunches: false },
        ),
        loadEmployeeDirectory().catch(() => null),
      ]);
      const tagMap = new Map<string, string[]>();
      for (const e of empDir?.records ?? []) {
        const tags = [
          ...new Set(
            [...(e.tags ?? []), ...(e.extension?.tags ?? [])]
              .map((t) => String(t || "").trim().toLowerCase())
              .filter(Boolean),
          ),
        ];
        tagMap.set(e.id, tags);
      }
      for (const e of next.options.employees) {
        if (!tagMap.has(e.id) && e.tags?.length) tagMap.set(e.id, e.tags);
      }
      setTagsById(tagMap);

      const employees = (next.options.employees.length
        ? next.options.employees
        : directory?.options.employees ?? []
      ).map((e) => ({
        employeeId: e.id,
        employeeCode: e.code || "",
        employeeName: String(e.label || "")
          .split(" · ")[0]
          .trim() || e.code || e.id,
        department: e.departmentName || "",
      }));
      const built = buildAttendanceTimesheet({
        periodStart: period.start,
        periodEnd: period.end,
        employees,
        records: next.records,
      });
      setMatrix(built);
    } catch (err) {
      setMatrix(null);
      toast(formatApiError(err, "Couldn't load timesheet."), "error");
    } finally {
      setLoading(false);
    }
  }, [period.start, period.end, directory]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    if (!matrix) return [];
    const q = search.trim().toLowerCase();
    return matrix.rows.filter((r) => {
      if (!employeeMatchesWorkforceFilter(tagsById.get(r.employeeId), workforce)) return false;
      if (!q) return true;
      return [r.employeeCode, r.employeeName, r.department].join(" ").toLowerCase().includes(q);
    });
  }, [matrix, search, workforce, tagsById]);

  const { pageRows, Pagination, total } = useReportPaging(filtered);

  async function handleExcel() {
    if (!filtered.length || !matrix) {
      toast("Nothing to export.", "error");
      return;
    }
    setExporting(true);
    try {
      const rows = timesheetToSpreadsheetRows({
        ...matrix,
        rows: filtered,
      });
      await downloadXlsx(`${timesheetFileBase(matrix.periodStart, matrix.periodEnd)}.xlsx`, [
        { name: "Timesheet", rows },
      ]);
      toast(`Excel downloaded (${filtered.length} employees)`);
    } catch {
      toast("Could not download Excel", "error");
    } finally {
      setExporting(false);
    }
  }

  async function handlePdf() {
    if (!filtered.length || !matrix) {
      toast("Nothing to export.", "error");
      return;
    }
    setExporting(true);
    try {
      await downloadTimesheetReportPdf({
        matrix: {
          ...matrix,
          rows: filtered,
        },
        periodLabel: period.label,
        fileName: `${timesheetFileBase(matrix.periodStart, matrix.periodEnd)}.pdf`,
      });
      toast(`PDF downloaded (${filtered.length} employees)`);
    } catch {
      toast("Could not download PDF", "error");
    } finally {
      setExporting(false);
    }
  }

  const dates = matrix?.dates ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <div className="grid shrink-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SetupField label="Period type">
          <SetupSelect
            value={periodMode}
            onChange={(e) => setPeriodMode(e.target.value as PeriodMode)}
          >
            <option value="cycle">Pay cycle (e.g. 21–20)</option>
            <option value="month">Calendar month</option>
          </SetupSelect>
        </SetupField>
        {periodMode === "cycle" ? (
          <div className="sm:col-span-2">
            <SetupField label="Pay cycle">
              <SetupSelect value={cycleAnchor} onChange={(e) => setCycleAnchor(e.target.value)}>
                {cycles.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </SetupSelect>
            </SetupField>
          </div>
        ) : (
          <SetupField label="Month">
            <SetupSelect value={monthAnchor} onChange={(e) => setMonthAnchor(e.target.value)}>
              {months.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </SetupSelect>
          </SetupField>
        )}
        <SetupField label="Search">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name or code…"
              className="h-8 cursor-pointer pl-7 transition-colors duration-200"
            />
          </div>
        </SetupField>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <ReportWorkforceToggle value={workforce} onChange={setWorkforce} />
        <HrStatusBadge status={period.label} />
        <span className="text-xs text-muted-foreground">
          Showing {pageRows.length} of {total}
          {dates.length ? ` · ${dates.length} days` : ""}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={loading || exporting || !filtered.length}
            onClick={() => void handlePdf()}
          >
            {exporting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FileText className="size-3.5" />
            )}
            PDF
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={loading || exporting || !filtered.length}
            onClick={() => void handleExcel()}
          >
            {exporting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="size-3.5" />
            )}
            Excel
          </Button>
          <Button
            type="button"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            disabled={loading}
            onClick={() => void load()}
          >
            {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Refresh
          </Button>
        </div>
      </div>

      {matrix?.legend?.length ? (
        <p className="shrink-0 text-[10px] text-muted-foreground">
          {matrix.legend.map((l) => `${l.code}=${l.label}`).join(" · ")}
        </p>
      ) : null}

      {loading && !matrix ? (
        <div className="flex items-center gap-2 rounded-xl border border-border/70 px-4 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Building timesheet…
        </div>
      ) : !filtered.length ? (
        <HrEmptyState
          title="No employees for this filter"
          description="Try All / Office / Client, or another period."
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
          <div className="erp-scroll min-h-0 flex-1 overflow-auto">
            <table className="w-max min-w-full border-separate border-spacing-0 text-left text-[11px] leading-tight">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="sticky left-0 z-20 whitespace-nowrap border-b border-border bg-muted/95 px-2.5 py-2 font-semibold backdrop-blur-sm">
                    Code
                  </th>
                  <th className="sticky left-[4.5rem] z-20 whitespace-nowrap border-b border-border bg-muted/95 px-2.5 py-2 font-semibold backdrop-blur-sm">
                    Employee
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2.5 py-2 font-semibold">
                    Dept
                  </th>
                  {dates.map((d) => (
                    <th
                      key={d}
                      className="whitespace-nowrap border-b border-border px-1.5 py-2 text-center font-semibold"
                      title={d}
                    >
                      {timesheetDateHeader(d, true)}
                    </th>
                  ))}
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    Present
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    Half
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    Leave
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    WO
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    Absent
                  </th>
                  <th className="whitespace-nowrap border-b border-border px-2 py-2 text-right font-semibold">
                    Payable*
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => (
                  <tr
                    key={r.employeeId}
                    className="border-b border-border/60 odd:bg-background even:bg-muted/15"
                  >
                    <td className="sticky left-0 z-10 whitespace-nowrap border-b border-border/40 bg-card px-2.5 py-1 font-mono text-[10px]">
                      {r.employeeCode}
                    </td>
                    <td
                      className="sticky left-[4.5rem] z-10 max-w-[10rem] truncate border-b border-border/40 bg-card px-2.5 py-1 font-medium"
                      title={r.employeeName}
                    >
                      {r.employeeName}
                    </td>
                    <td
                      className="max-w-[5.5rem] truncate whitespace-nowrap border-b border-border/40 px-2.5 py-1 text-muted-foreground"
                      title={r.department}
                    >
                      {r.department}
                    </td>
                    {dates.map((d) => {
                      const code = r.days[d] ?? "-";
                      return (
                        <td
                          key={d}
                          className={cn(
                            "whitespace-nowrap border-b border-border/40 px-1.5 py-1 text-center tabular-nums",
                            dayCellClass(code),
                          )}
                        >
                          {code}
                        </td>
                      );
                    })}
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums">
                      {r.present}
                    </td>
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums">
                      {r.half}
                    </td>
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums">
                      {r.leave}
                    </td>
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums">
                      {r.weeklyOff}
                    </td>
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums">
                      {r.absent}
                    </td>
                    <td className="whitespace-nowrap border-b border-border/40 px-2 py-1 text-right tabular-nums font-semibold">
                      {r.payableLike}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {Pagination}
          <div className="border-t border-border/70 px-3 py-1.5 text-[10px] text-muted-foreground">
            * Payable ≈ Present + Half×0.5 + Leave (reference). PDF/Excel export the full Office/Client
            filter ({total} employees), not only this page.
          </div>
        </div>
      )}
    </div>
  );
}
