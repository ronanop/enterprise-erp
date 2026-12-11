"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Percent, UserCheck, Users, UserX } from "lucide-react";

import { HrStatusBadge } from "@/components/hr/hr-primitives";
import { ManagementReportShell } from "@/components/hr/reports/management/management-report-shell";
import {
  matchesHeaderFilters,
  ReportDataTable,
  type HeaderFilterColumn,
} from "@/components/hr/reports/management/report-header-filters";
import { defaultManagementFilters } from "@/components/hr/reports/management/types";
import {
  useReportPaging,
  type ReportWorkforceFilter,
} from "@/components/hr/reports/report-list-controls";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { isAuthenticated } from "@/lib/auth";
import { downloadXlsx } from "@/lib/spreadsheet";
import { ApiClientError, formatApiError } from "@/services/api-client";
import {
  formatReportTimestamp,
  loadAttendanceManagementDashboard,
  type AttendanceManagementDashboard,
} from "@/services/management-report-service";
import {
  ATTENDANCE_STATUS_LABELS,
  type AttendanceStatusCode,
} from "@/types/attendance-management";
import { downloadManagementReportPdf } from "@/utils/management-report-pdf";

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}

/** Show punch time only, e.g. 11:00 am — never the full ISO date. */
function formatPunchTime(value: string | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  // Already a short time string
  if (/^\d{1,2}:\d{2}/.test(raw) && !/[Tt]/.test(raw) && raw.length <= 12) {
    return raw;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function statusLabel(status: string): string {
  const key = status as AttendanceStatusCode;
  return ATTENDANCE_STATUS_LABELS[key] || status.replaceAll("_", " ");
}

export function AttendanceReportPage() {
  const defaults = defaultManagementFilters();
  const [dateFrom, setDateFrom] = useState(defaults.dateFrom);
  const [dateTo, setDateTo] = useState(defaults.dateTo);
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [dash, setDash] = useState<AttendanceManagementDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [authError, setAuthError] = useState(false);
  const [colFilters, setColFilters] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!isAuthenticated()) {
      setAuthError(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setAuthError(false);
    try {
      const { dashboard } = await loadAttendanceManagementDashboard({
        ...defaultManagementFilters(),
        dateFrom,
        dateTo,
        employeeType: workforce === "all" ? "all" : workforce,
      });
      setDash(dashboard);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) setAuthError(true);
      else toast(formatApiError(err, "Couldn't load attendance report."), "error");
      setDash(null);
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, workforce]);

  useEffect(() => {
    void load();
  }, [load]);

  const records = dash?.records ?? [];

  const columns: HeaderFilterColumn[] = useMemo(() => {
    const depts = uniqueSorted(records.map((r) => r.extension.departmentName || ""));
    const shifts = uniqueSorted(records.map((r) => r.extension.shiftName || ""));
    const statuses = uniqueSorted(records.map((r) => r.status));
    return [
      { key: "date", label: "Date", filter: "text" },
      { key: "code", label: "Code", filter: "text" },
      { key: "employee", label: "Employee", filter: "text" },
      {
        key: "department",
        label: "Dept",
        filter: "select",
        options: depts.map((d) => ({ value: d, label: d })),
      },
      {
        key: "shift",
        label: "Shift",
        filter: "select",
        options: shifts.map((s) => ({ value: s, label: s })),
      },
      { key: "in", label: "In", filter: "none" },
      { key: "out", label: "Out", filter: "none" },
      { key: "hours", label: "Hours", filter: "none" },
      {
        key: "status",
        label: "Status",
        filter: "select",
        options: statuses.map((s) => ({ value: s, label: statusLabel(s) })),
      },
    ];
  }, [records]);

  const filtered = useMemo(() => {
    return records.filter((r) =>
      matchesHeaderFilters(
        {
          date: r.attendanceDate,
          code: r.extension.employeeCode,
          employee: r.extension.employeeName,
          department: r.extension.departmentName,
          shift: r.extension.shiftName,
          in: r.checkIn,
          out: r.checkOut,
          hours: r.workingHours,
          status: r.status,
        },
        colFilters,
        ["department", "shift", "status"],
      ),
    );
  }, [records, colFilters]);

  const { pageRows, Pagination } = useReportPaging(filtered);

  const kpis = dash
    ? [
        {
          key: "active",
          label: "Active employees",
          value: dash.kpis.activeEmployees,
          icon: Users,
        },
        {
          key: "present",
          label: "Present",
          value: dash.kpis.present,
          icon: UserCheck,
        },
        {
          key: "absent",
          label: "Absent",
          value: dash.kpis.absent,
          icon: UserX,
        },
        {
          key: "pct",
          label: "Attendance %",
          value: `${dash.kpis.attendancePct}%`,
          hint: "Present ÷ (P+A+Leave+WFH)",
          icon: Percent,
        },
      ]
    : [];

  async function handleExcel() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadXlsx(`attendance-report-${workforce}-${dateFrom}_${dateTo}.xlsx`, [
        {
          name: "Attendance",
          rows: filtered.map((r) => ({
            Date: r.attendanceDate,
            Code: r.extension.employeeCode,
            Employee: r.extension.employeeName,
            Department: r.extension.departmentName,
            Shift: r.extension.shiftName,
            CheckIn: formatPunchTime(r.checkIn),
            CheckOut: formatPunchTime(r.checkOut),
            Hours: r.workingHours,
            Status: statusLabel(r.status),
          })),
        },
      ]);
      toast(`Excel downloaded (${filtered.length} rows)`, "success");
    } catch {
      toast("Could not download Excel", "error");
    } finally {
      setExporting(false);
    }
  }

  async function handlePdf() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadManagementReportPdf({
        title: "Attendance Report",
        periodLabel: `${dateFrom} → ${dateTo}`,
        workforceLabel: workforce === "all" ? "All" : workforce === "office" ? "Office" : "Client",
        columns: ["Date", "Code", "Employee", "Department", "In", "Out", "Hours", "Status"],
        rows: filtered.map((r) => [
          r.attendanceDate,
          r.extension.employeeCode || "",
          r.extension.employeeName || "",
          r.extension.departmentName || "",
          formatPunchTime(r.checkIn),
          formatPunchTime(r.checkOut),
          Number.isFinite(r.workingHours) ? r.workingHours.toFixed(1) : "",
          statusLabel(r.status),
        ]),
        fileName: `attendance-report-${workforce}-${dateFrom}_${dateTo}.pdf`,
      });
      toast(`PDF downloaded (${filtered.length} rows)`, "success");
    } catch {
      toast("Could not download PDF", "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <SetupToastHost />
      <ManagementReportShell
        title="Attendance Report"
        lastUpdated={formatReportTimestamp(dash?.generatedAt)}
        loading={loading}
        authError={authError}
        kpis={kpis}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        workforce={workforce}
        onWorkforceChange={setWorkforce}
        onRefresh={() => void load()}
        exports={{
          onExcel: () => void handleExcel(),
          onPdf: () => void handlePdf(),
          exporting,
          disableExports: !filtered.length,
        }}
        empty={
          !loading && !filtered.length
            ? {
                title: "No attendance in range",
                description: "Widen the date range or clear column / Office–Client filters.",
              }
            : null
        }
        table={
          <ReportDataTable
            columns={columns}
            headerFilters
            filterValues={colFilters}
            onFilterChange={(key, value) =>
              setColFilters((prev) => ({ ...prev, [key]: value }))
            }
            footer={Pagination}
          >
            {pageRows.map((r) => (
              <tr key={r.id} className="border-t border-border/40">
                <td className="px-3 py-2 tabular-nums">{r.attendanceDate}</td>
                <td className="px-3 py-2 font-mono text-xs">
                  {r.extension.employeeCode || "—"}
                </td>
                <td className="px-3 py-2">{r.extension.employeeName || r.employeeId}</td>
                <td className="px-3 py-2 text-muted-foreground">
                  {r.extension.departmentName || "—"}
                </td>
                <td className="px-3 py-2">{r.extension.shiftName || "—"}</td>
                <td className="px-3 py-2 tabular-nums">{formatPunchTime(r.checkIn)}</td>
                <td className="px-3 py-2 tabular-nums">{formatPunchTime(r.checkOut)}</td>
                <td className="px-3 py-2 tabular-nums">
                  {Number.isFinite(r.workingHours) ? r.workingHours.toFixed(1) : "—"}
                </td>
                <td className="px-3 py-2">
                  <HrStatusBadge status={r.status} />
                </td>
              </tr>
            ))}
          </ReportDataTable>
        }
      />
    </>
  );
}
