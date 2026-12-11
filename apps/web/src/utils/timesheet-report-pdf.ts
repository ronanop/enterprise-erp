import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import {
  timesheetDateHeader,
  timesheetFileBase,
  type TimesheetMatrix,
  type TimesheetRow,
} from "@/lib/attendance-timesheet";

export type TimesheetReportPdfInput = {
  matrix: TimesheetMatrix;
  periodLabel: string;
  fileName?: string;
  entityName?: string;
};

const MARGIN_X = 6;
const DAY_COL_W = 5.2;
const ID_COLS_W = 12 + 28 + 16; // code + employee + dept
const SUMMARY_COLS_W = 7 * 7; // P H L WO Hol A Pay
const FONT_SIZE = 6.5;

function availableDayWidth(pageW: number): number {
  return pageW - MARGIN_X * 2 - ID_COLS_W - SUMMARY_COLS_W - 4;
}

function maxDaysPerSheet(pageW: number): number {
  const avail = availableDayWidth(pageW);
  return Math.max(10, Math.floor(avail / DAY_COL_W));
}

function chunkDates(dates: string[], pageW: number): string[][] {
  if (!dates.length) return [[]];
  const max = maxDaysPerSheet(pageW);
  if (dates.length <= max) return [dates];
  // Prefer two balanced sheets when a full month/cycle overflows.
  if (dates.length <= max * 2) {
    const mid = Math.ceil(dates.length / 2);
    return [dates.slice(0, mid), dates.slice(mid)];
  }
  const chunks: string[][] = [];
  for (let i = 0; i < dates.length; i += max) {
    chunks.push(dates.slice(i, i + max));
  }
  return chunks;
}

function drawHeader(
  doc: jsPDF,
  opts: {
    entityName: string;
    periodLabel: string;
    partLabel: string;
    employeeCount: number;
    generatedAt: string;
  },
) {
  const { entityName, periodLabel, partLabel, employeeCount, generatedAt } = opts;
  const pageW = doc.internal.pageSize.getWidth();
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 18, "F");
  doc.setTextColor(248, 250, 252);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(entityName, MARGIN_X, 8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(203, 213, 225);
  doc.text("TIMESHEET REPORT", MARGIN_X, 14);

  doc.setTextColor(248, 250, 252);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(periodLabel, pageW - MARGIN_X, 8, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(203, 213, 225);
  doc.text(partLabel, pageW - MARGIN_X, 14, { align: "right" });

  doc.setFillColor(248, 250, 252);
  doc.rect(0, 18, pageW, 8, "F");
  doc.setDrawColor(226, 232, 240);
  doc.line(0, 26, pageW, 26);
  doc.setTextColor(71, 85, 105);
  doc.setFontSize(7);
  doc.text(
    `Employees ${employeeCount}  |  Generated ${generatedAt}`,
    MARGIN_X,
    23.5,
  );
}

function buildBody(
  rows: TimesheetRow[],
  dates: string[],
  opts: { withSummary: boolean },
): string[][] {
  const { withSummary } = opts;
  return rows.map((r) => {
    const dayCells = dates.map((d) => r.days[d] ?? "");
    if (!withSummary) {
      return [r.employeeCode, r.employeeName, r.department === "—" ? "-" : r.department, ...dayCells];
    }
    return [
      r.employeeCode,
      r.employeeName,
      r.department === "—" ? "-" : r.department,
      ...dayCells,
      String(r.present),
      String(r.half),
      String(r.leave),
      String(r.weeklyOff),
      String(r.holiday),
      String(r.absent),
      String(r.payableLike),
    ];
  });
}

export function createTimesheetReportPdf(input: TimesheetReportPdfInput): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const matrix = input.matrix;
  const dateChunks = chunkDates(matrix.dates, pageW);
  const generatedAt = new Date().toLocaleString("en-IN");
  const entityName = input.entityName || "iConnect Plus HRMS";
  const legend = matrix.legend.map((l) => `${l.code}=${l.label}`).join(" · ");

  dateChunks.forEach((dates, sheetIdx) => {
    if (sheetIdx > 0) doc.addPage();
    const isLast = sheetIdx === dateChunks.length - 1;
    const partLabel =
      dateChunks.length === 1
        ? "All dates"
        : `Sheet ${sheetIdx + 1} of ${dateChunks.length}`;

    drawHeader(doc, {
      entityName,
      periodLabel: input.periodLabel,
      partLabel,
      employeeCount: matrix.rows.length,
      generatedAt,
    });

    const head = [
      "Code",
      "Employee",
      "Dept",
      ...dates.map((d) => timesheetDateHeader(d, true)),
      ...(isLast ? ["P", "H", "L", "WO", "Hol", "A", "Pay"] : []),
    ];
    const body = buildBody(matrix.rows, dates, { withSummary: isLast });

    const columnStyles: Record<number, { cellWidth?: number; halign?: "left" | "center" | "right" }> =
      {
        0: { cellWidth: 12, halign: "left" },
        1: { cellWidth: 28, halign: "left" },
        2: { cellWidth: 16,halign: "left" },
      };
    for (let i = 0; i < dates.length; i++) {
      columnStyles[3 + i] = { cellWidth: DAY_COL_W,halign: "center" };
    }
    if (isLast) {
      for (let i = 0; i < 7; i++) {
        columnStyles[3 + dates.length + i] = { cellWidth: 7,halign: "right" };
      }
    }

    autoTable(doc, {
      startY: 28,
      head: [head],
      body,
      theme: "grid",
      styles: {
        font: "helvetica",
        fontSize: FONT_SIZE,
        cellPadding: 0.6,
        overflow: "linebreak",
        valign: "middle",
        lineColor: [226, 232, 240],
        lineWidth: 0.1,
        textColor: [30, 41, 59],
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [71, 85, 105],
        fontStyle: "bold",
        fontSize: 5.5,
        halign: "center",
      },
      alternateRowStyles: { fillColor: [252, 252, 253] },
      columnStyles,
      margin: { left: MARGIN_X, right: MARGIN_X },
      tableWidth: "auto",
      didParseCell: (data) => {
        if (data.section === "body" && data.column.index >= 3) {
          const isSummary =
            isLast && data.column.index >= 3 + dates.length;
          if (!isSummary) data.cell.styles.halign = "center";
        }
      },
    });

    const finalY =
      (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 36;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6);
    doc.setTextColor(100, 116, 139);
    const footer =
      dateChunks.length > 1 && !isLast
        ? `${legend}  ·  Continued on next sheet`
        : legend;
    doc.text(footer, MARGIN_X, Math.min(finalY + 5, doc.internal.pageSize.getHeight() - 6), {
      maxWidth: pageW - MARGIN_X * 2,
    });
  });

  return doc;
}

export async function downloadTimesheetReportPdf(input: TimesheetReportPdfInput): Promise<void> {
  const doc = createTimesheetReportPdf(input);
  const base =
    input.fileName ||
    `${timesheetFileBase(input.matrix.periodStart, input.matrix.periodEnd)}.pdf`;
  doc.save(base.endsWith(".pdf") ? base : `${base}.pdf`);
}
