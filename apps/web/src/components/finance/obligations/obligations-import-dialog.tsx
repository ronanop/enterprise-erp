"use client";

import { useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Button } from "@/components/ui/button";
import { downloadXlsxMatrix, parseSpreadsheetFile } from "@/lib/spreadsheet";
import { formatApiError } from "@/services/api-client";
import {
  importObligations,
  type ObligationImportResult,
  type ObligationKind,
} from "@/services/obligations-service";

/**
 * AR import headers — same labels/order as Accounts Receivable table
 * (skips Due date / OD days / Status / Delivered on / Documents; those are computed).
 */
const AR_TEMPLATE_COLUMNS = [
  "Customer name",
  "Sales employee",
  "Invoice number",
  "Invoice date",
  "Payment terms",
  "Invoice amount",
  "Received",
  "TDS",
  "Pending",
  "Customer PO number",
  "Company PO number",
  "Company entity",
] as const;

/**
 * AP import headers — same labels/order as Accounts Payable table
 * (skips Due date / OD days / Status / Documents; those are computed).
 * Match rows by Company PO number or Invoice number. Pending is optional.
 */
const AP_TEMPLATE_COLUMNS = [
  "Vendor name",
  "Sales employee",
  "Invoice number",
  "Invoice date",
  "Invoice amount",
  "Payment terms",
  "Paid amount",
  "TDS",
  "Pending",
  "Company PO number",
  "Company entity",
] as const;

const AR_EXAMPLE_ROW = [
  "Acme Traders",
  "Rahul Sharma",
  "INV-1001",
  "2026-04-01",
  "45 days",
  "100000",
  "90000",
  "10000",
  "",
  "CUST-PO-9",
  "CDT PO/26-27/001",
  "CDT",
] as const;

const AP_EXAMPLE_ROW = [
  "Globex Supplies",
  "Priya Verma",
  "VINV-501",
  "2026-04-01",
  "50000",
  "30 days",
  "40000",
  "5000",
  "",
  "CDT PO/26-27/002",
  "CDTMH",
] as const;

type ObligationsImportDialogProps = {
  open: boolean;
  kind: ObligationKind;
  onClose: () => void;
  onImported: () => void;
};

function templateSheetData(columns: readonly string[], example: readonly string[]) {
  const header = columns.map((value) => ({
    value,
    fontWeight: "bold" as const,
    backgroundColor: "#F1F5F9",
  }));
  const blank = columns.map(() => "");
  return [header, [...example], blank];
}

export function ObligationsImportDialog({
  open,
  kind,
  onClose,
  onImported,
}: ObligationsImportDialogProps) {
  const isAr = kind === "receivable";
  const columns = isAr ? AR_TEMPLATE_COLUMNS : AP_TEMPLATE_COLUMNS;
  const example = isAr ? AR_EXAMPLE_ROW : AP_EXAMPLE_ROW;
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<Record<string, string | number | boolean | null>[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<ObligationImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  function reset() {
    setFileName("");
    setRows([]);
    setErrors([]);
    setResult(null);
    setBusy(false);
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  async function downloadTemplate() {
    await downloadXlsxMatrix(
      isAr ? "accounts-receivable-import.xlsx" : "accounts-payable-import.xlsx",
      [
        {
          name: isAr ? "Receivables" : "Payables",
          data: templateSheetData(columns, example),
        },
      ],
    );
  }

  async function onFile(file: File | null) {
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    try {
      const parsed = await parseSpreadsheetFile(file);
      setRows(parsed as Record<string, string | number | boolean | null>[]);
      setErrors(parsed.length === 0 ? ["No data rows found in the spreadsheet."] : []);
    } catch (err) {
      setRows([]);
      setErrors([err instanceof Error ? err.message : "Could not read the Excel file."]);
    }
  }

  async function runImport() {
    if (rows.length === 0) return;
    setBusy(true);
    setErrors([]);
    setResult(null);
    try {
      const res = await importObligations(kind, rows, (done, total) =>
        setProgress({ done, total }),
      );
      setResult(res);
      if (res.errors.length) setErrors(res.errors);
      if (res.imported > 0) onImported();
    } catch (err) {
      const message = formatApiError(err, "Import failed");
      // Batches that fail mid-way already carry a clear, specific message.
      const partial = /^Imported \d+ of \d+ rows/.test(message);
      // Next rewrite proxy can cut long imports (~30s) with a non-JSON 500/hang-up.
      const clearer =
        !partial &&
        /server error while saving|invalid api response|failed to fetch|network|socket hang|econnreset/i.test(
          message,
        )
          ? "Import took too long for the web proxy. Wait a moment and try again."
          : message;
      setErrors([clearer]);
      onImported();
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title={isAr ? "Import Accounts Receivable" : "Import Accounts Payable"}
      description={
        isAr
          ? "Download the template (same columns as the AR table). Row 2 is an example — replace with your data. Received/TDS create opening receipts when provided."
          : "Download the template (same columns as the Accounts Payable table). Row 2 is an example — replace with your data. Match by Company PO number or Invoice number. Paid amount/TDS create opening payments. Pending is optional."
      }
      confirmLabel={
        busy
          ? progress
            ? `Importing ${Math.min(progress.done, progress.total)} / ${progress.total}…`
            : "Importing…"
          : `Import ${rows.length || ""}`.trim()
      }
      busy={busy}
      confirmDisabled={rows.length === 0 || busy}
      contentClassName="max-w-3xl max-h-[85vh] overflow-y-auto p-0"
      onConfirm={() => void runImport()}
      onCancel={close}
    >
      <div className="space-y-4 px-6 py-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5 transition-colors duration-200"
            disabled={busy}
            onClick={() => void downloadTemplate()}
          >
            <Download className="size-3.5" aria-hidden />
            Download template
          </Button>
        </div>

        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground transition-colors duration-200 hover:bg-muted/40">
          <FileSpreadsheet className="size-5 text-foreground" aria-hidden />
          <span className="font-medium text-foreground">{fileName || "Choose an Excel file"}</span>
          <span className="text-xs">.xlsx or .csv — one document per row</span>
          <input
            type="file"
            accept=".xlsx,.xlsm,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            className="sr-only"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.target.value = "";
              void onFile(file);
            }}
          />
        </label>

        <p className="text-xs leading-relaxed text-muted-foreground">
          Template columns (table order): {columns.join(" · ")}. Dates: YYYY-MM-DD. Company entity
          codes: <span className="font-medium text-foreground">CDT</span> = Cache DigiTech Pvt.
          Ltd. · <span className="font-medium text-foreground">CDTMH</span> = Cache DigiTech
          Maharashtra · <span className="font-medium text-foreground">CTT</span> = Cache Technology
          (also accepts full names or CT / CMT).
        </p>

        {result ? (
          <p className="rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs text-foreground">
            Imported {result.imported}
            {typeof result.created === "number" ? ` · created ${result.created}` : ""}
            {typeof result.updated === "number" ? ` · updated ${result.updated}` : ""}
            {typeof result.matched === "number" ? ` · matched ${result.matched}` : ""}
            {typeof result.settlements === "number" ? ` · settlements ${result.settlements}` : ""}
          </p>
        ) : null}

        {errors.length > 0 ? (
          <ul className="max-h-28 space-y-1 overflow-y-auto rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2 text-xs text-destructive">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        ) : null}

        {rows.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {rows.length} row{rows.length === 1 ? "" : "s"} ready to import.
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
