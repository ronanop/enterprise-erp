"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  FileSpreadsheet,
  PackageCheck,
  PackageOpen,
  Plus,
  RefreshCw,
  ShoppingCart,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  ProcurementErrorBanner,
  ProcurementKpiCard,
  ProcurementListPanel,
  ProcurementPage,
  procurementUi,
} from "@/components/procurement/procurement-ui";
import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import {
  ConnectPoOvfDialog,
  purchaseOrderNeedsOvfConnect,
} from "@/components/procurement/connect-po-ovf-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useProcurementApprovalAccess } from "@/hooks/use-procurement-approval-access";
import { useProcurementRole } from "@/hooks/use-procurement-role";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  formatInr,
  listProcurementInventory,
  listPurchaseOrders,
  listVendorOptions,
  peekProcurementInventoryFromCache,
  peekPurchaseOrdersFromCache,
  reopenScmFinalizeApproval,
  type ProcurementInventoryRow,
  type ProcOrder,
} from "@/services/procurement-service";
import {
  buildOrderExportRows,
  exportOrdersXlsx,
} from "@/utils/orders-excel-export";
import { grnStatusMatchesSearch } from "@/utils/grn-status-display";
import { textTokenMatch } from "@/utils/procurement-search";
import { deriveGrnStatus, filterOrdersByPoBucket, parsePoOverviewBucket, countPoBuckets, poOverviewBucketForOrder } from "@/utils/procurement-po-buckets";
import {
  isIssuedPoReopenable,
  poLifecycleBadgeClass,
  resolvePoLifecycleStatus,
} from "@/utils/procurement-po-lifecycle-status";

type StatusFilter = "all" | "draft" | "open" | "partial" | "closed" | "cancelled";

function parseStatusFilter(value: string | null): StatusFilter {
  const allowed: StatusFilter[] = [
    "all",
    "draft",
    "open",
    "partial",
    "closed",
    "cancelled",
  ];
  if (value && (allowed as string[]).includes(value)) return value as StatusFilter;
  return "all";
}

function poCreatedMs(row: ProcOrder): number {
  const created = Date.parse(String(row.created_at || ""));
  if (Number.isFinite(created) && created > 0) return created;
  const dated = Date.parse(String(row.document_date || ""));
  return Number.isFinite(dated) && dated > 0 ? dated : 0;
}

function isDraft(status: string): boolean {
  return status.toLowerCase() === "draft";
}

function isCancelled(status: string): boolean {
  return status.toLowerCase() === "cancelled";
}

function poHasRecordedGrn(row: ProcOrder, inventory: ProcurementInventoryRow[]): boolean {
  const status = (row.status || "").toLowerCase();
  if (status === "partially_received" || status === "received" || status === "closed") {
    return true;
  }
  if (Number(row.received_amount) > 0) return true;
  const derived = deriveGrnStatus(row);
  if (derived === "partial" || derived === "closed") return true;
  return inventory.some(
    (inv) => inv.source === "grn" && (inv.order_id || "").trim() === row.id,
  );
}

function canReopenScmPo(row: ProcOrder, hasRecordedGrn: boolean): boolean {
  const kind = (row.order_kind || "product").toLowerCase();
  const module = (row.source_module || "").toLowerCase();
  const docType = (row.source_document_type || "").toLowerCase();
  const scmKind =
    kind === "internal_service" ||
    kind === "vendor_service" ||
    module === "crm" ||
    (module === "procurement" && docType === "inventory_initiated");
  if (!scmKind) return false;
  const status = (row.status || "").toLowerCase();
  if (status === "submitted" || status === "cancelled") return true;
  return isIssuedPoReopenable(row, hasRecordedGrn);
}

/** Units still in GRN stock, waiting on the Billing or delivery challan step. */
function dcBillingLeftByOrder(inventory: ProcurementInventoryRow[]): Map<string, number> {
  const qtyByOrder = new Map<string, number>();
  for (const row of inventory) {
    if (row.source !== "grn") continue;
    const orderId = (row.order_id || "").trim();
    if (!orderId) continue;
    const qty = Number(row.received_quantity) || 0;
    if (qty <= 0) continue;
    qtyByOrder.set(orderId, (qtyByOrder.get(orderId) ?? 0) + qty);
  }
  return qtyByOrder;
}

function formatLeftQty(qty: number): string {
  const rounded = Math.round(qty * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Match list filter. Numeric tokens prefer company PO sequence (005 → PO/CDT/005). */
function orderMatchesQuery(
  row: ProcOrder,
  vendorLabel: string,
  rawQuery: string,
  dcBillingLeft: number,
): boolean {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const companyPo = (row.company_po_number || "").trim().toLowerCase();
  const docNo = (row.document_number || "").trim().toLowerCase();
  const customer = (row.customer_name || "").trim().toLowerCase();
  const approved = (row.approved_by_name || "").trim().toLowerCase();
  const vendor = vendorLabel.trim().toLowerCase();
  const companyPoDigits = companyPo.replace(/\D/g, "");

  return tokens.every((token) => {
    if (/^\d+$/.test(token)) {
      if (companyPo.includes(token)) return true;
      if (companyPoDigits.includes(token) || companyPoDigits.endsWith(token)) return true;
      // Only fall back to system document number when there is no company PO.
      if (!companyPo) {
        const docDigits = docNo.replace(/\D/g, "");
        return docNo.includes(token) || docDigits.endsWith(token);
      }
      return false;
    }
    return (
      textTokenMatch(companyPo, token) ||
      textTokenMatch(docNo, token) ||
      textTokenMatch(customer, token) ||
      textTokenMatch(approved, token) ||
      textTokenMatch(vendor, token) ||
      textTokenMatch(row.status, token) ||
      textTokenMatch(
        resolvePoLifecycleStatus({
          status: row.status,
          scm_approval_stage: row.scm_approval_stage,
          fulfillment_stage: row.fulfillment_stage,
          vendor_response_status: row.vendor_response_status,
          po_sent_to_vendor_at: row.po_sent_to_vendor_at,
          grn_status: row.grn_status,
        }),
        token,
      ) ||
      grnStatusMatchesSearch(row.grn_status ?? "pending", token) ||
      (dcBillingLeft > 0 &&
        (token === "left" ||
          token === "dc" ||
          token === "billing" ||
          token === "challan" ||
          textTokenMatch(`left ${formatLeftQty(dcBillingLeft)}`, token)))
    );
  });
}

export function OrdersListPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isAdmin } = useProcurementRole();
  const { canDecideManagement, canDecideAcceptPo } = useProcurementApprovalAccess();
  const canReopenActor = isAdmin || canDecideManagement || canDecideAcceptPo;
  const statusFilter = parseStatusFilter(searchParams.get("filter"));
  const bucketFilter = (() => {
    const raw = searchParams.get("bucket");
    if (!raw) return null;
    return parsePoOverviewBucket(raw);
  })();

  const cachedOrdersOnMount = peekPurchaseOrdersFromCache();
  const [rows, setRows] = useState<ProcOrder[]>(() => cachedOrdersOnMount ?? []);
  const [inventory, setInventory] = useState<ProcurementInventoryRow[]>(
    () => peekProcurementInventoryFromCache() ?? [],
  );
  const [vendors, setVendors] = useState<Record<string, { label: string; address: string }>>({});
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(() => cachedOrdersOnMount === null);
  const [refreshing, setRefreshing] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reopenRow, setReopenRow] = useState<ProcOrder | null>(null);
  const [reopenBusy, setReopenBusy] = useState(false);
  const [connectOrder, setConnectOrder] = useState<ProcOrder | null>(null);

  const setStatusFilter = useCallback(
    (next: StatusFilter) => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("bucket");
      if (next === "all") params.delete("filter");
      else params.set("filter", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async (force = false) => {
    const hadInstant = peekPurchaseOrdersFromCache() !== null;
    if (!hadInstant) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    void listVendorOptions()
      .then((vendorRows) => {
        setVendors(
          Object.fromEntries(
            vendorRows.map((v) => [v.id, { label: v.label, address: v.address }]),
          ),
        );
      })
      .catch(() => {
        /* vendor labels are optional for the table */
      });
    void listProcurementInventory()
      .then(setInventory)
      .catch(() => {
        /* DC / billing leftover stays blank if stock cannot be loaded */
      });
    try {
      const orders = await listPurchaseOrders({ force });
      setRows(orders);
    } catch (err) {
      if (!hadInstant) {
        setRows([]);
      }
      setError(formatApiError(err, "Failed to load purchase orders"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dcBillingLeft = useMemo(() => dcBillingLeftByOrder(inventory), [inventory]);

  const enriched = useMemo(
    () =>
      rows.map((row) => ({
        ...row,
        grn_status: deriveGrnStatus(row),
      })),
    [rows],
  );

  const kpis = useMemo(() => {
    const buckets = countPoBuckets(enriched);
    return {
      total: enriched.length,
      open: buckets.open,
      partial: buckets.partial,
      closed: buckets.close,
      draft: buckets.draft,
    };
  }, [enriched]);

  const filtered = useMemo(() => {
    let list = enriched;
    if (bucketFilter) {
      list = filterOrdersByPoBucket(list, bucketFilter);
    } else {
      switch (statusFilter) {
        case "draft":
          list = list.filter((row) => isDraft(row.status));
          break;
        case "open":
          list = list.filter(
            (row) => poOverviewBucketForOrder(row, row.grn_status) === "open",
          );
          break;
        case "partial":
          list = list.filter(
            (row) => poOverviewBucketForOrder(row, row.grn_status) === "partial",
          );
          break;
        case "closed":
          list = list.filter(
            (row) => poOverviewBucketForOrder(row, row.grn_status) === "close",
          );
          break;
        case "cancelled":
          list = list.filter((row) => isCancelled(row.status));
          break;
        default:
          break;
      }
    }

    const q = query.trim();
    if (q) {
      list = list.filter((row) =>
        orderMatchesQuery(
          row,
          vendors[row.vendor_id]?.label || "",
          q,
          dcBillingLeft.get(row.id) ?? 0,
        ),
      );
    }

    // Newest created PO first (do not sort by company PO text across mixed series).
    return [...list].sort((a, b) => {
      const created = poCreatedMs(b) - poCreatedMs(a);
      if (created !== 0) return created;
      return String(b.id).localeCompare(String(a.id));
    });
  }, [enriched, statusFilter, bucketFilter, query, vendors, dcBillingLeft]);

  async function onExport() {
    setError(null);
    // Export the currently filtered list (All = every PO). Commercial fields
    // fill customer/vendor amounts, margin, and payment terms.
    const visible = filtered;
    if (visible.length === 0) {
      setError("No purchase orders available to export.");
      return;
    }
    setExportBusy(true);
    try {
      const commercial = await listPurchaseOrders({ includeCommercial: true });
      const idSet = new Set(visible.map((row) => row.id));
      const byId = new Map(commercial.map((row) => [row.id, row]));
      const source = visible.map((row) => byId.get(row.id) || row);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const exportRows = buildOrderExportRows(source, vendors);
      const suffix = statusFilter === "all" && !bucketFilter ? "all" : statusFilter || "filtered";
      await exportOrdersXlsx(`purchase-orders-${suffix}-${stamp}.xlsx`, exportRows);
    } catch (err) {
      setError(formatApiError(err, "Failed to export purchase orders"));
    } finally {
      setExportBusy(false);
    }
  }

  async function onConfirmReopen() {
    if (!reopenRow) return;
    setReopenBusy(true);
    setError(null);
    try {
      const updated = await reopenScmFinalizeApproval(reopenRow.id);
      setReopenRow(null);
      await load(true);
      const editHref =
        updated.source_module === "crm" &&
        updated.source_document_id &&
        (updated.order_kind || "product").toLowerCase() === "product"
          ? `/procurement/scm/ovf/${updated.source_document_id}/po?orderId=${updated.id}`
          : updated.source_document_type === "inventory_initiated"
            ? `/procurement/orders/create?orderId=${updated.id}`
            : `/procurement/orders/${updated.id}`;
      router.push(editHref);
    } catch (err) {
      setError(formatApiError(err, "Failed to reopen this purchase order"));
    } finally {
      setReopenBusy(false);
    }
  }

  const filterChips: { key: StatusFilter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "draft", label: "Draft" },
    { key: "open", label: "Open" },
    { key: "partial", label: "Partial" },
    { key: "closed", label: "Closed" },
    { key: "cancelled", label: "Cancelled" },
  ];

  return (
    <ProcurementPage>
      <PageHeader
        title="Purchase Orders"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading}
              onClick={() => router.push("/procurement/orders/create")}
            >
              <Plus className="mr-1.5 size-3.5" />
              Create purchase order
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading || exportBusy}
              onClick={() => void onExport()}
            >
              <FileSpreadsheet className="mr-1.5 size-3.5 text-[#0369A1]" />
              {exportBusy ? "Exporting…" : "Export to Excel"}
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

      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <ProcurementKpiCard
          label="ALL POs"
          value={String(kpis.total)}
          icon={ShoppingCart}
          href="/procurement/orders"
        />
        <ProcurementKpiCard
          label="PARTIAL PO"
          value={String(kpis.partial)}
          tone="warning"
          icon={PackageOpen}
          href="/procurement/orders?bucket=partial"
        />
        <ProcurementKpiCard
          label="OPEN PO"
          value={String(kpis.open)}
          icon={ShoppingCart}
          href="/procurement/orders?bucket=open"
        />
        <ProcurementKpiCard
          label="CLOSE PO"
          value={String(kpis.closed)}
          tone="success"
          icon={PackageCheck}
          href="/procurement/orders?bucket=close"
        />
      </div>

      <div className="flex flex-wrap gap-1.5">
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            onClick={() => setStatusFilter(chip.key)}
            className={cn(
              "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-200",
              statusFilter === chip.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {error ? <ProcurementErrorBanner>{error}</ProcurementErrorBanner> : null}

      <ProcurementListPanel>
        <div className="flex flex-wrap items-center justify-end gap-3 border-b border-border/80 px-3 py-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="PO number, vendor, customer…"
            className={procurementUi.searchInput}
            aria-label="Search purchase orders"
          />
        </div>
        <div className={procurementUi.tableScroll}>
          <table className={cn(procurementUi.table, "min-w-[1240px] leading-normal")}>
            <thead className={procurementUi.thead}>
              <tr>
                <th className="px-3 py-3.5 font-bold">S.No</th>
                <th className="px-3 py-3.5 font-bold">Company PO number</th>
                <th className="px-3 py-3.5 font-bold">OVF number</th>
                <th className="px-3 py-3.5 font-bold">PO date</th>
                <th className="px-3 py-3.5 font-bold">Vendor</th>
                <th className="px-3 py-3.5 font-bold">Customer</th>
                <th className="px-3 py-3.5 font-bold">Status</th>
                <th className="px-3 py-3.5 text-right font-bold">Amount</th>
                <th className="px-3 py-3.5 text-right font-bold">GST amount</th>
                <th className="px-3 py-3.5 text-right font-bold">Total amount</th>
                {canReopenActor ? <th className="px-3 py-3.5 font-bold">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={canReopenActor ? 11 : 10} className="px-3 py-8 text-center text-muted-foreground">
                    Loading purchase orders…
                  </td>
                </tr>
              ) : null}
              {!loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={canReopenActor ? 11 : 10} className="px-3 py-8 text-center text-muted-foreground">
                    No purchase orders match this filter.
                  </td>
                </tr>
              ) : null}
              {filtered.map((row, index) => {
                const orderHref = `/procurement/orders/${row.id}`;
                const poLabel = row.company_po_number || row.document_number || "-";
                const gstAmount =
                  Number(row.tax_amount) || Number(row.vendor_tax_amount) || 0;
                const totalAmount = Number(row.total_amount) || 0;
                const amountBeforeGst =
                  Number(row.subtotal_amount) ||
                  Math.max(0, totalAmount - gstAmount);
                return (
                  <tr
                    key={row.id}
                    className={cn(
                      "border-b border-border/70 cursor-pointer transition-colors duration-200",
                      "hover:bg-sky-50 active:bg-sky-100/80",
                    )}
                    onClick={() => router.push(orderHref)}
                  >
                    <td className="px-3 py-3.5 tabular-nums text-muted-foreground">{index + 1}</td>
                    <td className="px-3 py-3.5 font-medium tabular-nums">
                      <span className="text-sky-800 underline decoration-sky-700/70 underline-offset-2">
                        {poLabel}
                      </span>
                    </td>
                    <td className="px-3 py-3.5 font-medium tabular-nums text-muted-foreground">
                      {row.ovf_no?.trim() ? (
                        row.ovf_no.trim()
                      ) : purchaseOrderNeedsOvfConnect(row) ? (
                        <button
                          type="button"
                          className="cursor-pointer rounded-md border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs font-semibold text-primary transition-colors duration-200 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={(event) => {
                            event.stopPropagation();
                            setConnectOrder(row);
                          }}
                        >
                          Connect
                        </button>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className={cn(procurementUi.tdNumeric, "py-3.5 text-muted-foreground")}>
                      {row.document_date || "-"}
                    </td>
                    <td className="px-3 py-3.5">
                      {vendors[row.vendor_id]?.label || row.vendor_id.slice(0, 8)}
                    </td>
                    <td className="px-3 py-3.5">
                      {row.customer_name?.trim() || "-"}
                    </td>
                    <td className="px-3 py-3.5">
                      {(() => {
                        const lifecycle = resolvePoLifecycleStatus({
                          status: row.status,
                          scm_approval_stage: row.scm_approval_stage,
                          fulfillment_stage: row.fulfillment_stage,
                          vendor_response_status: row.vendor_response_status,
                          po_sent_to_vendor_at: row.po_sent_to_vendor_at,
                          grn_status: row.grn_status,
                        });
                        return (
                          <Badge
                            variant="outline"
                            className={cn("font-medium", poLifecycleBadgeClass(lifecycle))}
                            title={lifecycle}
                          >
                            {lifecycle}
                          </Badge>
                        );
                      })()}
                    </td>
                    <td className="px-3 py-3.5 text-right tabular-nums">
                      {formatInr(amountBeforeGst)}
                    </td>
                    <td className="px-3 py-3.5 text-right tabular-nums text-muted-foreground">
                      {formatInr(gstAmount)}
                    </td>
                    <td className="px-3 py-3.5 text-right tabular-nums font-medium">
                      {formatInr(totalAmount)}
                    </td>
                    {canReopenActor ? (
                      <td className="px-3 py-3.5">
                        {canReopenScmPo(row, poHasRecordedGrn(row, inventory)) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="cursor-pointer"
                            onClick={(event) => {
                              event.stopPropagation();
                              setReopenRow(row);
                            }}
                          >
                            Reopen
                          </Button>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </ProcurementListPanel>
      <ConfirmDialog
        open={Boolean(reopenRow)}
        title="Reopen this purchase order?"
        confirmLabel={reopenBusy ? "Reopening…" : "Reopen for edit"}
        cancelLabel="Cancel"
        busy={reopenBusy}
        onConfirm={() => void onConfirmReopen()}
        onCancel={() => {
          if (!reopenBusy) setReopenRow(null);
        }}
      >
        <div className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            The PO returns to draft for edit with the same company PO number. After you resubmit,
            it goes to admin (Accept PO) and then Management again. Cancelled POs can be reopened
            the same way. Issued POs can be reopened only until Send PO to vendor.
          </p>
        </div>
      </ConfirmDialog>
      <ConnectPoOvfDialog
        open={Boolean(connectOrder)}
        order={connectOrder}
        onClose={() => setConnectOrder(null)}
        onConnected={(updated) => {
          setRows((current) =>
            current.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)),
          );
        }}
      />
    </ProcurementPage>
  );
}
