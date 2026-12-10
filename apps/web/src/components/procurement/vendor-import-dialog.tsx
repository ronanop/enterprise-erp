"use client";

import { useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Button } from "@/components/ui/button";
import { downloadXlsx, parseSpreadsheetFileAsMatrix } from "@/lib/spreadsheet";
import { formatApiError } from "@/services/api-client";
import {
  composePostalAddress,
  emptyPostalAddress,
  importVendorOptions,
  type VendorOption,
} from "@/services/procurement-service";
import {
  emptyVendorImportTemplateRow,
  parseVendorImportMatrix,
  VENDOR_IMPORT_COLUMNS,
  type VendorImportRow,
} from "@/utils/vendor-import";

type OrgScope = { company_id: string; branch_id: string };

export function VendorImportDialog({
  open,
  onCancel,
  resolveScope,
  onImported,
}: {
  open: boolean;
  onCancel: () => void;
  resolveScope: () => Promise<OrgScope | null>;
  onImported: (created: VendorOption[]) => void;
}) {
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<VendorImportRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);

  function reset() {
    setFileName("");
    setRows([]);
    setErrors([]);
    setBusy(false);
    setProgress(null);
  }

  function close() {
    if (busy) return;
    reset();
    onCancel();
  }

  async function downloadTemplate() {
    await downloadXlsx("vendor-import-template.xlsx", [
      {
        name: "Vendors",
        rows: [emptyVendorImportTemplateRow()],
      },
    ]);
  }

  async function onFile(file: File | null) {
    if (!file) return;
    setFileName(file.name);
    setProgress(null);
    try {
      const matrix = await parseSpreadsheetFileAsMatrix(file);
      const parsed = parseVendorImportMatrix(matrix);
      setRows(parsed.rows);
      setErrors(parsed.errors);
    } catch (err) {
      setRows([]);
      setErrors([err instanceof Error ? err.message : "Could not read the Excel file."]);
    }
  }

  async function runImport() {
    if (rows.length === 0) return;
    setBusy(true);
    setProgress(null);
    try {
      const scope = await resolveScope();
      if (!scope?.company_id || !scope.branch_id) {
        setErrors(["Could not resolve company/branch to create vendors."]);
        return;
      }
      setProgress(`Importing ${rows.length} vendors…`);
      const created = await importVendorOptions(
        rows.map((row) => {
          const address = emptyPostalAddress({
            country: row.country,
            street: row.street,
            city: row.city,
            state: row.state,
            pincode: row.pincode,
          });
          const composed = composePostalAddress(address) || row.street.trim();
          const hasAddressOrGst = [
            composed,
            row.gstNumber,
            row.sourceOfSupply,
            row.destinationOfSupply,
          ].some((part) => part.trim());
          // Always send free-form street on billing so edit form shows Excel address.
          const billing = emptyPostalAddress({
            ...address,
            street: address.street.trim() || composed,
          });
          return {
            vendor_name: row.vendorName,
            company_id: scope.company_id,
            branch_id: scope.branch_id,
            vendor_type: row.vendorType || "domestic",
            email: row.email,
            mobile: row.mobile,
            contactFirstName: row.contactFirstName,
            contactLastName: row.contactLastName,
            tax_number: row.gstNumber || null,
            addressEntries: hasAddressOrGst
              ? [
                  {
                    address: composed,
                    gstNumber: row.gstNumber,
                    sourceOfSupply: row.sourceOfSupply || row.state,
                    destinationOfSupply: row.destinationOfSupply,
                    billing,
                    shipping: emptyPostalAddress(billing),
                  },
                ]
              : [],
          };
        }),
      );
      if (created.length > 0) onImported(created);
      reset();
      onCancel();
    } catch (err) {
      setErrors([formatApiError(err, "Failed to import vendors")]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="Import vendors"
      description="Upload one Excel file. Each row becomes a vendor. Every column is optional."
      confirmLabel={busy ? "Importing…" : `Import ${rows.length || ""}`.trim()}
      busy={busy}
      confirmDisabled={rows.length === 0}
      contentClassName="max-w-3xl max-h-[85vh] overflow-y-auto p-6"
      onConfirm={() => void runImport()}
      onCancel={close}
    >
      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5 transition-colors duration-200"
            disabled={busy}
            onClick={() => void downloadTemplate()}
          >
            <Download className="size-3.5" />
            Download template
          </Button>
        </div>

        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground transition-colors duration-200 hover:bg-muted/40">
          <FileSpreadsheet className="size-5 text-foreground" aria-hidden />
          <span className="font-medium text-foreground">
            {fileName || "Choose an Excel file"}
          </span>
          <span className="text-xs">.xlsx — one vendor per row. Leave any cell blank.</span>
          <input
            type="file"
            accept=".xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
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
          Columns: {VENDOR_IMPORT_COLUMNS.join(", ")}. Vendor type, when filled, is Domestic,
          International, or Service. A blank type is saved as Domestic.
        </p>

        {progress ? (
          <p className="rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs text-foreground">
            {progress}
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
          <div className="overflow-hidden rounded-md border border-border">
            <p className="border-b border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {rows.length} vendor{rows.length === 1 ? "" : "s"} ready
            </p>
            <div className="max-h-48 overflow-auto">
              <table className="w-full min-w-[640px] text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Vendor name</th>
                    <th className="px-3 py-2 font-medium">GST</th>
                    <th className="px-3 py-2 font-medium">Address</th>
                    <th className="px-3 py-2 font-medium">Email</th>
                    <th className="px-3 py-2 font-medium">Phone</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 8).map((row) => {
                    const addressPreview = [
                      row.street,
                      row.city,
                      row.state,
                      row.pincode,
                      row.country,
                    ]
                      .filter(Boolean)
                      .join(", ");
                    return (
                    <tr key={row.line} className="border-t border-border/70">
                      <td className="px-3 py-2">{row.vendorName || "—"}</td>
                      <td className="px-3 py-2 tabular-nums">{row.gstNumber || "—"}</td>
                      <td className="max-w-[220px] truncate px-3 py-2" title={addressPreview || undefined}>
                        {addressPreview || "—"}
                      </td>
                      <td className="px-3 py-2">{row.email || "—"}</td>
                      <td className="px-3 py-2 tabular-nums">{row.mobile || "—"}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {rows.length > 8 ? (
              <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
                Showing 8 of {rows.length} rows.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
