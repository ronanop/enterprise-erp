import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import type { PayrollReportExportRow } from "@/services/payroll-management-service";
import { formatInr } from "@/services/payroll-management-service";

export type PayrollReportPdfInput = {
  entityName: string;
  addressLine?: string;
  workforceLabel: string;
  monthLabel: string;
  cycleLabel: string;
  generatedAt?: string;
  rows: PayrollReportExportRow[];
  fileName?: string;
};

type Totals = {
  present: number;
  leave: number;
  wo: number;
  lop: number;
  ctc: number;
  gross: number;
  deductions: number;
  net: number;
};

function sumRows(rows: PayrollReportExportRow[]): Totals {
  return rows.reduce(
    (acc, r) => {
      acc.present += r.presentDays;
      acc.leave += r.leaveDays;
      acc.wo += r.weeklyOff;
      acc.lop += r.lopDays;
      acc.ctc += r.monthlyCtc;
      acc.gross += r.gross;
      acc.deductions += r.deductions;
      acc.net += r.net;
      return acc;
    },
    { present: 0, leave: 0, wo: 0, lop: 0, ctc: 0, gross: 0, deductions: 0, net: 0 },
  );
}

function money(n: number): string {
  return n > 0 ? formatInr(n) : "—";
}

function round1(n: number): string {
  return String(Math.round(n * 10) / 10);
}

export function createPayrollReportPdf(input: PayrollReportPdfInput): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const marginX = 10;
  const totals = sumRows(input.rows);
  const generatedAt = input.generatedAt || new Date().toLocaleString("en-IN");

  // Top navbar / letterhead
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 22, "F");
  doc.setTextColor(248, 250, 252);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(input.entityName || "iConnect Plus", marginX, 9);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(input.addressLine || "HRMS · Payroll", marginX, 15);

  doc.setTextColor(148, 163, 184);
  doc.setFontSize(7);
  doc.text("PAYROLL REPORT", pageW - marginX, 8, { align: "right" });
  doc.setTextColor(248, 250, 252);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(`${input.workforceLabel} · ${input.monthLabel}`, pageW - marginX, 15, {
    align: "right",
  });

  // Meta strip
  doc.setFillColor(248, 250, 252);
  doc.rect(0, 22, pageW, 10, "F");
  doc.setDrawColor(226, 232, 240);
  doc.line(0, 32, pageW, 32);
  doc.setTextColor(71, 85, 105);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  const meta = [
    `Cycle ${input.cycleLabel}`,
    `Employees ${input.rows.length}`,
    `Net total ${formatInr(totals.net)}`,
    `Generated ${generatedAt}`,
  ].join("   ·   ");
  doc.text(meta, marginX, 28.5);

  const body = input.rows.map((r) => [
    String(r.sno),
    r.employeeCode,
    r.employeeName,
    r.department,
    String(r.presentDays),
    String(r.leaveDays),
    String(r.weeklyOff),
    String(r.lopDays),
    `${r.payableDays}/${r.periodDays}`,
    money(r.monthlyCtc),
    money(r.gross),
    money(r.deductions),
    money(r.net),
  ]);

  body.push([
    "",
    "",
    `Totals · ${input.rows.length}`,
    "",
    round1(totals.present),
    round1(totals.leave),
    round1(totals.wo),
    round1(totals.lop),
    "",
    formatInr(totals.ctc),
    formatInr(totals.gross),
    formatInr(totals.deductions),
    formatInr(totals.net),
  ]);

  autoTable(doc, {
    startY: 36,
    margin: { left: marginX, right: marginX },
    head: [
      [
        "#",
        "Code",
        "Employee",
        "Dept",
        "Present",
        "Leave",
        "WO",
        "LOP",
        "Payable",
        "Salary",
        "Gross",
        "Ded.",
        "Net",
      ],
    ],
    body,
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 7.5,
      cellPadding: 1.4,
      textColor: [15, 23, 42],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
      valign: "middle",
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [71, 85, 105],
      fontStyle: "bold",
      fontSize: 7,
      halign: "left",
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { halign: "right", cellWidth: 8 },
      1: { cellWidth: 18 },
      2: { cellWidth: 36 },
      3: { cellWidth: 22 },
      4: { halign: "right", cellWidth: 14 },
      5: { halign: "right", cellWidth: 12 },
      6: { halign: "right", cellWidth: 10 },
      7: { halign: "right", cellWidth: 12 },
      8: { halign: "right", cellWidth: 16 },
      9: { halign: "right", cellWidth: 22 },
      10: { halign: "right", cellWidth: 22 },
      11: { halign: "right", cellWidth: 20 },
      12: { halign: "right", cellWidth: 22, fontStyle: "bold" },
    },
    didParseCell(data) {
      if (data.section === "body" && data.row.index === body.length - 1) {
        data.cell.styles.fontStyle = "bold";
        data.cell.styles.fillColor = [238, 242, 247];
      }
    },
  });

  const finalY =
    (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 36;
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `System-generated payroll report · ${input.workforceLabel} workforce · Payable = period − LOP`,
    marginX,
    Math.min(finalY + 6, doc.internal.pageSize.getHeight() - 8),
  );

  return doc;
}

export async function downloadPayrollReportPdf(input: PayrollReportPdfInput): Promise<void> {
  if (!input.rows.length) return;
  const doc = createPayrollReportPdf(input);
  doc.save(input.fileName || `payroll-report-${Date.now()}.pdf`);
}
