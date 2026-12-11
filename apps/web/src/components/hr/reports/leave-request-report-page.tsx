"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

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
  loadLeaveManagementDashboard,
  type LeaveManagementDashboard,
} from "@/services/management-report-service";
import { downloadManagementReportPdf } from "@/utils/management-report-pdf";

const COLUMNS: HeaderFilterColumn[] = [
  { key: "employee", label: "Employee", filter: "text", placeholder: "Name / code" },
  { key: "department", label: "Department", filter: "text", placeholder: "Dept" },
  { key: "type", label: "Type", filter: "text", placeholder: "Leave type" },
  { key: "from", label: "From", filter: "text" },
  { key: "to", label: "To", filter: "text" },
  { key: "days", label: "Days", filter: "none" },
  { key: "applied", label: "Applied", filter: "text", placeholder: "Date" },
  { key: "status", label: "Status", filter: "text", placeholder: "Status" },
];

export function LeaveRequestReportPage() {
  const defaults = defaultManagementFilters();
  const [dateFrom, setDateFrom] = useState(defaults.dateFrom);
  const [dateTo, setDateTo] = useState(defaults.dateTo);
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [dash, setDash] = useState<LeaveManagementDashboard | null>(null);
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
      const dashboard = await loadLeaveManagementDashboard({
        ...defaultManagementFilters(),
        dateFrom,
        dateTo,
        employeeType: workforce === "all" ? "all" : workforce,
      });
      setDash(dashboard);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) setAuthError(true);
      else toast(formatApiError(err, "Couldn't load leave report."), "error");
      setDash(null);
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, workforce]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const rows = dash?.requests ?? [];
    return rows.filter((r) =>
      matchesHeaderFilters(
        {
          employee: `${r.employeeName} ${r.employeeCode}`,
          department: r.departmentName,
          type: r.leaveTypeName,
          from: r.fromDate,
          to: r.toDate,
          days: r.totalDays,
          applied: r.appliedOn,
          status: r.status,
        },
        colFilters,
      ),
    );
  }, [dash?.requests, colFilters]);

  const { pageRows, Pagination } = useReportPaging(filtered);

  const kpis = dash
    ? [
        { key: "total", label: "Leave requests", value: dash.kpis.totalRequests },
        { key: "approved", label: "Approved", value: dash.kpis.approved },
        { key: "pending", label: "Pending", value: dash.kpis.pending },
        { key: "days", label: "Days availed", value: dash.kpis.totalDays },
      ]
    : [];

  async function handleExcel() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadXlsx(`leave-report-${workforce}-${dateFrom}_${dateTo}.xlsx`, [
        {
          name: "Leave requests",
          rows: filtered.map((r) => ({
            Employee: r.employeeName || r.employeeCode,
            Code: r.employeeCode,
            Department: r.departmentName,
            Type: r.leaveTypeName,
            From: r.fromDate,
            To: r.toDate,
            Days: r.totalDays,
            Applied: r.appliedOn,
            Status: r.status,
            Reason: r.reason,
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
        title: "Leave Request Report",
        periodLabel: `${dateFrom} → ${dateTo}`,
        workforceLabel: workforce === "all" ? "All" : workforce === "office" ? "Office" : "Client",
        columns: ["Employee", "Department", "Type", "From", "To", "Days", "Status"],
        rows: filtered.map((r) => [
          r.employeeName || r.employeeCode || "",
          r.departmentName || "",
          r.leaveTypeName || "",
          r.fromDate || "",
          r.toDate || "",
          r.totalDays ?? "",
          r.status || "",
        ]),
        fileName: `leave-report-${workforce}-${dateFrom}_${dateTo}.pdf`,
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
        title="Leave Request Report"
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
                title: "No leave requests",
                description: "No leave requests match the current filters.",
              }
            : null
        }
        table={
          <ReportDataTable
            columns={COLUMNS}
            headerFilters
            filterValues={colFilters}
            onFilterChange={(key, value) =>
              setColFilters((prev) => ({ ...prev, [key]: value }))
            }
            footer={Pagination}
          >
            {pageRows.map((r) => (
              <tr key={r.id} className="border-t border-border/40">
                <td className="px-3 py-2">{r.employeeName || r.employeeCode || r.employeeId}</td>
                <td className="px-3 py-2 text-muted-foreground">{r.departmentName || "—"}</td>
                <td className="px-3 py-2">{r.leaveTypeName || "—"}</td>
                <td className="px-3 py-2 tabular-nums">{r.fromDate || "—"}</td>
                <td className="px-3 py-2 tabular-nums">{r.toDate || "—"}</td>
                <td className="px-3 py-2 tabular-nums">{r.totalDays ?? "—"}</td>
                <td className="px-3 py-2 tabular-nums">{r.appliedOn || "—"}</td>
                <td className="px-3 py-2">
                  <HrStatusBadge status={r.status || "draft"} />
                </td>
              </tr>
            ))}
          </ReportDataTable>
        }
      />
    </>
  );
}
