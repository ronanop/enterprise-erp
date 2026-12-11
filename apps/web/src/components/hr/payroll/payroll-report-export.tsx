"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, FileText, Loader2, Printer, Search } from "lucide-react";

import { HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import { useReportPaging } from "@/components/hr/reports/report-list-controls";
import { SetupField, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { toast } from "@/components/hr/setup/setup-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  buildPayrollCycle,
  readPayrollCutoverDay,
  resolvePayrollCutoverForWorkforce,
} from "@/lib/payroll-cycle";
import { downloadCsv, downloadXlsx } from "@/lib/spreadsheet";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  buildPayrollReportExportRows,
  findPayrollRunForMonthAndWorkforce,
  formatInr,
  listPayrollRunEmployeeLines,
  payrollReportExportSpreadsheetRows,
  previewPayrollRunEmployees,
  workforceCategoryLabel,
  type PayrollDirectory,
} from "@/services/payroll-management-service";
import { downloadPayrollReportPdf } from "@/utils/payroll-report-pdf";
import type { PayslipCompany } from "@/utils/payslip-pdf";
import {
  monthLabel,
  type PayrollRun,
  type PayrollRunEmployeeLine,
  type PayrollWorkforceCategory,
} from "@/types/payroll-management";

function monthOptions(count = 12) {
  const now = new Date();
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    out.push({ value, label: monthLabel(value) });
  }
  return out;
}

type Props = {
  dir: PayrollDirectory | null;
  companies?: PayslipCompany[];
  loadingDirectory?: boolean;
};

export function PayrollReportExport({ dir, companies = [], loadingDirectory }: Props) {
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [month, setMonth] = useState(defaultMonth);
  const [workforceCategory, setWorkforceCategory] =
    useState<PayrollWorkforceCategory>("office");
  const [search, setSearch] = useState("");
  const [lines, setLines] = useState<PayrollRunEmployeeLine[]>([]);
  const [run, setRun] = useState<PayrollRun | null>(null);
  const [source, setSource] = useState<"run" | "preview" | "empty">("empty");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const options = useMemo(() => monthOptions(), []);
  const cutoverDay = resolvePayrollCutoverForWorkforce(
    workforceCategory,
    readPayrollCutoverDay(),
  );
  const cycle = useMemo(() => buildPayrollCycle(month, cutoverDay), [month, cutoverDay]);

  const company = companies[0];
  const entityName =
    company?.legalName || company?.companyName || "Cache Digitech Private Limited";
  const logoUrl = company?.logoUrl || "";
  const addressLine = (company?.addressLines ?? []).filter(Boolean).join(", ");

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const matched =
        dir?.runs != null
          ? findPayrollRunForMonthAndWorkforce(dir.runs, month, workforceCategory)
          : undefined;
      if (matched) {
        const next = listPayrollRunEmployeeLines(matched.id, {
          start: matched.cycleStart || cycle.start,
          end: matched.cycleEnd || cycle.end,
        });
        setRun(matched);
        setLines(next);
        setSource(next.length ? "run" : "empty");
        return;
      }
      const { lines: preview } = await previewPayrollRunEmployees(month, cutoverDay, {
        workforceCategory,
      });
      setRun(null);
      setLines(preview);
      setSource(preview.length ? "preview" : "empty");
    } catch (err) {
      setRun(null);
      setLines([]);
      setSource("empty");
      toast(formatApiError(err, "Couldn't load payroll report."), "error");
    } finally {
      setLoading(false);
    }
  }, [cutoverDay, cycle.end, cycle.start, dir?.runs, month, workforceCategory]);

  useEffect(() => {
    if (loadingDirectory) return;
    void loadReport();
  }, [loadReport, loadingDirectory]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) =>
      [l.employeeName, l.employeeCode, l.employeeId, l.department]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [lines, search]);

  const exportRows = useMemo(() => buildPayrollReportExportRows(visible), [visible]);
  const { pageRows, Pagination, total } = useReportPaging(exportRows);
  const sheetRows = useMemo(
    () => payrollReportExportSpreadsheetRows(exportRows),
    [exportRows],
  );

  const totals = useMemo(() => {
    return exportRows.reduce(
      (acc, r) => {
        acc.present += r.presentDays;
        acc.leave += r.leaveDays;
        acc.wo += r.weeklyOff;
        acc.lop += r.lopDays;
        acc.ctc += r.monthlyCtc;
        acc.gross += r.gross;
        acc.employeePf += r.employeePf;
        acc.esi += r.esi;
        acc.deductions += r.deductions;
        acc.net += r.net;
        return acc;
      },
      {
        present: 0,
        leave: 0,
        wo: 0,
        lop: 0,
        ctc: 0,
        gross: 0,
        employeePf: 0,
        esi: 0,
        deductions: 0,
        net: 0,
      },
    );
  }, [exportRows]);

  const showEsiColumn = useMemo(
    () => exportRows.some((r) => r.esi > 0),
    [exportRows],
  );

  const fileBase = `payroll-${workforceCategory}-${month}`;

  async function handleExcel() {
    if (!sheetRows.length) {
      toast("Nothing to export.", "error");
      return;
    }
    setExporting(true);
    try {
      await downloadXlsx(`${fileBase}.xlsx`, [{ name: "Payroll report", rows: sheetRows }]);
      toast("Excel downloaded");
    } catch {
      toast("Could not download Excel", "error");
    } finally {
      setExporting(false);
    }
  }

  function handleCsv() {
    if (!sheetRows.length) {
      toast("Nothing to export.", "error");
      return;
    }
    downloadCsv(`${fileBase}.csv`, sheetRows);
    toast("CSV downloaded");
  }

  async function handlePdf() {
    if (!exportRows.length) {
      toast("Nothing to export.", "error");
      return;
    }
    setExporting(true);
    try {
      await downloadPayrollReportPdf({
        entityName,
        addressLine,
        workforceLabel: workforceCategoryLabel(workforceCategory),
        monthLabel: monthLabel(month),
        cycleLabel: cycle.label,
        rows: exportRows,
        fileName: `${fileBase}.pdf`,
      });
      toast("PDF downloaded");
    } catch {
      toast("Could not download PDF", "error");
    } finally {
      setExporting(false);
    }
  }

  function handlePrint() {
    if (!exportRows.length) {
      toast("Nothing to print.", "error");
      return;
    }
    const win = window.open("", "_blank", "noopener,noreferrer,width=1280,height=900");
    if (!win) {
      toast("Allow pop-ups to print the report.", "error");
      return;
    }
    const esc = (v: string | number) =>
      String(v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const money = (n: number) => (n > 0 ? formatInr(n) : "—");
    const rowsHtml = exportRows
      .map(
        (r) => `<tr>
        <td class="num">${r.sno}</td>
        <td>${esc(r.employeeCode)}</td>
        <td>${esc(r.employeeName)}</td>
        <td>${esc(r.department)}</td>
        <td class="num">${r.presentDays}</td>
        <td class="num">${r.leaveDays}</td>
        <td class="num">${r.weeklyOff}</td>
        <td class="num">${r.lopDays}</td>
        <td class="num">${r.payableDays}/${r.periodDays}</td>
        <td class="num">${esc(money(r.monthlyCtc))}</td>
        <td class="num">${esc(money(r.gross))}</td>
        <td class="num">${esc(money(r.employeePf))}</td>
        ${showEsiColumn ? `<td class="num">${esc(money(r.esi))}</td>` : ""}
        <td class="num">${esc(money(r.deductions))}</td>
        <td class="num"><strong>${esc(money(r.net))}</strong></td>
      </tr>`,
      )
      .join("");
    const logoHtml = logoUrl
      ? `<img src="${esc(logoUrl)}" alt="" style="height:36px;max-width:120px;object-fit:contain;filter:brightness(0) invert(1);" />`
      : `<div style="width:36px;height:36px;border-radius:6px;background:rgba(255,255,255,.15);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;">ERP</div>`;
    win.document.write(`<!doctype html><html><head><meta charset="utf-8" /><title>${esc(fileBase)}</title>
      <style>
        * { box-sizing: border-box; }
        body { margin: 0; font-family: "Segoe UI", "Plus Jakarta Sans", sans-serif; color: #0f172a; background: #fff; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
        th { background: #f1f5f9; text-transform: uppercase; font-size: 10px; letter-spacing: 0.04em; color: #475569; }
        tbody tr:nth-child(even) { background: #f8fafc; }
        td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
        tfoot td { font-weight: 600; background: #eef2f7; }
        .nav { display: flex; justify-content: space-between; gap: 16px; align-items: center;
               background: #0f172a; color: #f8fafc; padding: 14px 18px; }
        .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
        .nav h1 { margin: 0; font-size: 15px; }
        .nav p { margin: 2px 0 0; font-size: 11px; opacity: 0.8; }
        .right { text-align: right; }
        .eyebrow { margin: 0; font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; opacity: 0.7; }
        .meta { display: flex; flex-wrap: wrap; gap: 12px 20px; padding: 8px 18px;
                border-bottom: 1px solid #e2e8f0; font-size: 11px; color: #475569; background: #f8fafc; }
        .meta strong { color: #0f172a; }
        .foot { padding: 8px 18px; font-size: 10px; color: #64748b; border-top: 1px solid #e2e8f0; }
        @page { size: A4 landscape; margin: 10mm; }
      </style></head><body>
      <div class="nav">
        <div class="brand">${logoHtml}<div>
          <h1>${esc(entityName)}</h1>
          <p>${esc(addressLine || "HRMS · Payroll")}</p>
        </div></div>
        <div class="right">
          <p class="eyebrow">Payroll report</p>
          <h1>${esc(workforceCategoryLabel(workforceCategory))} · ${esc(monthLabel(month))}</h1>
        </div>
      </div>
      <div class="meta">
        <span>Cycle <strong>${esc(cycle.label)}</strong></span>
        <span>Employees <strong>${exportRows.length}</strong></span>
        <span>Net total <strong>${esc(formatInr(totals.net))}</strong></span>
        <span>Printed <strong>${esc(new Date().toLocaleString("en-IN"))}</strong></span>
      </div>
      <table>
        <thead>
          <tr>
            <th class="num">#</th><th>Code</th><th>Employee</th><th>Dept</th>
            <th class="num">Present</th><th class="num">Leave</th><th class="num">WO</th>
            <th class="num">LOP</th><th class="num">Payable</th><th class="num">Salary</th>
            <th class="num">Gross</th><th class="num">PF</th>
            ${showEsiColumn ? `<th class="num">ESI</th>` : ""}
            <th class="num">Ded.</th><th class="num">Net</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr>
            <td colspan="4">Totals · ${exportRows.length} employees</td>
            <td class="num">${Math.round(totals.present * 10) / 10}</td>
            <td class="num">${Math.round(totals.leave * 10) / 10}</td>
            <td class="num">${Math.round(totals.wo * 10) / 10}</td>
            <td class="num">${Math.round(totals.lop * 10) / 10}</td>
            <td></td>
            <td class="num">${esc(formatInr(totals.ctc))}</td>
            <td class="num">${esc(formatInr(totals.gross))}</td>
            <td class="num">${esc(formatInr(totals.employeePf))}</td>
            ${showEsiColumn ? `<td class="num">${esc(formatInr(totals.esi))}</td>` : ""}
            <td class="num">${esc(formatInr(totals.deductions))}</td>
            <td class="num">${esc(formatInr(totals.net))}</td>
          </tr>
        </tfoot>
      </table>
      <div class="foot">System-generated payroll report · ${esc(workforceCategoryLabel(workforceCategory))} workforce · Payable = period − LOP</div>
      </body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => {
      win.print();
    }, 250);
  }

  const busy = loading || Boolean(loadingDirectory);

  return (
    <div className="space-y-4">
      <div className="print:hidden grid gap-3 sm:grid-cols-4">
        <SetupField label="Workforce" required>
          <SetupSelect
            value={workforceCategory}
            onChange={(e) =>
              setWorkforceCategory(e.target.value as PayrollWorkforceCategory)
            }
          >
            <option value="office">Office</option>
            <option value="client">Client</option>
          </SetupSelect>
        </SetupField>
        <SetupField label="Month">
          <SetupSelect value={month} onChange={(e) => setMonth(e.target.value)}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        <SetupField label="Pay cycle">
          <p className="flex h-8 items-center text-sm tabular-nums">{cycle.label}</p>
        </SetupField>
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

      <div className="print:hidden flex flex-wrap items-center gap-2">
        <HrStatusBadge status={workforceCategoryLabel(workforceCategory)} />
        <span className="text-xs text-muted-foreground">
          {source === "run" && run
            ? `From payroll run ${run.runCode} · ${run.status}`
            : source === "preview"
              ? "Preview from attendance (run not generated yet)"
              : "No employees for this filter"}
          {visible.length ? ` · showing ${pageRows.length} of ${total}` : ""}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || exporting || !visible.length}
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
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || !visible.length}
            onClick={handleCsv}
          >
            <Download className="size-3.5" />
            CSV
          </Button>
          <Button
            type="button"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || exporting || !visible.length}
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
            disabled={busy || !visible.length}
            onClick={handlePrint}
          >
            <Printer className="size-3.5" />
            Print
          </Button>
        </div>
      </div>

      {busy ? (
        <div className="flex items-center gap-2 rounded-xl border border-border/70 px-4 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Building report…
        </div>
      ) : !visible.length ? (
        <HrEmptyState
          title="No rows for this report"
          description={
            workforceCategory === "client"
              ? "Generate Client payroll first, or ensure employees are tagged client_side with salary."
              : "Generate Office payroll first, or assign salary to office_staff."
          }
        />
      ) : (
        <div
          className={cn(
            "overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm",
            "print:rounded-none print:border-0 print:shadow-none",
          )}
        >
          {/* Report top navbar / letterhead */}
          <div className="border-b border-border bg-foreground text-background print:bg-foreground">
            <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={logoUrl}
                    alt=""
                    className="h-9 w-auto max-w-[120px] object-contain brightness-0 invert"
                  />
                ) : (
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-background/15 text-xs font-semibold tracking-wide">
                    ERP
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold tracking-tight">{entityName}</p>
                  {addressLine ? (
                    <p className="truncate text-[11px] text-background/75">{addressLine}</p>
                  ) : (
                    <p className="text-[11px] text-background/75">HRMS · Payroll</p>
                  )}
                </div>
              </div>
              <div className="text-right">
                <p className="text-[11px] uppercase tracking-[0.14em] text-background/70">
                  Payroll report
                </p>
                <p className="text-sm font-semibold tabular-nums">
                  {workforceCategoryLabel(workforceCategory)} · {monthLabel(month)}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-background/15 px-4 py-2 text-[11px] text-background/80 sm:px-5">
              <span>
                Cycle <span className="font-medium text-background">{cycle.label}</span>
              </span>
              <span>
                Employees{" "}
                <span className="font-medium text-background">{visible.length}</span>
              </span>
              <span>
                Net total{" "}
                <span className="font-medium text-background">{formatInr(totals.net)}</span>
              </span>
              <span className="sm:ml-auto">
                Printed{" "}
                <span className="font-medium text-background">
                  {new Date().toLocaleString("en-IN")}
                </span>
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            {/*
              w-max (not w-full): each column grows to its content so INR never overflows
              into the next column. Scroll horizontally on narrow viewports.
            */}
            <table className="w-max min-w-full border-separate border-spacing-0 text-left text-[11px] leading-tight">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">#</th>
                  <th className="whitespace-nowrap px-2.5 py-2 font-semibold">Code</th>
                  <th className="whitespace-nowrap px-2.5 py-2 font-semibold">Employee</th>
                  <th className="whitespace-nowrap px-2.5 py-2 font-semibold">Dept</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Present</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Leave</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">WO</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">LOP</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Payable</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Salary</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Gross</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">PF</th>
                  {showEsiColumn ? (
                    <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">ESI</th>
                  ) : null}
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Ded.</th>
                  <th className="whitespace-nowrap px-2.5 py-2 text-right font-semibold">Net</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => {
                  const money = (n: number) => (n > 0 ? formatInr(n) : "—");
                  return (
                    <tr
                      key={`${r.employeeCode}-${r.sno}`}
                      className="border-b border-border/60 odd:bg-background even:bg-muted/20"
                    >
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums text-muted-foreground">
                        {r.sno}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[10px]">
                        {r.employeeCode}
                      </td>
                      <td
                        className="max-w-[12rem] truncate whitespace-nowrap px-2.5 py-1.5 font-medium"
                        title={r.employeeName}
                      >
                        {r.employeeName}
                      </td>
                      <td
                        className="max-w-[6rem] truncate whitespace-nowrap px-2.5 py-1.5 text-muted-foreground"
                        title={r.department}
                      >
                        {r.department}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {r.presentDays}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {r.leaveDays}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {r.weeklyOff}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {r.lopDays}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {r.payableDays}/{r.periodDays}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {money(r.monthlyCtc)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {money(r.gross)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {money(r.employeePf)}
                      </td>
                      {showEsiColumn ? (
                        <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                          {money(r.esi)}
                        </td>
                      ) : null}
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                        {money(r.deductions)}
                      </td>
                      <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums font-semibold">
                        {money(r.net)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-foreground/20 bg-muted/40 text-[11px] font-semibold">
                  <td className="whitespace-nowrap px-2.5 py-2" colSpan={4}>
                    Totals · {exportRows.length} employee
                    {exportRows.length === 1 ? "" : "s"}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {Math.round(totals.present * 10) / 10}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {Math.round(totals.leave * 10) / 10}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {Math.round(totals.wo * 10) / 10}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {Math.round(totals.lop * 10) / 10}
                  </td>
                  <td className="px-2.5 py-2" />
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {formatInr(totals.ctc)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {formatInr(totals.gross)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {formatInr(totals.employeePf)}
                  </td>
                  {showEsiColumn ? (
                    <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                      {formatInr(totals.esi)}
                    </td>
                  ) : null}
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {formatInr(totals.deductions)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums">
                    {formatInr(totals.net)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="print:hidden">{Pagination}</div>

          <div className="border-t border-border/70 px-4 py-2 text-[10px] text-muted-foreground sm:px-5">
            System-generated payroll report · {workforceCategoryLabel(workforceCategory)}{" "}
            workforce · Present / Leave / WO / LOP from attendance (Client edits apply after
            generate) · Payable = period − LOP · Export / print uses all {exportRows.length}{" "}
            filtered rows
          </div>
        </div>
      )}

    </div>
  );
}
