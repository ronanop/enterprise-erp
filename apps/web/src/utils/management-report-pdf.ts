import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

export type ManagementReportPdfInput = {
  title: string;
  periodLabel: string;
  workforceLabel: string;
  columns: string[];
  rows: (string | number)[][];
  fileName: string;
};

export async function downloadManagementReportPdf(
  input: ManagementReportPdfInput,
): Promise<void> {
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = 36;
  doc.setFontSize(14);
  doc.setFont("helvetica", "bold");
  doc.text(input.title, margin, 40);
  doc.setFontSize(9);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(90);
  doc.text(
    `${input.periodLabel} · ${input.workforceLabel} · Generated ${new Date().toLocaleString("en-IN")}`,
    margin,
    56,
  );
  doc.setTextColor(0);

  autoTable(doc, {
    startY: 68,
    head: [input.columns],
    body: input.rows.map((r) => r.map((c) => String(c ?? ""))),
    styles: { fontSize: 8, cellPadding: 3 },
    headStyles: { fillColor: [15, 70, 90], textColor: 255, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    margin: { left: margin, right: margin },
  });

  const name = input.fileName.endsWith(".pdf") ? input.fileName : `${input.fileName}.pdf`;
  doc.save(name);
}
