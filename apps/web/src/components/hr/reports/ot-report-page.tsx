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
  loadOtManagementDashboard,
  type OtManagementDashboard,
} from "@/services/management-report-service";
import { downloadManagementReportPdf } from "@/utils/management-report-pdf";

const COLUMNS: HeaderFilterColumn[] = [
  { key: "date", label: "Date", filter: "text" },
  { key: "employee", label: "Employee", filter: "text", placeholder: "Name / code" },
  { key: "type", label: "Type", filter: "text", placeholder: "OT / overday" },
  { key: "hours", label: "Hours", filter: "none" },
  { key: "status", label: "Status", filter: "text", placeholder: "Status" },
  { key: "reason", label: "Reason", filter: "text", placeholder: "Reason" },
];

export function OtReportPage() {
  const defaults = defaultManagementFilters();
  const [dateFrom, setDateFrom] = useState(defaults.dateFrom);
  const [dateTo, setDateTo] = useState(defaults.dateTo);
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [dash, setDash] = useState<OtManagementDashboard | null>(null);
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
      const dashboard = await loadOtManagementDashboard({
        ...defaultManagementFilters(),
        dateFrom,
        dateTo,
        employeeType: workforce === "all" ? "all" : workforce,
      });
      setDash(dashboard);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) setAuthError(true);
      else toast(formatApiError(err, "Couldn't load OT report."), "error");
      setDash(null);
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, workforce]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const rows = dash?.rows ?? [];
    return rows.filter((r) =>
      matchesHeaderFilters(
        {
          date: r.allotment_date,
          employee: dash?.names[r.employee_id] || r.employee_id,
          type: r.allotment_type,
          hours: r.hours,
          status: r.status,
          reason: r.reason,
        },
        colFilters,
      ),
    );
  }, [dash?.names, dash?.rows, colFilters]);

  const { pageRows, Pagination } = useReportPaging(filtered);

  const kpis = dash
    ? [
        { key: "hours", label: "Total OT hours", value: dash.kpis.totalHours },
        { key: "emps", label: "OT employees", value: dash.kpis.employeeCount },
        { key: "approved", label: "Approved hours", value: dash.kpis.approvedHours },
        { key: "pending", label: "Pending hours", value: dash.kpis.pendingHours },
      ]
    : [];

  async function handleExcel() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadXlsx(`ot-report-${workforce}-${dateFrom}_${dateTo}.xlsx`, [
        {
          name: "OT allotments",
          rows: filtered.map((r) => ({
            Date: String(r.allotment_date ?? ""),
            Employee: dash?.names[r.employee_id] || r.employee_id,
            Type: String(r.allotment_type ?? ""),
            Hours: String(r.hours ?? ""),
            Status: String(r.status ?? ""),
            Reason: String(r.reason ?? ""),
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
        title: "OT Report",
        periodLabel: `${dateFrom} → ${dateTo}`,
        workforceLabel: workforce === "all" ? "All" : workforce === "office" ? "Office" : "Client",
        columns: ["Date", "Employee", "Type", "Hours", "Status", "Reason"],
        rows: filtered.map((r) => [
          String(r.allotment_date ?? ""),
          dash?.names[r.employee_id] || r.employee_id,
          String(r.allotment_type ?? ""),
          String(r.hours ?? ""),
          String(r.status ?? ""),
          String(r.reason ?? ""),
        ]),
        fileName: `ot-report-${workforce}-${dateFrom}_${dateTo}.pdf`,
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
        title="OT Report"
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
                title: "No OT allotments",
                description: "No overtime / overday rows match the current filters.",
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
                <td className="px-3 py-2">{String(r.allotment_date ?? "—")}</td>
                <td className="px-3 py-2">{dash?.names[r.employee_id] || r.employee_id}</td>
                <td className="px-3 py-2 capitalize">{String(r.allotment_type ?? "—")}</td>
                <td className="px-3 py-2 tabular-nums">{String(r.hours ?? "—")}</td>
                <td className="px-3 py-2">
                  <HrStatusBadge status={String(r.status || "draft")} />
                </td>
                <td className="px-3 py-2 text-muted-foreground">{String(r.reason ?? "—")}</td>
              </tr>
            ))}
          </ReportDataTable>
        }
      />
    </>
  );
}
