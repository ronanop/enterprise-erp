import { jsPDF } from "jspdf";
import autoTable, { type Styles } from "jspdf-autotable";

import type { PayrollReportExportRow } from "@/services/payroll-management-service";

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
  employeePf: number;
  esi: number;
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
}

/**
 * Helvetica (jsPDF built-in) cannot render ₹ — Intl currency breaks width measure
 * and glyphs show as garbage / clipped. Use ASCII "Rs." like payslip PDF.
 */
function pdfMoney(n: number): string {
  if (!(n > 0)) return "-";
  const grouped = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 0,
  }).format(Math.round(n));
  return `Rs.${grouped}`;
}

function round1(n: number): string {
  return String(Math.round(n * 10) / 10);
}

function textWidth(doc: jsPDF, text: string, fontSize: number, bold = false): number {
  doc.setFont("helvetica", bold ? "bold" : "normal");
  doc.setFontSize(fontSize);
  return doc.getTextWidth(text);
}

function colWidthFor(
  doc: jsPDF,
  samples: string[],
  fontSize: number,
  padMm: number,
  minMm: number,
): number {
  let max = 0;
  for (const s of samples) {
    max = Math.max(max, textWidth(doc, s, fontSize));
  }
  return Math.max(minMm, Math.ceil((max + padMm) * 10) / 10);
}

export function createPayrollReportPdf(input: PayrollReportPdfInput): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const marginX = 6;
  const contentW = pageW - marginX * 2;
  const totals = sumRows(input.rows);
  const generatedAt = input.generatedAt || new Date().toLocaleString("en-IN");
  const showEsi = input.rows.some((r) => r.esi > 0);
  const fontSize = 7;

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
    `Net total ${pdfMoney(totals.net)}`,
    `Generated ${generatedAt}`,
  ].join("  |  ");
  doc.text(meta, marginX, 28.5);

  const head = [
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
    "PF",
    ...(showEsi ? ["ESI"] : []),
    "Ded.",
    "Net",
  ];

  const body = input.rows.map((r) => [
    String(r.sno),
    r.employeeCode,
    r.employeeName,
    r.department === "—" ? "-" : r.department,
    String(r.presentDays),
    String(r.leaveDays),
    String(r.weeklyOff),
    String(r.lopDays),
    `${r.payableDays}/${r.periodDays}`,
    pdfMoney(r.monthlyCtc),
    pdfMoney(r.gross),
    pdfMoney(r.employeePf),
    ...(showEsi ? [pdfMoney(r.esi)] : []),
    pdfMoney(r.deductions),
    pdfMoney(r.net),
  ]);

  body.push([
    "",
    "",
    `Totals (${input.rows.length})`,
    "",
    round1(totals.present),
    round1(totals.leave),
    round1(totals.wo),
    round1(totals.lop),
    "",
    pdfMoney(totals.ctc),
    pdfMoney(totals.gross),
    pdfMoney(totals.employeePf),
    ...(showEsi ? [pdfMoney(totals.esi)] : []),
    pdfMoney(totals.deductions),
    pdfMoney(totals.net),
  ]);

  const pad = 2.2;
  const snoW = 6;
  const codeW = colWidthFor(
    doc,
    ["Code", ...input.rows.map((r) => r.employeeCode || "")],
    fontSize,
    pad,
    12,
  );
  const deptW = 18;
  const presentW = 11;
  const leaveW = 10;
  const woW = 8;
  const lopW = 10;
  const payableW = 14;

  const salaryW = colWidthFor(
    doc,
    ["Salary", ...input.rows.map((r) => pdfMoney(r.monthlyCtc)), pdfMoney(totals.ctc)],
    fontSize,
    pad,
    18,
  );
  const grossW = colWidthFor(
    doc,
    ["Gross", ...input.rows.map((r) => pdfMoney(r.gross)), pdfMoney(totals.gross)],
    fontSize,
    pad,
    18,
  );
  const pfW = colWidthFor(
    doc,
    ["PF", ...input.rows.map((r) => pdfMoney(r.employeePf)), pdfMoney(totals.employeePf)],
    fontSize,
    pad,
    14,
  );
  const esiW = showEsi
    ? colWidthFor(
        doc,
        ["ESI", ...input.rows.map((r) => pdfMoney(r.esi)), pdfMoney(totals.esi)],
        fontSize,
        pad,
        12,
      )
    : 0;
  const dedW = colWidthFor(
    doc,
    ["Ded.", ...input.rows.map((r) => pdfMoney(r.deductions)), pdfMoney(totals.deductions)],
    fontSize,
    pad,
    14,
  );
  const netW = colWidthFor(
    doc,
    ["Net", ...input.rows.map((r) => pdfMoney(r.net)), pdfMoney(totals.net)],
    fontSize,
    pad,
    18,
  );

  let sW = salaryW;
  let gW = grossW;
  let pW = pfW;
  let eW = esiW;
  let dW = dedW;
  let nW = netW;
  const nonEmp =
    snoW + codeW + deptW + presentW + leaveW + woW + lopW + payableW;
  const employeeW = 32;
  let moneySum = sW + gW + pW + eW + dW + nW;
  const maxMoney = contentW - nonEmp - employeeW;
  if (moneySum > maxMoney && moneySum > 0) {
    const scale = maxMoney / moneySum;
    sW *= scale;
    gW *= scale;
    pW *= scale;
    eW *= scale;
    dW *= scale;
    nW *= scale;
    moneySum = sW + gW + pW + eW + dW + nW;
  }
  // Exact table width = column sum (no stretch / fake letter-spacing).
  const tableW = nonEmp + employeeW + moneySum;

  type ColStyle = Partial<Styles> & { cellWidth: number };
  const columnStyles: Record<number, ColStyle> = {
    0: { cellWidth: snoW, halign: "right", overflow: "ellipsize" },
    1: { cellWidth: codeW, halign: "left", overflow: "ellipsize", fontSize: 6.5 },
    2: { cellWidth: employeeW, halign: "left", overflow: "ellipsize" },
    3: { cellWidth: deptW, halign: "left", overflow: "ellipsize" },
    4: { cellWidth: presentW, halign: "right", overflow: "ellipsize" },
    5: { cellWidth: leaveW, halign: "right", overflow: "ellipsize" },
    6: { cellWidth: woW, halign: "right", overflow: "ellipsize" },
    7: { cellWidth: lopW, halign: "right", overflow: "ellipsize" },
    8: { cellWidth: payableW, halign: "right", overflow: "ellipsize" },
    9: { cellWidth: sW, halign: "right", overflow: "ellipsize" },
    10: { cellWidth: gW, halign: "right", overflow: "ellipsize" },
    11: { cellWidth: pW, halign: "right", overflow: "ellipsize" },
  };
  if (showEsi) {
    columnStyles[12] = { cellWidth: eW, halign: "right", overflow: "ellipsize" };
    columnStyles[13] = { cellWidth: dW, halign: "right", overflow: "ellipsize" };
    columnStyles[14] = {
      cellWidth: nW,
      halign: "right",
      overflow: "ellipsize",
      fontStyle: "bold",
    };
  } else {
    columnStyles[12] = { cellWidth: dW, halign: "right", overflow: "ellipsize" };
    columnStyles[13] = {
      cellWidth: nW,
      halign: "right",
      overflow: "ellipsize",
      fontStyle: "bold",
    };
  }

  autoTable(doc, {
    startY: 36,
    margin: { left: marginX, right: marginX },
    head: [head],
    body,
    theme: "grid",
    // Exact width = sum of columns so autoTable does not stretch cells.
    tableWidth: tableW,
    styles: {
      font: "helvetica",
      fontSize,
      cellPadding: { top: 1.15, right: 1.1, bottom: 1.15, left: 1.1 },
      textColor: [15, 23, 42],
      lineColor: [203, 213, 225],
      lineWidth: 0.15,
      valign: "middle",
      overflow: "ellipsize",
      minCellHeight: 5.2,
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [71, 85, 105],
      fontStyle: "bold",
      fontSize: 6.5,
      overflow: "ellipsize",
      halign: "left",
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles,
    didParseCell(data) {
      if (data.section === "head") {
        const right = showEsi
          ? [0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
          : [0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
        if (right.includes(data.column.index)) {
          data.cell.styles.halign = "right";
        }
      }
      if (data.section === "body" && data.row.index === body.length - 1) {
        data.cell.styles.fontStyle = "bold";
        data.cell.styles.fillColor = [238, 242, 247];
      }
    },
  });

  const finalY =
    (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 36;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `System-generated payroll report · ${input.workforceLabel} workforce · Payable = period - LOP`,
    marginX,
    finalY + 6,
  );

  return doc;
}

export async function downloadPayrollReportPdf(input: PayrollReportPdfInput): Promise<void> {
  const doc = createPayrollReportPdf(input);
  doc.save(input.fileName || "payroll-report.pdf");
}
