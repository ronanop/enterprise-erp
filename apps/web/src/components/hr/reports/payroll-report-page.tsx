"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Banknote, Landmark, Users, Wallet } from "lucide-react";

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
import {
  buildPayrollCycle,
  readPayrollCutoverDay,
  resolvePayrollCutoverForWorkforce,
} from "@/lib/payroll-cycle";
import { downloadXlsx } from "@/lib/spreadsheet";
import { formatApiError } from "@/services/api-client";
import { formatReportTimestamp } from "@/services/management-report-service";
import {
  buildPayrollReportExportRows,
  findPayrollRunForMonthAndWorkforce,
  formatInr,
  listPayrollRunEmployeeLines,
  loadPayrollDirectory,
  payrollReportExportSpreadsheetRows,
  previewPayrollRunEmployees,
  workforceCategoryLabel,
  type PayrollDirectory,
} from "@/services/payroll-management-service";
import { downloadPayrollReportPdf } from "@/utils/payroll-report-pdf";
import { monthLabel, type PayrollWorkforceCategory } from "@/types/payroll-management";

const COLUMNS: HeaderFilterColumn[] = [
  { key: "code", label: "Code", filter: "text" },
  { key: "employee", label: "Employee", filter: "text" },
  { key: "department", label: "Dept", filter: "text" },
  { key: "gross", label: "Gross", filter: "none", className: "text-right" },
  { key: "pf", label: "PF", filter: "none", className: "text-right" },
  { key: "ded", label: "Ded.", filter: "none", className: "text-right" },
  { key: "net", label: "Net", filter: "none", className: "text-right" },
];

export function PayrollReportPage() {
  const defaults = defaultManagementFilters();
  const [dateFrom, setDateFrom] = useState(defaults.dateFrom);
  const [dateTo, setDateTo] = useState(defaults.dateTo);
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("office");
  const [dir, setDir] = useState<PayrollDirectory | null>(null);
  const [exportRows, setExportRows] = useState<
    ReturnType<typeof buildPayrollReportExportRows>
  >([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [colFilters, setColFilters] = useState<Record<string, string>>({});

  const payrollWorkforce = (
    workforce === "client" ? "client" : "office"
  ) as PayrollWorkforceCategory;
  const month = (dateTo || defaults.dateTo).slice(0, 7);
  const cutoverDay = resolvePayrollCutoverForWorkforce(
    payrollWorkforce,
    readPayrollCutoverDay(),
  );
  const cycle = useMemo(() => buildPayrollCycle(month, cutoverDay), [month, cutoverDay]);

  useEffect(() => {
    void loadPayrollDirectory()
      .then(setDir)
      .catch(() => toast("Couldn't load payroll directory.", "error"));
  }, []);

  const loadReport = useCallback(async () => {
    if (!dir) return;
    setLoading(true);
    try {
      const matched = findPayrollRunForMonthAndWorkforce(dir.runs, month, payrollWorkforce);
      let lines;
      if (matched) {
        lines = listPayrollRunEmployeeLines(matched.id, {
          start: matched.cycleStart || cycle.start,
          end: matched.cycleEnd || cycle.end,
        });
      } else {
        const preview = await previewPayrollRunEmployees(month, cutoverDay, {
          workforceCategory: payrollWorkforce,
        });
        lines = preview.lines;
      }
      setExportRows(buildPayrollReportExportRows(lines));
      setGeneratedAt(new Date().toISOString());
    } catch (err) {
      setExportRows([]);
      toast(formatApiError(err, "Couldn't load payroll report."), "error");
    } finally {
      setLoading(false);
    }
  }, [cutoverDay, cycle.end, cycle.start, dir, month, payrollWorkforce]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const filtered = useMemo(
    () =>
      exportRows.filter((r) =>
        matchesHeaderFilters(
          {
            code: r.employeeCode,
            employee: r.employeeName,
            department: r.department,
            gross: r.gross,
            pf: r.employeePf,
            ded: r.deductions,
            net: r.net,
          },
          colFilters,
        ),
      ),
    [exportRows, colFilters],
  );

  const { pageRows, Pagination } = useReportPaging(filtered);

  const totals = useMemo(
    () =>
      filtered.reduce(
        (acc, r) => {
          acc.gross += r.gross;
          acc.net += r.net;
          acc.pf += r.employeePf;
          return acc;
        },
        { gross: 0, net: 0, pf: 0 },
      ),
    [filtered],
  );

  const kpis = [
    { key: "emps", label: "Employees", value: filtered.length, icon: Users },
    { key: "gross", label: "Total gross", value: formatInr(totals.gross), icon: Wallet },
    { key: "net", label: "Total net", value: formatInr(totals.net), icon: Banknote },
    { key: "pf", label: "Employee PF", value: formatInr(totals.pf), icon: Landmark },
  ];

  const fileBase = `payroll-report-${payrollWorkforce}-${month}`;

  async function handleExcel() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadXlsx(`${fileBase}.xlsx`, [
        { name: "Payroll", rows: payrollReportExportSpreadsheetRows(filtered) },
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
      await downloadPayrollReportPdf({
        entityName: "iConnect Plus",
        addressLine: "",
        workforceLabel: workforceCategoryLabel(payrollWorkforce),
        monthLabel: monthLabel(month),
        cycleLabel: cycle.label,
        rows: filtered,
        fileName: `${fileBase}.pdf`,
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
        title="Payroll Report"
        lastUpdated={formatReportTimestamp(generatedAt)}
        loading={loading}
        kpis={kpis}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={(v) => {
          setDateTo(v);
        }}
        workforce={workforce === "all" ? "office" : workforce}
        onWorkforceChange={(v) => setWorkforce(v === "all" ? "office" : v)}
        onRefresh={() => void loadReport()}
        exports={{
          onExcel: () => void handleExcel(),
          onPdf: () => void handlePdf(),
          exporting,
          disableExports: !filtered.length,
        }}
        empty={
          !loading && !filtered.length
            ? {
                title: "No payroll rows",
                description: "Generate payroll for this month / workforce, or clear column filters.",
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
            meta={
              <span className="inline-flex flex-wrap items-center gap-2">
                <HrStatusBadge status={workforceCategoryLabel(payrollWorkforce)} />
                {monthLabel(month)} · {cycle.label}
              </span>
            }
            footer={Pagination}
          >
            {pageRows.map((r) => (
              <tr key={`${r.employeeCode}-${r.sno}`} className="border-t border-border/40">
                <td className="px-3 py-2 font-mono text-xs">{r.employeeCode}</td>
                <td className="px-3 py-2 font-medium">{r.employeeName}</td>
                <td className="px-3 py-2 text-muted-foreground">{r.department}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatInr(r.gross)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatInr(r.employeePf)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatInr(r.deductions)}</td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold">
                  {formatInr(r.net)}
                </td>
              </tr>
            ))}
          </ReportDataTable>
        }
      />
    </>
  );
}
