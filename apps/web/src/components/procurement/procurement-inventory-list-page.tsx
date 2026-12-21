"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Boxes,
  Coins,
  IndianRupee,
  Package,
  Plus,
  RefreshCw,
  Truck,
  Upload,
  X,
} from "lucide-react";

import { FinanceKpiCard } from "@/components/finance/finance-kpi-card";
import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { ProcurementInventoryCharts } from "@/components/procurement/procurement-inventory-charts";
import { ProcurementInventoryAddStockDialog } from "@/components/procurement/procurement-inventory-add-stock-dialog";
import {
  ProcurementInventoryImportDialog,
  INVENTORY_WITHOUT_PO,
  type InventoryImportDraftRow,
} from "@/components/procurement/procurement-inventory-import-dialog";
import { PageHeader } from "@/components/layout/page-header";
import { ListSearch } from "@/components/shared/list-toolbar";
import { ScrollXWithTopBar } from "@/components/shared/scroll-x-with-top-bar";
import { procurementUi } from "@/components/procurement/procurement-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  formatInr,
  importProcurementInventory,
  listProcurementInventory,
  listPurchaseOrders,
  listVendorOptions,
  peekProcurementInventoryFromCache,
  type ProcOrder,
  type ProcurementInventoryRow,
  type VendorOption,
} from "@/services/procurement-service";
import {
  buildProcurementInventoryStockSummary,
  formatInventoryDateAdded,
  groupGrnStockByProduct,
  groupInventoryStockLedgerRows,
  inventoryProductKey,
  isInventoryLedgerRow,
} from "@/utils/procurement-inventory-report";
import {
  AGING_FILTER_OPTIONS,
  EMPTY_STOCK_FILTERS,
  PAYMENT_DUE_FILTER_OPTIONS,
  countActiveStockFilters,
  distinctStockValues,
  filterStockLedgerRows,
  totalStockFinanceCost,
  type StockFilters,
} from "@/utils/procurement-inventory-filters";
import { InventoryProductDetailDialog } from "@/components/procurement/inventory-product-detail-dialog";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { textTokenMatch } from "@/utils/procurement-search";

export function ProcurementInventoryListPage({
  readOnly = false,
}: {
  /** CRM (and similar) viewers — hide stock mutation actions. */
  readOnly?: boolean;
} = {}) {
  const router = useRouter();
  const { moduleKeys, adminModuleKeys, user } = useAuthUser();
  const canMutateInventory =
    !readOnly &&
    (isErpAdmin(user?.userType) ||
      moduleKeys.includes("procurement") ||
      adminModuleKeys.includes("procurement"));
  const cachedOnMount = peekProcurementInventoryFromCache();
  const [rows, setRows] = useState<ProcurementInventoryRow[]>(() => cachedOnMount ?? []);
  const [vendors, setVendors] = useState<Record<string, VendorOption>>({});
  const [vendorList, setVendorList] = useState<VendorOption[]>([]);
  const [query, setQuery] = useState("");
  const [stockFilters, setStockFilters] = useState<StockFilters>(EMPTY_STOCK_FILTERS);
  const [loading, setLoading] = useState(() => cachedOnMount === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [purchaseOrders, setPurchaseOrders] = useState<ProcOrder[]>([]);
  const [detailProductKey, setDetailProductKey] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    const hadInstantData = peekProcurementInventoryFromCache() !== null;
    if (!hadInstantData) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const inventory = await listProcurementInventory({ force });
      setRows(inventory);
    } catch (err) {
      if (!hadInstantData) {
        setRows([]);
      }
      setError(formatApiError(err, "Failed to load procurement inventory"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }

    // Secondary lookups load one after another, after the table has already painted.
    try {
      const vendorRows = await listVendorOptions();
      setVendorList(vendorRows);
      setVendors(Object.fromEntries(vendorRows.map((v) => [v.id, v])));
    } catch {
      setVendorList([]);
    }
    try {
      setPurchaseOrders(await listPurchaseOrders());
    } catch {
      setPurchaseOrders([]);
    }
  }, []);

  useEffect(() => {
    // Cache-first paint (a full force-invalidate wiped every procurement cache per visit).
    void load(false);
  }, [load]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return rows;
    return rows.filter((row) => {
      const haystacks = [
        row.product_name ?? "",
        row.description ?? "",
        row.item_code ?? "",
        row.vendor_name ?? "",
        row.vendor_invoice_number ?? "",
        row.vendor_invoice_date ?? "",
        row.payment_terms ?? "",
        row.payment_due_date ?? "",
        row.part_no ?? "",
        row.customer_name ?? "",
        row.sales_spoc ?? "",
        row.serial_number ?? "",
        row.grn_number ?? "",
        row.company_po_number ?? "",
        row.source ?? "",
        vendors[row.vendor_id || ""]?.label ?? "",
        row.unit_cost != null ? String(row.unit_cost) : "",
      ];
      return tokens.every((token) =>
        haystacks.some((value) => textTokenMatch(value, token)),
      );
    });
  }, [rows, query, vendors]);

  const reportSource = query.trim() ? filtered : rows;
  const grnStockRows = useMemo(
    () => reportSource.filter(isInventoryLedgerRow),
    [reportSource],
  );
  const vendorLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const [id, vendor] of Object.entries(vendors)) {
      labels[id] = vendor.label;
    }
    return labels;
  }, [vendors]);
  const grnStockByProduct = useMemo(
    () => groupGrnStockByProduct(grnStockRows),
    [grnStockRows],
  );
  const stockLedgerRows = useMemo(
    () => groupInventoryStockLedgerRows(grnStockRows, vendorLabels),
    [grnStockRows, vendorLabels],
  );
  // The table filters narrow the ledger rows; the finance-cost total follows what the table shows.
  const visibleLedgerRows = useMemo(
    () => filterStockLedgerRows(stockLedgerRows, stockFilters),
    [stockLedgerRows, stockFilters],
  );
  const totalFinanceCost = useMemo(
    () => totalStockFinanceCost(visibleLedgerRows),
    [visibleLedgerRows],
  );
  const activeFilterCount = countActiveStockFilters(stockFilters);
  function setFilter(key: keyof StockFilters, value: string) {
    setStockFilters((current) => ({ ...current, [key]: value }));
  }
  const vendorFilterOptions = useMemo(
    () => distinctStockValues(stockLedgerRows, (row) => row.vendorName),
    [stockLedgerRows],
  );
  const customerFilterOptions = useMemo(
    () => distinctStockValues(stockLedgerRows, (row) => row.customerName),
    [stockLedgerRows],
  );
  const spocFilterOptions = useMemo(
    () => distinctStockValues(stockLedgerRows, (row) => row.salesSpoc),
    [stockLedgerRows],
  );
  const termsFilterOptions = useMemo(
    () => distinctStockValues(stockLedgerRows, (row) => row.paymentTerms),
    [stockLedgerRows],
  );
  const detailProduct = useMemo(
    () => grnStockByProduct.find((row) => row.productKey === detailProductKey) ?? null,
    [grnStockByProduct, detailProductKey],
  );
  const stockSummary = useMemo(
    () => buildProcurementInventoryStockSummary(grnStockRows, { vendorLabels }),
    [grnStockRows, vendorLabels],
  );
  const itemCodeByProduct = useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of rows) {
      const key = inventoryProductKey(row.product_name);
      const code = (row.item_code || "").trim();
      if (key && code && !map[key]) map[key] = code;
    }
    return map;
  }, [rows]);

  async function onConfirmImport(draft: InventoryImportDraftRow[]) {
    setImportBusy(true);
    setImportError(null);
    setImportProgress(`Saving 0 / ${draft.length.toLocaleString()}…`);
    try {
      await importProcurementInventory(
        draft.map((row) => ({
          product_name: row.product,
          serial_number: row.serial,
          description: row.description ?? row.product,
          order_id: row.orderId === INVENTORY_WITHOUT_PO ? null : row.orderId,
          vendor_name: row.vendor_name ?? null,
          vendor_invoice_number: row.vendor_invoice_number ?? null,
          vendor_invoice_date: row.vendor_invoice_date ?? null,
          part_no: row.part_no ?? null,
          unit_cost: row.unit_cost ?? null,
          customer_name: row.customer_name ?? null,
          sales_spoc: row.sales_spoc ?? null,
          payment_terms: row.payment_terms ?? null,
          payment_due_date: row.payment_due_date ?? null,
          received_on: row.received_on ?? row.vendor_invoice_date ?? null,
        })),
        {
          onProgress: (done, total) => {
            setImportProgress(`Saving ${done.toLocaleString()} / ${total.toLocaleString()}…`);
          },
        },
      );
      setImportOpen(false);
      setImportProgress(null);
      await load(true);
    } catch (err) {
      setImportError(formatApiError(err, "Failed to save imported inventory"));
    } finally {
      setImportBusy(false);
      setImportProgress(null);
    }
  }

  async function onConfirmAddStock(
    lines: Array<{
      product_name: string;
      description: string | null;
      serial_number: string;
      order_id: string | null;
      warranty_valid_till: string | null;
      vendor_name?: string | null;
      vendor_invoice_number?: string | null;
      vendor_invoice_date?: string | null;
      part_no?: string | null;
      unit_cost?: number | null;
      customer_name?: string | null;
      sales_spoc?: string | null;
      payment_terms?: string | null;
      payment_due_date?: string | null;
      received_on?: string | null;
    }>,
  ) {
    setAddBusy(true);
    setAddError(null);
    try {
      await importProcurementInventory(lines);
      setAddOpen(false);
      await load(true);
    } catch (err) {
      setAddError(formatApiError(err, "Failed to add stock"));
    } finally {
      setAddBusy(false);
    }
  }

  return (
    <div className={procurementUi.page}>
      <PageHeader
        title="Inventory"
        actions={
          <div className="flex flex-wrap gap-2">
            {canMutateInventory ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  className="cursor-pointer transition-colors duration-200"
                  disabled={loading}
                  onClick={() => {
                    setAddError(null);
                    setAddOpen(true);
                  }}
                >
                  <Plus className="mr-1.5 size-3.5" />
                  Add stock
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer transition-colors duration-200"
                  disabled={loading}
                  onClick={() => {
                    setImportError(null);
                    setImportOpen(true);
                  }}
                >
                  <Upload className="mr-1.5 size-3.5" />
                  Import Excel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer transition-colors duration-200"
                  disabled={loading}
                  onClick={() =>
                    router.push("/procurement/delivery-challan/new?from=inventory")
                  }
                >
                  <Truck className="mr-1.5 size-3.5" />
                  Delivery challan
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading || refreshing}
              onClick={() => void load(true)}
            >
              <RefreshCw
                className={cn("mr-1.5 size-3.5", (loading || refreshing) && "animate-spin")}
              />
              Refresh
            </Button>
          </div>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {detailError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {detailError}
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="h-[118px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
            <div className="h-[118px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
            <div className="h-[118px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
            <div className="h-[118px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="h-[240px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
            <div className="h-[240px] animate-pulse rounded-md border border-border/60 bg-muted/20" />
          </div>
          <div className="h-32 animate-pulse rounded-md border border-border/60 bg-muted/20" />
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <FinanceKpiCard
              label="Units in stock"
              value={String(stockSummary.totalUnits)}
              icon={Boxes}
            />
            <FinanceKpiCard
              label="OEM name"
              value={String(stockSummary.productCount)}
              icon={Package}
            />
            <FinanceKpiCard
              label="Stock value"
              value={formatInr(stockSummary.totalStockValue)}
              icon={IndianRupee}
            />
            <FinanceKpiCard
              label="Total finance cost"
              value={formatInr(totalFinanceCost)}
              hint="Sum of the Finance Cost column"
              icon={Coins}
            />
          </div>

          <ProcurementInventoryCharts summary={stockSummary} />

          <div className={procurementUi.sectionCard}>
            <div className="mb-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className={cn(procurementUi.sectionTitle, "mb-0")}>Stock by product</p>
              <ListSearch
                value={query}
                onChange={setQuery}
                placeholder="Search item code, product, vendor, invoice, serial…"
                aria-label="Search inventory stock"
                className="w-full sm:max-w-sm"
              />
            </div>
            {stockLedgerRows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {query.trim()
                  ? "No stock matches your search."
                  : canMutateInventory
                    ? "No stock on hand. Add stock manually, import Excel, or receive on a GRN without billing the full vendor-invoice quantity."
                    : "No stock on hand."}
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <FinanceField label="Vendor">
                      <FinanceSelect
                        value={stockFilters.vendor}
                        onChange={(e) => setFilter("vendor", e.target.value)}
                      >
                        <option value="">All vendors</option>
                        {vendorFilterOptions.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Customer">
                      <FinanceSelect
                        value={stockFilters.customer}
                        onChange={(e) => setFilter("customer", e.target.value)}
                      >
                        <option value="">All customers</option>
                        {customerFilterOptions.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Sales SPOC">
                      <FinanceSelect
                        value={stockFilters.salesSpoc}
                        onChange={(e) => setFilter("salesSpoc", e.target.value)}
                      >
                        <option value="">All sales SPOCs</option>
                        {spocFilterOptions.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Payment terms">
                      <FinanceSelect
                        value={stockFilters.paymentTerms}
                        onChange={(e) => setFilter("paymentTerms", e.target.value)}
                      >
                        <option value="">All payment terms</option>
                        {termsFilterOptions.map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Aging">
                      <FinanceSelect
                        value={stockFilters.aging}
                        onChange={(e) => setFilter("aging", e.target.value)}
                      >
                        <option value="">Any aging</option>
                        {AGING_FILTER_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Payment due">
                      <FinanceSelect
                        value={stockFilters.paymentDue}
                        onChange={(e) => setFilter("paymentDue", e.target.value)}
                      >
                        <option value="">Any due date</option>
                        {PAYMENT_DUE_FILTER_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </FinanceSelect>
                    </FinanceField>
                    <FinanceField label="Invoice date from">
                      <Input
                        type="date"
                        value={stockFilters.invoiceFrom}
                        max={stockFilters.invoiceTo || undefined}
                        onChange={(e) => setFilter("invoiceFrom", e.target.value)}
                        className="h-8 cursor-pointer"
                      />
                    </FinanceField>
                    <FinanceField label="Invoice date to">
                      <Input
                        type="date"
                        value={stockFilters.invoiceTo}
                        min={stockFilters.invoiceFrom || undefined}
                        onChange={(e) => setFilter("invoiceTo", e.target.value)}
                        className="h-8 cursor-pointer"
                      />
                    </FinanceField>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      Showing {visibleLedgerRows.length.toLocaleString("en-IN")} of{" "}
                      {stockLedgerRows.length.toLocaleString("en-IN")} rows
                    </span>
                    {activeFilterCount > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 cursor-pointer gap-1 px-2 text-xs transition-colors duration-200"
                        onClick={() => setStockFilters(EMPTY_STOCK_FILTERS)}
                      >
                        <X className="size-3.5" aria-hidden />
                        Clear filters ({activeFilterCount})
                      </Button>
                    ) : null}
                  </div>
                </div>
                {visibleLedgerRows.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border/70 px-3 py-8 text-center text-sm text-muted-foreground">
                    No stock matches the selected filters.
                  </p>
                ) : (
              <div className={cn(procurementUi.tableShell, "overflow-clip")}>
                <ScrollXWithTopBar scrollClassName={procurementUi.tableScroll}>
                  <table
                    className={cn(
                      procurementUi.table,
                      "w-full min-w-[2140px] table-fixed border-separate border-spacing-0",
                    )}
                  >
                    <colgroup>
                      <col className="w-[110px]" />
                      <col className="w-[220px]" />
                      <col className="w-[150px]" />
                      <col className="w-[120px]" />
                      <col className="w-[110px]" />
                      <col className="w-[110px]" />
                      <col className="w-[80px]" />
                      <col className="w-[80px]" />
                      <col className="w-[110px]" />
                      <col className="w-[110px]" />
                      <col className="w-[120px]" />
                      <col className="w-[80px]" />
                      <col className="w-[130px]" />
                      <col className="w-[170px]" />
                      <col className="w-[130px]" />
                      <col className="w-[130px]" />
                      <col className="w-[120px]" />
                    </colgroup>
                    <thead className={procurementUi.thead}>
                      <tr>
                        <th className={cn(procurementUi.th, "px-3")}>Item Code</th>
                        <th className={cn(procurementUi.th, "px-3")}>Item Description</th>
                        <th className={cn(procurementUi.th, "px-3")}>Vendor Name</th>
                        <th className={cn(procurementUi.th, "px-3")}>Invoice No.</th>
                        <th className={cn(procurementUi.th, "px-3")}>Invoice Date</th>
                        <th className={cn(procurementUi.th, "px-3")}>Part No.</th>
                        <th className={cn(procurementUi.th, "px-3 text-right")} title="Quantity still in inventory">
                          Qty IN
                        </th>
                        <th className={cn(procurementUi.th, "px-3 text-right")} title="Quantity taken out of inventory">
                          Qty OUT
                        </th>
                        <th className={cn(procurementUi.th, "px-3 text-right")}>Unit Price</th>
                        <th
                          className={cn(procurementUi.th, "px-3 text-right")}
                          title="Unit price of quantity taken out"
                        >
                          Out Price
                        </th>
                        <th className={cn(procurementUi.th, "px-3 text-right")}>Amount</th>
                        <th className={cn(procurementUi.th, "px-3 text-right")}>Aging</th>
                        <th
                          className={cn(procurementUi.th, "px-3 text-right")}
                          title="Amount x 10% x Aging days / 365"
                        >
                          Finance Cost
                        </th>
                        <th className={cn(procurementUi.th, "px-3")}>Customer Name</th>
                        <th className={cn(procurementUi.th, "px-3")}>Sales SPOC</th>
                        <th className={cn(procurementUi.th, "px-3")}>Payment Terms</th>
                        <th className={cn(procurementUi.th, "px-3")}>Payment Due Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleLedgerRows.map((line) => (
                        <tr
                          key={line.rowKey}
                          className={cn(
                            procurementUi.tr,
                            line.warrantyExpired &&
                            "bg-destructive/5 hover:bg-destructive/10",
                          )}
                        >
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 font-mono text-xs tabular-nums",
                            )}
                            title={line.itemCode}
                          >
                            {line.itemCode}
                          </td>
                          <td className={cn(procurementUi.td, "px-3")}>
                            <button
                              type="button"
                              className={cn(
                                "cursor-pointer text-left font-medium transition-colors duration-200 hover:underline",
                                line.warrantyExpired
                                  ? "text-destructive hover:text-destructive"
                                  : "text-foreground hover:text-[#0369A1]",
                              )}
                              onClick={() => {
                                setDetailError(null);
                                setDetailProductKey(line.productKey);
                              }}
                            >
                              <span className="line-clamp-2">{line.itemDescription}</span>
                            </button>
                          </td>
                          <td className={cn(procurementUi.td, "px-3")} title={line.vendorName}>
                            <span className="line-clamp-2">{line.vendorName}</span>
                          </td>
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 font-mono text-xs tabular-nums",
                            )}
                            title={line.invoiceNumber}
                          >
                            <span className="line-clamp-2 break-all">
                              {line.invoiceNumber}
                            </span>
                          </td>
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 whitespace-nowrap text-xs text-muted-foreground",
                            )}
                          >
                            {formatInventoryDateAdded(line.invoiceDate)}
                          </td>
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 font-mono text-xs text-muted-foreground",
                            )}
                            title={line.partNo}
                          >
                            <span className="line-clamp-2 break-all">{line.partNo}</span>
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                              line.stockQty < 0 ? "text-destructive" : "text-foreground",
                            )}
                          >
                            {line.stockQty.toLocaleString("en-IN")}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                              line.qtyOut > 0 ? "text-foreground" : "text-muted-foreground",
                            )}
                          >
                            {line.qtyOut.toLocaleString("en-IN")}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                            )}
                          >
                            {formatInr(line.unitPrice)}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                              line.outUnitPrice != null ? "text-foreground" : "text-muted-foreground",
                            )}
                          >
                            {line.outUnitPrice == null ? "-" : formatInr(line.outUnitPrice)}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums font-medium",
                            )}
                          >
                            {formatInr(line.amount)}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                              (line.ageingDays ?? 0) >= 90
                                ? "text-destructive"
                                : "text-muted-foreground",
                            )}
                          >
                            {line.ageingDays == null
                              ? "-"
                              : line.ageingDays.toLocaleString("en-IN")}
                          </td>
                          <td
                            className={cn(
                              procurementUi.tdNumeric,
                              "px-3 text-right font-mono tabular-nums",
                              (line.financeCost ?? 0) > 0
                                ? "text-foreground"
                                : "text-muted-foreground",
                            )}
                            title="Amount x 10% x Aging days / 365"
                          >
                            {line.financeCost == null ? "-" : formatInr(line.financeCost)}
                          </td>
                          <td
                            className={cn(procurementUi.td, "px-3")}
                            title={line.customerName}
                          >
                            <span className="line-clamp-2">{line.customerName}</span>
                          </td>
                          <td
                            className={cn(procurementUi.td, "px-3")}
                            title={line.salesSpoc}
                          >
                            <span className="line-clamp-2">{line.salesSpoc}</span>
                          </td>
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 text-xs text-muted-foreground",
                            )}
                            title={line.paymentTerms}
                          >
                            <span className="line-clamp-2">{line.paymentTerms}</span>
                          </td>
                          <td
                            className={cn(
                              procurementUi.td,
                              "px-3 whitespace-nowrap text-xs text-muted-foreground",
                            )}
                          >
                            {formatInventoryDateAdded(line.paymentDueDate)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollXWithTopBar>
              </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <InventoryProductDetailDialog
        open={Boolean(detailProductKey && detailProduct)}
        product={detailProduct}
        onClose={() => setDetailProductKey(null)}
        onRefresh={() => void load(true)}
        onError={setDetailError}
      />

      {canMutateInventory ? (
        <>
          <ProcurementInventoryAddStockDialog
            open={addOpen}
            busy={addBusy}
            error={addError}
            itemCodeByProduct={itemCodeByProduct}
            onClose={() => {
              if (!addBusy) setAddOpen(false);
            }}
            onConfirm={(lines) => void onConfirmAddStock(lines)}
          />

          <ProcurementInventoryImportDialog
            open={importOpen}
            purchaseOrders={purchaseOrders}
            busy={importBusy}
            error={importError}
            progressLabel={importProgress}
            onClose={() => {
              if (!importBusy) setImportOpen(false);
            }}
            onConfirm={(draft) => void onConfirmImport(draft)}
          />
        </>
      ) : null}

    </div>
  );
}
