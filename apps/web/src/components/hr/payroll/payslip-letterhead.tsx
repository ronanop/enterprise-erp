"use client";

import type { ReactNode } from "react";

import { formatInr } from "@/services/payroll-management-service";
import { amountInIndianWords } from "@/utils/purchase-order-amount-words";
import {
  buildPayslipView,
  capitalizeWords,
  distributeExactRupees,
  payslipEstimatedTdsCopy,
  payslipRowAmount,
  type PayslipMoneyRow,
  type PayslipPdfContext,
} from "@/utils/payslip-pdf";
import type { PayslipRecord } from "@/types/payroll-management";

function show(value: string): string {
  return value.trim() ? value : "—";
}

function showName(value: string): string {
  const text = value.trim();
  return text ? capitalizeWords(text) : "—";
}

function moneyOrBlank(value: number | null): string {
  return value == null ? "—" : formatInr(value);
}

function fmtDay(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function MoneyTable({
  title,
  rows,
  totalLabel,
  totalMonthly,
}: {
  title: string;
  rows: PayslipMoneyRow[];
  totalLabel: string;
  totalMonthly: number;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="border-b border-border bg-muted/70 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            <th className="px-3 py-2 text-left font-semibold">{title}</th>
            <th className="px-3 py-2 text-right font-semibold">Monthly</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="px-3 py-3 text-muted-foreground" colSpan={2}>
                —
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={row.label} className="border-b border-border/60 last:border-b-0">
                <td className="px-3 py-1.5">{row.label}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">
                  {payslipRowAmount(row, formatInr)}
                </td>
              </tr>
            ))
          )}
          <tr className="bg-muted/40 font-semibold">
            <td className="px-3 py-2">{totalLabel}</td>
            <td className="px-3 py-2 text-right tabular-nums">{formatInr(totalMonthly)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const BASE_NOTES = [
  "This is a system generated payslip and does not require a signature.",
  "Salary is processed based on attendance and company policies.",
  "Tax calculations are based on current declarations and may change subject to actual investments.",
  "For any discrepancies, contact HR within 7 days.",
];

export function PayslipLetterhead({
  slip,
  ctx,
}: {
  slip: PayslipRecord;
  ctx: PayslipPdfContext;
}) {
  const { figures, projection, ytdDeductions, ytdNet } = buildPayslipView(slip, ctx);
  const tax = projection.tax;
  const estimatedTds = payslipEstimatedTdsCopy(
    Math.max(tax.ytdTdsEstimated, ctx.ytdTdsEstimated ?? 0),
    formatInr,
  );
  const notes = estimatedTds.auditNote
    ? [...BASE_NOTES.slice(0, 3), estimatedTds.auditNote, BASE_NOTES[3]]
    : BASE_NOTES;
  const nextSchedule =
    projection.nextTdsSchedule && projection.nextTdsSchedule.length === ctx.nextMonths.length
      ? projection.nextTdsSchedule
      : distributeExactRupees(
          projection.nextTds,
          Math.max(ctx.monthsLeft, ctx.nextMonths.length),
        ).slice(0, ctx.nextMonths.length);
  const nextShownTotal = nextSchedule.reduce((sum, amount) => sum + amount, 0);

  const summaryFields: Array<[string, string]> = [
    ["Payslip No.", show(slip.payslipCode)],
    ["Employee Name", showName(slip.employeeName)],
    ["Employee Code", show(ctx.employeeCode)],
    ["Designation", show(ctx.designation)],
    ["Department", show(ctx.department)],
    ["Employment Type", show(ctx.employmentType)],
    ["Location", show(ctx.location)],
    ["Date Of Joining", show(ctx.joiningDate)],
    ["UAN", show(ctx.uan)],
    ["PAN", show(ctx.pan)],
    ["Bank Account Number", show(ctx.bankAccountNumber)],
    ["Bank Name", show(ctx.bankName)],
    ["IFSC", show(ctx.ifsc)],
    ["Late Count", fmtDay(figures.lateCount)],
    ["Total Working Days", fmtDay(figures.totalWorkingDays)],
    ["Present", fmtDay(figures.presentDays)],
  ];

  return (
    <div className="space-y-4 rounded-xl bg-card p-1 text-xs text-foreground sm:p-2">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
        <div className="flex min-w-0 items-start gap-3">
          {ctx.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={ctx.logoUrl}
              alt=""
              className="size-12 shrink-0 object-contain object-center"
            />
          ) : (
            <p className="text-[10px] text-muted-foreground">No company logo</p>
          )}
          <div className="min-w-0">
            <p className="text-sm font-semibold">{show(ctx.entityName)}</p>
            {ctx.entityAddress.length === 0 ? (
              <p className="text-muted-foreground">—</p>
            ) : (
              ctx.entityAddress.map((line) => (
                <p key={line} className="text-muted-foreground">
                  {line}
                </p>
              ))
            )}
            <p className="mt-0.5 text-muted-foreground">
              PAN {show(ctx.entityPan)} · TAN {show(ctx.entityTan)}
            </p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-[11px] text-muted-foreground">Payslip For the Month</p>
          <p className="text-base font-semibold tracking-tight">{slip.monthLabel}</p>
          <p className="text-[11px] text-muted-foreground">{show(slip.payslipCode)}</p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
        <div>
          <p className="mb-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            Employee Summary
          </p>
          <div className="space-y-1.5">
            {summaryFields.map(([label, value]) => (
              <p key={label} className="grid grid-cols-[minmax(0,10.5rem)_auto_1fr] items-baseline gap-x-2 text-[11px]">
                <span className="text-muted-foreground">{label}</span>
                <span className="text-muted-foreground">:</span>
                <span className="font-medium tabular-nums">{value}</span>
              </p>
            ))}
          </div>
        </div>
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="border-l-4 border-emerald-600 bg-emerald-50 px-3 py-3">
            <p className="text-lg font-semibold tabular-nums text-emerald-800">
              {formatInr(figures.net)}
            </p>
            <p className="text-[11px] text-emerald-800">Employee Net Pay</p>
          </div>
          <div className="space-y-1.5 px-3 py-2.5 text-[11px]">
            <p className="flex justify-between gap-2">
              <span className="text-muted-foreground">Net Payable Days</span>
              <span className="tabular-nums">{fmtDay(figures.payableDays)}</span>
            </p>
            <p className="flex justify-between gap-2">
              <span className="text-muted-foreground">LOP Days</span>
              <span className="tabular-nums">{fmtDay(figures.lopDays)}</span>
            </p>
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <MoneyTable
          title="Earnings (A)"
          rows={figures.earnings}
          totalLabel="Total Earnings (A)"
          totalMonthly={figures.monthlyGross}
        />
        <MoneyTable
          title="Deductions (B)"
          rows={figures.deductions}
          totalLabel="Total Deductions (B)"
          totalMonthly={figures.monthlyDeductions}
        />
      </div>

      <div className="overflow-hidden rounded-xl border border-border">
        <div className="flex flex-wrap items-stretch justify-between gap-3">
          <div className="min-w-0 flex-1 px-3 py-3">
            <p className="text-[11px] font-semibold tracking-wide uppercase">Net Payable Salary</p>
            <p className="text-[10px] text-muted-foreground">Gross Earnings − Total Deductions</p>
          </div>
          <div className="flex items-center bg-emerald-50 px-4 py-3">
            <p className="text-base font-semibold tabular-nums text-emerald-800">
              {formatInr(figures.net)}
            </p>
          </div>
        </div>
        <div className="border-t border-border px-3 py-2 text-right text-[11px] text-muted-foreground">
          Amount In Words : {amountInIndianWords(figures.net)}
        </div>
        <div className="divide-y divide-border border-t border-border text-[11px]">
          <div className="flex justify-between gap-3 px-3 py-1.5">
            <p>Cost To Company (Monthly)</p>
            <p className="tabular-nums">{formatInr(figures.costToCompany)}</p>
          </div>
          {figures.employerEps > 0 ? (
            <div className="flex justify-between gap-3 px-3 py-1.5">
              <p>EPS Employer (8.33%)</p>
              <p className="tabular-nums">{formatInr(figures.employerEps)}</p>
            </div>
          ) : null}
          {figures.employerEpf > 0 ? (
            <div className="flex justify-between gap-3 px-3 py-1.5">
              <p>EPF Employer (3.67%)</p>
              <p className="tabular-nums">{formatInr(figures.employerEpf)}</p>
            </div>
          ) : null}
          {figures.employerPf > 0 ? (
            <div className="flex justify-between gap-3 px-3 py-1.5">
              <p>
                {figures.employerEps + figures.employerEpf > 0
                  ? "PF Employer Total (12%)"
                  : "PF (Employer)"}
              </p>
              <p className="tabular-nums">{formatInr(figures.employerPf)}</p>
            </div>
          ) : null}
          {figures.employerEsi > 0 ? (
            <div className="flex justify-between gap-3 px-3 py-1.5">
              <p>ESI (Employer)</p>
              <p className="tabular-nums">{formatInr(figures.employerEsi)}</p>
            </div>
          ) : null}
          <div className="flex justify-between gap-3 px-3 py-1.5 font-semibold">
            <p>Employer Contribution</p>
            <p className="tabular-nums">{formatInr(figures.employerContribution)}</p>
          </div>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <SummaryCard
          title={`Year To Date ${(ctx.ytdLabel || ctx.yearLabel) ? `(${ctx.ytdLabel || ctx.yearLabel})` : ""}`}
        >
          <FieldLine label="Total Earnings" value={moneyOrBlank(ctx.ytdEarnings)} />
          <FieldLine label="Total Deductions" value={moneyOrBlank(ytdDeductions)} />
          <FieldLine label="Net Salary Paid" value={moneyOrBlank(ytdNet)} />
          <FieldLine label={estimatedTds.ytdTaxDeductionLabel} value={formatInr(tax.ytdTds)} />
          {estimatedTds.estimatedLineLabel ? (
            <FieldLine
              label={estimatedTds.estimatedLineLabel}
              value={formatInr(estimatedTds.estimatedAmount)}
            />
          ) : null}
          <FieldLine label="PF (Employee)" value={moneyOrBlank(ctx.ytdPf)} />
          <FieldLine label="Professional Tax" value={moneyOrBlank(ctx.ytdProfessionalTax)} />
        </SummaryCard>
        <SummaryCard
          title={`Annual Projection ${(ctx.projectionLabel || ctx.yearLabel) ? `(${ctx.projectionLabel || ctx.yearLabel})` : ""}`}
        >
          <FieldLine label="Projected Earnings" value={formatInr(projection.earnings)} />
          <FieldLine label="Projected Deductions" value={formatInr(projection.deductions)} />
          <FieldLine label="Projected Net Salary" value={formatInr(projection.net)} />
          <FieldLine label="Projected TDS" value={formatInr(projection.tdsYear)} />
          <FieldLine label="Balance Months" value={String(ctx.monthsLeft)} />
          <FieldLine label="Estimated Remaining TDS" value={formatInr(projection.nextTds)} />
          <FieldLine
            label="Estimated Remaining Net"
            value={projection.nextNet == null ? "—" : formatInr(projection.nextNet)}
          />
        </SummaryCard>
        <SummaryCard title="Tax Summary">
          <FieldLine label="Annual Gross Salary" value={formatInr(tax.annualGross)} />
          <FieldLine label="Standard Deduction" value={formatInr(tax.standardDeduction)} />
          <FieldLine label="HRA Exemption" value={formatInr(tax.hraExemption)} />
          <FieldLine label="Section 80C" value={formatInr(tax.section80C)} />
          <FieldLine label="Section 80D" value={formatInr(tax.section80D)} />
          <FieldLine label="Taxable Income" value={formatInr(tax.taxableIncome)} />
          <FieldLine label="Estimated Annual Tax" value={formatInr(tax.estimatedAnnualTax)} />
          <FieldLine label={estimatedTds.taxSummaryYtdLabel} value={formatInr(tax.ytdTds)} />
          {estimatedTds.estimatedLineLabel ? (
            <FieldLine
              label={estimatedTds.estimatedLineLabel}
              value={formatInr(estimatedTds.estimatedAmount)}
            />
          ) : null}
          <FieldLine label="Balance TDS" value={formatInr(tax.balanceTds)} />
        </SummaryCard>
      </div>

      <div className="rounded-xl border border-border p-3">
        <p className="text-[11px] font-semibold">Next Months TDS</p>
        {ctx.nextMonths.length === 0 ? (
          <p className="mt-1 text-muted-foreground">—</p>
        ) : (
          <table className="mt-1 w-full text-[11px]">
            <tbody>
              {ctx.nextMonths.map((key, index) => (
                <tr key={key}>
                  <td className="py-0.5">{monthLabelFromKey(key)}</td>
                  <td className="py-0.5 text-right tabular-nums">
                    {formatInr(nextSchedule[index] ?? 0)}
                  </td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-0.5">Total</td>
                <td className="py-0.5 text-right tabular-nums">{formatInr(nextShownTotal)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </div>

      <ol className="list-decimal space-y-0.5 border-t border-border pt-3 pl-4 text-[10px] text-muted-foreground">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ol>
    </div>
  );
}

function SummaryCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <p className="text-[11px] font-semibold">{title}</p>
      {children}
    </div>
  );
}

function FieldLine({ label, value }: { label: string; value: string }) {
  return (
    <p className="mt-1 flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </p>
  );
}

function monthLabelFromKey(key: string): string {
  const date = new Date(`${key}-01T00:00:00`);
  if (Number.isNaN(date.getTime())) return key;
  return date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}
