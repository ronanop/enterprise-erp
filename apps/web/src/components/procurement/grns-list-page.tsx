"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CircleDot, Eye, FileSpreadsheet, PackageCheck, RefreshCw } from "lucide-react";

import { FinanceKpiCard } from "@/components/finance/finance-kpi-card";
import {
  GrnReceiptHistoryDialog,
  type GrnReceiptPdfContext,
} from "@/components/procurement/grn-receipt-history-dialog";
import { PageHeader } from "@/components/layout/page-header";
import { procurementUi } from "@/components/procurement/procurement-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  formatInr,
  listVendorOptions,
  listVendorPos,
  peekVendorPosFromCache,
  type ScmVendorPo,
  type VendorOption,
} from "@/services/procurement-service";
import {
  buildGrnExportRowsWithBatches,
  exportGrnsXlsx,
} from "@/utils/grns-excel-export";
import { formatGrnStatusBadgeLabel, grnBadgeVariant } from "@/utils/grn-status-display";

type GrnFilter = "all" | "partial" | "closed";

function isReceiptEligible(status: string): boolean {
  const value = status.toLowerCase();
  return value !== "draft" && value !== "submitted" && value !== "cancelled";
}

function isPartialOrDelivered(grnStatus: string | null | undefined): boolean {
  const value = (grnStatus ?? "").toLowerCase();
  return value === "partial" || value === "closed" || value === "delivered";
}

function formatDisplayDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    return String(raw).slice(0, 10);
  }
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatPoCreatedDate(row: ScmVendorPo): string {
  return formatDisplayDate(row.created_at || row.document_date) || "-";
}

function buildGrnPdfContext(row: ScmVendorPo, vendor?: VendorOption): GrnReceiptPdfContext {
  const vendorEntry = vendor?.addressEntries?.[0];
  const vendorAddressRaw = vendorEntry?.address || vendor?.address || "";
  const vendorAddressLines = vendorAddressRaw.includes("\n")
    ? vendorAddressRaw
      .split(/\r?\n/)
      .map((part) => part.trim())
      .filter(Boolean)
    : vendorAddressRaw.trim()
      ? [vendorAddressRaw.trim()]
      : [];
  return {
    poNumber: row.company_po_number?.trim() || row.document_number,
    documentDate: row.receipt_saved_at || row.document_date,
    vendorName: vendor?.label,
    vendorAddressLines,
    vendorGstNumber: vendorEntry?.gstNumber || vendor?.taxNumber,
    entityCode: row.entity_code,
    billingAddress: row.billing_address,
  };
}

function grnReceiptRowsFromVendorPos(pos: ScmVendorPo[]): ScmVendorPo[] {
  return pos.filter(
    (row) => isReceiptEligible(row.status) && isPartialOrDelivered(row.grn_status),
  );
}

export function GrnsListPage() {
  const cachedPosOnMount = peekVendorPosFromCache();
  const initialGrnRows = cachedPosOnMount ? grnReceiptRowsFromVendorPos(cachedPosOnMount) : [];
  const [rows, setRows] = useState<ScmVendorPo[]>(() => initialGrnRows);
  const [vendors, setVendors] = useState<Record<string, VendorOption>>({});
  const [filter, setFilter] = useState<GrnFilter>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(() => cachedPosOnMount === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyOrder, setHistoryOrder] = useState<{
    id: string;
    poLabel: string;
    vendorLabel: string;
    pdfContext: GrnReceiptPdfContext;
  } | null>(null);

  const load = useCallback(async (force = false) => {
    const hadInstant = peekVendorPosFromCache() !== null;
    if (!hadInstant) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const [pos, vendorRows] = await Promise.all([
        listVendorPos({ force }),
        listVendorOptions().catch(() => [] as VendorOption[]),
      ]);
      setRows(grnReceiptRowsFromVendorPos(pos));
      setVendors(Object.fromEntries(vendorRows.map((v) => [v.id, v])));
    } catch (err) {
      if (!hadInstant) {
        setRows([]);
      }
      const message = formatApiError(err, "Failed to load GRN status");
      const hint =
        /sign in|session expired|unauthorized|missing authentication/i.test(message)
          ? ""
          : /failed to fetch|network|load failed|unreachable|web page instead/i.test(message) ||
            message === "Failed to load GRN status"
            ? " Start the API on port 8000 and sign in, then refresh."
            : "";
      setError(`${message}${hint}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    let list = rows;
    if (filter === "partial") {
      list = list.filter((row) => row.grn_status === "partial");
    } else if (filter === "closed") {
      list = list.filter((row) => {
        const status = row.grn_status.toLowerCase();
        return status === "closed" || status === "delivered";
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((row) => {
      const vendor = vendors[row.vendor_id]?.label || "";
      return (
        (row.company_po_number || "").toLowerCase().includes(q) ||
        row.document_number.toLowerCase().includes(q) ||
        row.grn_status.toLowerCase().includes(q) ||
        vendor.toLowerCase().includes(q)
      );
    });
  }, [rows, filter, query, vendors]);

  const kpis = useMemo(
    () => ({
      total: rows.length,
      partial: rows.filter((row) => row.grn_status === "partial").length,
      closed: rows.filter((row) => {
        const status = row.grn_status.toLowerCase();
        return status === "closed" || status === "delivered";
      }).length,
    }),
    [rows],
  );

  const tableColSpan = 9;

  async function onExport() {
    setError(null);
    const source = rows;
    if (source.length === 0) {
      setError("No GRNs available to export.");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    try {
      const exportRows = await buildGrnExportRowsWithBatches(source, vendors);
      await exportGrnsXlsx(`grns-all-${stamp}.xlsx`, exportRows);
    } catch (err) {
      setError(formatApiError(err, "Export failed"));
    }
  }

  return (
    <div className={procurementUi.page}>
      <PageHeader
        title="GRNs"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading}
              onClick={() => void onExport()}
            >
              <FileSpreadsheet className="mr-1.5 size-3.5 text-[#0369A1]" />
              Export to Excel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load(true)}
              disabled={loading && rows.length === 0}
            >
              <RefreshCw
                className={cn(
                  "mr-1.5 size-3.5",
                  (loading || refreshing) && "animate-spin",
                )}
              />
              Refresh
            </Button>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <FinanceKpiCard
          label={
            <>
              Receipt PO<span className="normal-case">s</span>
            </>
          }
          value={String(kpis.total)}
          icon={PackageCheck}
        />
        <FinanceKpiCard
          label="GRN partial"
          value={String(kpis.partial)}
          tone="warning"
          icon={CircleDot}
        />
        <FinanceKpiCard
          label="GRN delivered"
          value={String(kpis.closed)}
          tone="success"
          icon={PackageCheck}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "partial", "closed"] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-200 ${filter === key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                }`}
            >
              {key === "all" ? "All" : key === "closed" ? "Delivered" : "Partial"}
            </button>
          ))}
        </div>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter POs / vendors…"
          className="h-8 max-w-xs shadow-none"
        />
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className={procurementUi.tableShell}>
        <div className={procurementUi.tableScroll}>
          <table className={cn(procurementUi.table, "min-w-[1100px]")}>
            <thead className={procurementUi.thead}>
              <tr>
                <th className="px-3 py-2 font-bold">Company PO number</th>
                <th className="px-3 py-2 font-bold">PO date</th>
                <th className="px-3 py-2 font-bold">Vendor</th>
                <th className="px-3 py-2 text-right font-bold">Amount</th>
                <th className="px-3 py-2 text-right font-bold">GST amount</th>
                <th className="px-3 py-2 text-right font-bold">Total amount</th>
                <th className="px-3 py-2 font-bold">GRN</th>
                <th className="px-3 py-2 font-bold">Received</th>
                <th className="px-3 py-2 text-center font-bold">GRN detail</th>
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={tableColSpan} className="px-3 py-8 text-center text-muted-foreground">
                    Loading GRNs…
                  </td>
                </tr>
              ) : null}
              {!loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={tableColSpan} className="px-3 py-8 text-center text-muted-foreground">
                    No partial or delivered POs yet. Record receipt on an issued PO first.
                  </td>
                </tr>
              ) : null}
              {filtered.map((row) => {
                const orderedQty = (row.lines || []).reduce(
                  (sum, ln) => sum + (Number(ln.quantity) || 0),
                  0,
                );
                const receivedQty = (row.lines || []).reduce(
                  (sum, ln) => sum + (Number(ln.quantity_received) || 0),
                  0,
                );
                const totalAmount = Number(row.total_amount) || 0;
                const gstAmount = Number(row.tax_amount) || 0;
                const amountBeforeGst =
                  Number(row.subtotal_amount) ||
                  Math.max(0, totalAmount - gstAmount);
                const grnLabel = formatGrnStatusBadgeLabel(row.grn_status);
                const latestGrnDate = formatDisplayDate(
                  row.current_receipt_batch_at || row.receipt_saved_at,
                );
                return (
                  <tr key={row.id} className="border-b border-border/70">
                    <td className="px-3 py-2 font-medium tabular-nums">
                      {row.company_po_number || row.document_number ? (
                        <Link
                          href={`/procurement/orders/${row.id}`}
                          className="cursor-pointer text-primary underline-offset-2 transition-colors duration-200 hover:text-primary/80 hover:underline"
                        >
                          {row.company_po_number || row.document_number}
                        </Link>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{formatPoCreatedDate(row)}</td>
                    <td className="px-3 py-2">
                      {vendors[row.vendor_id]?.label || row.vendor_id.slice(0, 8)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatInr(amountBeforeGst)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                      {formatInr(gstAmount)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-medium">
                      {formatInr(totalAmount)}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={grnBadgeVariant(row.grn_status)} className="uppercase">
                        {grnLabel}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">
                      <div>{receivedQty} / {orderedQty}</div>
                      {row.current_grn_number ? (
                        <div className="text-[11px] text-muted-foreground/80">
                          Latest {row.current_grn_number}
                          {latestGrnDate ? (
                            <span className="tabular-nums"> · {latestGrnDate}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex justify-center">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 w-8 cursor-pointer border-border p-0 text-[#0369A1] transition-colors duration-200 hover:bg-sky-50 hover:text-[#0369A1]"
                          title="View GRN batches, serials, and documents"
                          aria-label={`View GRN history for ${row.company_po_number || row.document_number}`}
                          onClick={() =>
                            setHistoryOrder({
                              id: row.id,
                              poLabel: row.company_po_number || row.document_number,
                              vendorLabel:
                                vendors[row.vendor_id]?.label || row.vendor_id.slice(0, 8),
                              pdfContext: buildGrnPdfContext(row, vendors[row.vendor_id]),
                            })
                          }
                        >
                          <Eye className="size-4 stroke-[2]" aria-hidden />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {historyOrder ? (
        <GrnReceiptHistoryDialog
          open
          orderId={historyOrder.id}
          poLabel={historyOrder.poLabel}
          vendorLabel={historyOrder.vendorLabel}
          pdfContext={historyOrder.pdfContext}
          onClose={() => setHistoryOrder(null)}
        />
      ) : null}
    </div>
  );
}
