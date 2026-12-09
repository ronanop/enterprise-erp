"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  HandCoins,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Timer,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  AmountCell,
  OBLIGATION_STATUS_LABEL,
  ObligationStatusBadge,
  OutstandingCell,
  SettledCell,
  TdsCell,
  formatDaysBalance,
  formatInrCompact,
  formatObligationDate,
  termsLabel,
} from "@/components/finance/obligations/obligations-format";
import { ObligationsImportDialog } from "@/components/finance/obligations/obligations-import-dialog";
import { SettlementDialog } from "@/components/finance/obligations/settlement-dialog";
import { SettlementHistoryDialog } from "@/components/finance/obligations/settlement-history";
import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/shared/data-table";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage } from "@/components/shared/workspace-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatApiError } from "@/services/api-client";
import {
  listObligations,
  listPayables,
  listReceivables,
  resetObligations,
  type ObligationKind,
  type ObligationRow,
  type ObligationStatus,
} from "@/services/obligations-service";

/** settled = fully paid/received; open = still outstanding (pending or partial). */
export type SettlementFilter = "all" | "settled" | "open";

function parseSettlementFilter(raw: string | null): SettlementFilter {
  if (raw === "settled" || raw === "open") return raw;
  return "all";
}

function matchesSettlement(row: ObligationRow, filter: SettlementFilter): boolean {
  if (filter === "all") return true;
  if (filter === "settled") return row.settlement_status === "settled";
  return row.settlement_status !== "settled";
}

function matchesParty(row: ObligationRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (row.party_name || "").toLowerCase().includes(needle);
}

/** Excel-facing short codes only: CDT / CDTMH / CTT. */
function normalizeEntityCode(row: Pick<ObligationRow, "company_entity" | "entity_code">): string {
  const raw = (row.company_entity || row.entity_code || "").trim().toUpperCase();
  if (!raw) return "";
  if (raw === "CT" || raw === "CACHE TECHNOLOGIES" || raw === "CACHE TECHNOLOGY") {
    return "CTT";
  }
  if (raw === "CMT" || raw.includes("MAHARASHTRA") || raw.includes("MUMBAI")) {
    return "CDTMH";
  }
  if (raw === "CDT" || raw.includes("DIGITECH")) return "CDT";
  if (raw === "CTT" || raw === "CDTMH") return raw;
  return raw;
}

function sumBase(
  rows: ObligationRow[],
  pick: (row: ObligationRow) => number | null | undefined,
): number {
  return rows.reduce((total, row) => total + (pick(row) ?? 0), 0);
}

/** Status-bucket totals for AR/AP KPI strips (optionally scoped to one party). */
function statusBucketTotals(
  rows: ObligationRow[],
  settledStatus: "received" | "paid",
) {
  const settled = rows.filter((row) => row.status === settledStatus);
  const followingDue = rows.filter((row) => row.status === "upcoming");
  const notYetDue = rows.filter((row) => row.status === "due_soon");
  const overdue = rows.filter((row) => row.status === "overdue");
  return {
    settled: sumBase(settled, (row) => row.settled_amount_base),
    settledCount: settled.length,
    followingDue: sumBase(followingDue, (row) => row.outstanding_amount_base),
    followingDueCount: followingDue.length,
    notYetDue: sumBase(notYetDue, (row) => row.outstanding_amount_base),
    notYetDueCount: notYetDue.length,
    overdue: sumBase(overdue, (row) => row.outstanding_amount_base),
    overdueCount: overdue.length,
  };
}

type EntityFilter = "all" | string;

const ENTITY_CARD_ORDER = ["CDT", "CTT", "CDTMH"] as const;

function entityBucketTotals(rows: ObligationRow[]) {
  const totals: Record<string, { count: number; outstanding: number }> = {};
  for (const row of rows) {
    const code = normalizeEntityCode(row);
    if (!code) continue;
    const bucket = totals[code] ?? { count: 0, outstanding: 0 };
    bucket.count += 1;
    bucket.outstanding += row.outstanding_amount_base ?? 0;
    totals[code] = bucket;
  }
  return totals;
}

function entityFilterOptions(rows: ObligationRow[]): string[] {
  const present = new Set(
    rows.map((row) => normalizeEntityCode(row)).filter(Boolean),
  );
  const ordered = ENTITY_CARD_ORDER.filter((code) => present.has(code));
  const extras = [...present].filter((code) => !ENTITY_CARD_ORDER.includes(code as typeof ENTITY_CARD_ORDER[number])).sort();
  return [...ordered, ...extras];
}

export type ObligationsView = "receivable" | "payable" | "all";

const VIEW_COPY: Record<
  ObligationsView,
  { title: string; description: string; searchPlaceholder: string; emptyTitle: string; emptyHint: string }
> = {
  receivable: {
    title: "Accounts Receivable",
    description:
      "Customer invoices from Invoice Generation. Due date is the invoice date plus the customer's payment terms.",
    searchPlaceholder: "Search customer, invoice, PO, sales employee...",
    emptyTitle: "No receivables yet",
    emptyHint:
      "An item appears here as soon as Accounts completes Invoice Generation for a Billing GRN.",
  },
  payable: {
    title: "Accounts Payable",
    description:
      "Purchase orders that have a GRN. Due date is the GRN date plus the PO's payment terms.",
    searchPlaceholder: "Search vendor, invoice, PO, sales employee...",
    emptyTitle: "No payables yet",
    emptyHint: "A purchase order appears here as soon as a GRN is recorded against it.",
  },
  all: {
    title: "Payables & Receivables",
    description: "Every open payable and receivable in one list, most urgent first.",
    searchPlaceholder: "Search PO, document, party...",
    emptyTitle: "Nothing to show yet",
    emptyHint: "Records appear after a GRN is recorded or an invoice is generated.",
  },
};

const AR_STATUS_FILTERS: readonly (ObligationStatus | "all")[] = [
  "all",
  "received",
  "upcoming",
  "due_soon",
  "overdue",
];

const AP_STATUS_FILTERS: readonly (ObligationStatus | "all")[] = [
  "all",
  "paid",
  "upcoming",
  "due_soon",
  "overdue",
];

const FETCHERS: Record<ObligationsView, () => Promise<ObligationRow[]>> = {
  receivable: listReceivables,
  payable: listPayables,
  all: listObligations,
};

function KindBadge({ kind }: { kind: ObligationKind }) {
  return kind === "payable" ? (
    <Badge variant="outline" className="gap-1 font-medium">
      <Receipt className="size-3" aria-hidden />
      Payable
    </Badge>
  ) : (
    <Badge variant="success" className="gap-1 font-medium">
      <HandCoins className="size-3" aria-hidden />
      Receivable
    </Badge>
  );
}

type RowActions = {
  onSettle: (row: ObligationRow) => void;
  onHistory: (row: ObligationRow) => void;
};

function buildColumns(view: ObligationsView, actions: RowActions): DataTableColumn<ObligationRow>[] {
  const kind: DataTableColumn<ObligationRow> = {
    key: "kind",
    searchable: false,
    header: "Type",
    cell: (row) => <KindBadge kind={row.kind} />,
    sortValue: (row) => row.kind,
  };
  const party: DataTableColumn<ObligationRow> = {
    key: "party",
    header: view === "payable" ? "Vendor name" : view === "receivable" ? "Customer name" : "Party",
    cell: (row) => row.party_name,
    sortValue: (row) => row.party_name,
  };
  const salesEmployee: DataTableColumn<ObligationRow> = {
    key: "sales_employee",
    header: "Sales employee",
    cell: (row) => row.sales_employee_name || "-",
    searchValue: (row) => row.sales_employee_name ?? "",
    sortValue: (row) => row.sales_employee_name,
  };
  const invoiceNumber: DataTableColumn<ObligationRow> = {
    key: "invoice_number",
    header: "Invoice number",
    cell: (row) =>
      view === "payable" ? row.secondary_reference || "-" : row.document_number || "-",
    sortValue: (row) => (view === "payable" ? row.secondary_reference : row.document_number),
    searchValue: (row) =>
      view === "payable" ? (row.secondary_reference ?? "") : row.document_number,
  };
  const invoiceDate: DataTableColumn<ObligationRow> = {
    key: "invoice_date",
    searchable: false,
    header: "Invoice date",
    cell: (row) => formatObligationDate(row.invoice_date),
    sortValue: (row) => row.invoice_date,
  };
  const terms: DataTableColumn<ObligationRow> = {
    key: "terms",
    searchable: false,
    header: "Payment terms",
    cell: (row) => termsLabel(row),
    sortValue: (row) => row.terms_days,
  };
  const due: DataTableColumn<ObligationRow> = {
    key: "due_date",
    searchable: false,
    header: "Due date",
    cell: (row) => <span className="font-medium">{formatObligationDate(row.due_date)}</span>,
    sortValue: (row) => row.due_date,
  };
  const status: DataTableColumn<ObligationRow> = {
    key: "status",
    header: "Status",
    cell: (row) => <ObligationStatusBadge row={row} />,
    sortValue: (row) => row.status,
    searchValue: (row) => OBLIGATION_STATUS_LABEL[row.status],
  };
  const days: DataTableColumn<ObligationRow> = {
    key: "days",
    searchable: false,
    header: "OD days",
    align: "right",
    cell: (row) => (
      <span
        className={
          row.days_to_due == null
            ? "text-muted-foreground tabular-nums"
            : row.days_to_due < 0
              ? "font-medium tabular-nums text-destructive"
              : "tabular-nums"
        }
      >
        {formatDaysBalance(row.days_to_due)}
      </span>
    ),
    sortValue: (row) => row.days_to_due,
  };
  const amount: DataTableColumn<ObligationRow> = {
    key: "amount",
    searchable: false,
    header: "Invoice amount",
    align: "right",
    cell: (row) => <AmountCell row={row} />,
    sortValue: (row) => row.amount_base,
  };
  const settled: DataTableColumn<ObligationRow> = {
    key: "settled_amount",
    searchable: false,
    header: view === "payable" ? "Paid amount" : view === "receivable" ? "Received" : "Settled",
    align: "right",
    cell: (row) => <SettledCell row={row} />,
    sortValue: (row) => row.settled_amount_base,
  };
  const tds: DataTableColumn<ObligationRow> = {
    key: "tds",
    searchable: false,
    header: "TDS",
    align: "right",
    cell: (row) => <TdsCell row={row} />,
    sortValue: (row) => row.tds_amount ?? 0,
  };
  const pending: DataTableColumn<ObligationRow> = {
    key: "pending",
    searchable: false,
    header: "Pending",
    align: "right",
    cell: (row) => <OutstandingCell row={row} />,
    sortValue: (row) => row.outstanding_amount_base,
  };
  const customerPo: DataTableColumn<ObligationRow> = {
    key: "customer_po",
    header: "Customer PO number",
    cell: (row) => <span className="font-medium">{row.po_number || "-"}</span>,
    sortValue: (row) => row.po_number,
  };
  const companyPo: DataTableColumn<ObligationRow> = {
    key: "company_po",
    header: "Company PO number",
    // Never fall back to customer PO — blank stays blank.
    cell: (row) => row.company_po_number?.trim() || "-",
    searchValue: (row) => row.company_po_number ?? "",
    sortValue: (row) => row.company_po_number,
  };
  const companyEntity: DataTableColumn<ObligationRow> = {
    key: "company_entity",
    header: "Company entity",
    // Short Excel codes only: CDT / CDTMH / CTT (never the full legal name).
    cell: (row) => normalizeEntityCode(row) || "-",
    searchValue: (row) => normalizeEntityCode(row),
    sortValue: (row) => normalizeEntityCode(row),
  };
  const deliveredOn: DataTableColumn<ObligationRow> = {
    key: "delivered_on",
    searchable: false,
    header: "Delivered on",
    cell: (row) => formatObligationDate(row.delivered_on),
    sortValue: (row) => row.delivered_on,
  };
  const action: DataTableColumn<ObligationRow> = {
    key: "actions",
    header: "Documents",
    align: "right",
    cell: (row) => {
      const proofs = (row.proof_document_names ?? []).filter(Boolean);
      const banks = (row.bank_codes ?? []).filter(Boolean);
      const hasProofs = proofs.length > 0 || row.settlement_count > 0;
      return (
        <div className="flex flex-col items-end gap-1.5">
          {hasProofs ? (
            <button
              type="button"
              className="max-w-[14rem] cursor-pointer rounded-md px-1.5 py-1 text-right transition-colors duration-150 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title="Open proof documents"
              aria-label={`Proof documents for ${row.po_number}`}
              onClick={() => actions.onHistory(row)}
            >
              {proofs.length > 0 ? (
                <span className="block space-y-0.5">
                  {proofs.slice(0, 2).map((name) => (
                    <span
                      key={name}
                      className="flex items-center justify-end gap-1 text-xs font-medium text-foreground"
                    >
                      <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="truncate">{name}</span>
                    </span>
                  ))}
                  {proofs.length > 2 ? (
                    <span className="block text-[11px] text-muted-foreground">
                      +{proofs.length - 2} more
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
                  <FileText className="size-3.5" aria-hidden />
                  {row.settlement_count} proof{row.settlement_count === 1 ? "" : "s"}
                </span>
              )}
              {banks.length > 0 ? (
                <span className="mt-0.5 block text-[11px] tabular-nums text-muted-foreground">
                  Bank: {banks.join(", ")}
                </span>
              ) : (
                <span className="mt-0.5 block text-[11px] text-muted-foreground">Bank: —</span>
              )}
            </button>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          )}
          {row.settlement_status !== "settled" ? (
            <Button
              type="button"
              size="sm"
              variant={row.kind === "payable" ? "outline" : "default"}
              className="h-7 cursor-pointer gap-1 px-2.5 text-xs transition-colors duration-150"
              aria-label={`${row.kind === "payable" ? "Mark paid" : "Mark received"}: ${row.po_number}`}
              onClick={() => actions.onSettle(row)}
            >
              <BadgeCheck className="size-3.5" aria-hidden />
              {row.kind === "payable" ? "Paid" : "Received"}
            </Button>
          ) : null}
        </div>
      );
    },
    searchValue: (row) =>
      [...(row.proof_document_names ?? []), ...(row.bank_codes ?? [])].join(" "),
    sortValue: (row) => row.proof_document_names?.[0] ?? row.bank_codes?.[0] ?? "",
  };

  if (view === "receivable") {
    return [
      party,
      salesEmployee,
      invoiceNumber,
      invoiceDate,
      terms,
      due,
      days,
      status,
      amount,
      settled,
      tds,
      pending,
      customerPo,
      companyPo,
      companyEntity,
      deliveredOn,
      action,
    ];
  }
  if (view === "payable") {
    return [
      party,
      companyEntity,
      salesEmployee,
      invoiceNumber,
      invoiceDate,
      amount,
      terms,
      due,
      days,
      status,
      settled,
      tds,
      pending,
      companyPo,
      action,
    ];
  }
  return [kind, party, salesEmployee, invoiceNumber, due, days, status, amount, settled, tds, pending, action];
}

export function ObligationsPage({ view }: { view: ObligationsView }) {
  const copy = VIEW_COPY[view];
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<ObligationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ObligationStatus | "all">("all");
  const [kindFilter, setKindFilter] = useState<ObligationKind | "all">("all");
  const [entityFilter, setEntityFilter] = useState<EntityFilter>("all");
  const [settlementFilter, setSettlementFilter] = useState<SettlementFilter>(() =>
    parseSettlementFilter(searchParams.get("settlement")),
  );
  const [settleRow, setSettleRow] = useState<ObligationRow | null>(null);
  const [historyRow, setHistoryRow] = useState<ObligationRow | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [customerQuery, setCustomerQuery] = useState("");
  const [vendorQuery, setVendorQuery] = useState("");

  useEffect(() => {
    setSettlementFilter(parseSettlementFilter(searchParams.get("settlement")));
  }, [searchParams]);

  function applySettlementFilter(next: SettlementFilter) {
    setSettlementFilter(next);
    setStatusFilter("all");
    const params = new URLSearchParams(searchParams.toString());
    if (next === "all") params.delete("settlement");
    else params.set("settlement", next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        setRows(await FETCHERS[view]());
        setError(null);
        setLoading(false);
        return;
      } catch (err) {
        const message = formatApiError(err, "Could not load records");
        const transient =
          /server error|try again|gateway|timeout|cannot reach|failed to fetch|network/i.test(
            message,
          );
        if (!transient || attempt === maxAttempts) {
          setError(
            transient
              ? "Could not load this list. The API may still be starting — click Retry."
              : message,
          );
          setLoading(false);
          return;
        }
        await new Promise((resolve) => {
          window.setTimeout(resolve, 400 * attempt);
        });
      }
    }
    setLoading(false);
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const customerNames = useMemo(() => {
    if (view !== "receivable") return [];
    const names = new Set<string>();
    for (const row of rows) {
      const name = (row.party_name || "").trim();
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [rows, view]);

  const vendorNames = useMemo(() => {
    if (view !== "payable") return [];
    const names = new Set<string>();
    for (const row of rows) {
      const name = (row.party_name || "").trim();
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [rows, view]);

  const customerScopedRows = useMemo(() => {
    if (view !== "receivable") return rows;
    return rows.filter((row) => matchesParty(row, customerQuery));
  }, [customerQuery, rows, view]);

  const vendorScopedRows = useMemo(() => {
    if (view !== "payable") return rows;
    return rows.filter((row) => matchesParty(row, vendorQuery));
  }, [rows, vendorQuery, view]);

  const arTotals = useMemo(
    () => (view === "receivable" ? statusBucketTotals(customerScopedRows, "received") : null),
    [customerScopedRows, view],
  );

  const apTotals = useMemo(
    () => (view === "payable" ? statusBucketTotals(vendorScopedRows, "paid") : null),
    [vendorScopedRows, view],
  );

  const apEntityTotals = useMemo(
    () => (view === "payable" ? entityBucketTotals(vendorScopedRows) : null),
    [vendorScopedRows, view],
  );

  const apEntityOptions = useMemo(
    () => (view === "payable" ? entityFilterOptions(vendorScopedRows) : []),
    [vendorScopedRows, view],
  );

  const visibleRows = useMemo(() => {
    // AR/AP pages filter by status chips (+ vendor/entity on AP); settlement URL
    // params still apply on the combined view (and legacy dashboard deep-links).
    const settlement = view === "all" ? settlementFilter : "all";
    const scoped =
      view === "receivable"
        ? customerScopedRows
        : view === "payable"
          ? vendorScopedRows
          : rows;
    return scoped.filter(
      (row) =>
        matchesSettlement(row, settlement) &&
        (statusFilter === "all" || row.status === statusFilter) &&
        (kindFilter === "all" || row.kind === kindFilter) &&
        (entityFilter === "all" || normalizeEntityCode(row) === entityFilter),
    );
  }, [
    customerScopedRows,
    entityFilter,
    kindFilter,
    rows,
    settlementFilter,
    statusFilter,
    vendorScopedRows,
    view,
  ]);

  const columns = useMemo(
    () => buildColumns(view, { onSettle: setSettleRow, onHistory: setHistoryRow }),
    [view],
  );

  function onRecorded(updated: ObligationRow) {
    setRows((current) =>
      current.map((row) => (row.id === updated.id && row.kind === updated.kind ? updated : row)),
    );
  }

  async function runReset() {
    if (view !== "receivable" && view !== "payable") return;
    setResetBusy(true);
    setResetError(null);
    try {
      await resetObligations(view);
      setRows([]);
      setSettleRow(null);
      setHistoryRow(null);
      setResetOpen(false);
      await load();
    } catch (err) {
      setResetError(formatApiError(err, "Could not reset data"));
    } finally {
      setResetBusy(false);
    }
  }

  // Receivable / payable: only the five status chips (All + four due buckets).
  // Combined "all" view keeps settlement chips for open vs settled.
  const settlementChips: Array<{ value: SettlementFilter; label: string }> =
    view === "all"
      ? [
          { value: "all", label: "All" },
          { value: "open", label: "Open" },
          { value: "settled", label: "Settled" },
        ]
      : [];

  const statusFilters = view === "payable" ? AP_STATUS_FILTERS : AR_STATUS_FILTERS;

  return (
    <WorkspacePage>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {view === "receivable" || view === "payable" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer gap-1.5 transition-colors duration-150"
                  onClick={() => setImportOpen(true)}
                  disabled={loading || resetBusy}
                >
                  <FileSpreadsheet className="size-3.5" aria-hidden />
                  Import Excel
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer gap-1.5 text-destructive transition-colors duration-150 hover:text-destructive"
                  onClick={() => {
                    setResetError(null);
                    setResetOpen(true);
                  }}
                  disabled={loading || resetBusy}
                >
                  <RotateCcw className="size-3.5" aria-hidden />
                  Reset data
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer gap-1.5 transition-colors duration-150"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw
                className={loading ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"}
                aria-hidden
              />
              Refresh
            </Button>
          </div>
        }
      />

      {view === "payable" && apTotals ? (
        <section className="space-y-3" aria-label="Payable totals by status">
          <div className="flex flex-col gap-2 sm:max-w-md">
            <Label htmlFor="ap-vendor-filter" className="text-xs font-medium text-muted-foreground">
              Vendor name
            </Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                id="ap-vendor-filter"
                list="ap-vendor-suggestions"
                value={vendorQuery}
                onChange={(event) => setVendorQuery(event.target.value)}
                placeholder="Type a vendor to filter the four totals…"
                className="h-9 cursor-text pl-8 transition-colors duration-200"
                autoComplete="off"
              />
              <datalist id="ap-vendor-suggestions">
                {vendorNames.slice(0, 200).map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
            {vendorQuery.trim() ? (
              <p className="text-[11px] text-muted-foreground">
                Showing totals for vendors matching “{vendorQuery.trim()}”
                {" · "}
                <button
                  type="button"
                  className="cursor-pointer font-medium text-primary underline-offset-2 transition-colors duration-150 hover:underline"
                  onClick={() => setVendorQuery("")}
                >
                  Clear
                </button>
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Totals across all vendors. Type a name to scope the cards and the table.
              </p>
            )}
          </div>

          <KpiStrip>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("paid")}
              aria-pressed={statusFilter === "paid"}
              aria-label="Filter table to paid invoices"
            >
              <KpiCard
                label="Total paid"
                value={formatInrCompact(apTotals.settled)}
                hint={`${apTotals.settledCount} invoice${apTotals.settledCount === 1 ? "" : "s"}`}
                icon={CheckCircle2}
                tone="success"
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("upcoming")}
              aria-pressed={statusFilter === "upcoming"}
              aria-label="Filter table to following due"
            >
              <KpiCard
                label="Following due"
                value={formatInrCompact(apTotals.followingDue)}
                hint={`${apTotals.followingDueCount} open`}
                icon={CalendarClock}
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("due_soon")}
              aria-pressed={statusFilter === "due_soon"}
              aria-label="Filter table to not yet due"
            >
              <KpiCard
                label="Not yet due"
                value={formatInrCompact(apTotals.notYetDue)}
                hint={`${apTotals.notYetDueCount} open`}
                icon={Timer}
                tone="warning"
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("overdue")}
              aria-pressed={statusFilter === "overdue"}
              aria-label="Filter table to overdue"
            >
              <KpiCard
                label="Overdue"
                value={formatInrCompact(apTotals.overdue)}
                hint={`${apTotals.overdueCount} open`}
                icon={AlertTriangle}
                tone="danger"
                loading={loading}
              />
            </button>
          </KpiStrip>
        </section>
      ) : null}

      {view === "receivable" && arTotals ? (
        <section className="space-y-3" aria-label="Receivable totals by status">
          <div className="flex flex-col gap-2 sm:max-w-md">
            <Label htmlFor="ar-customer-filter" className="text-xs font-medium text-muted-foreground">
              Customer name
            </Label>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                id="ar-customer-filter"
                list="ar-customer-suggestions"
                value={customerQuery}
                onChange={(event) => setCustomerQuery(event.target.value)}
                placeholder="Type a customer to filter the four totals…"
                className="h-9 cursor-text pl-8 transition-colors duration-200"
                autoComplete="off"
              />
              <datalist id="ar-customer-suggestions">
                {customerNames.slice(0, 200).map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>
            {customerQuery.trim() ? (
              <p className="text-[11px] text-muted-foreground">
                Showing totals for customers matching “{customerQuery.trim()}”
                {" · "}
                <button
                  type="button"
                  className="cursor-pointer font-medium text-primary underline-offset-2 transition-colors duration-150 hover:underline"
                  onClick={() => setCustomerQuery("")}
                >
                  Clear
                </button>
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Totals across all customers. Type a name to scope the cards and the table.
              </p>
            )}
          </div>

          <KpiStrip>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("received")}
              aria-pressed={statusFilter === "received"}
              aria-label="Filter table to received invoices"
            >
              <KpiCard
                label="Total received"
                value={formatInrCompact(arTotals.settled)}
                hint={`${arTotals.settledCount} invoice${arTotals.settledCount === 1 ? "" : "s"}`}
                icon={CheckCircle2}
                tone="success"
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("upcoming")}
              aria-pressed={statusFilter === "upcoming"}
              aria-label="Filter table to following due"
            >
              <KpiCard
                label="Following due"
                value={formatInrCompact(arTotals.followingDue)}
                hint={`${arTotals.followingDueCount} open`}
                icon={CalendarClock}
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("due_soon")}
              aria-pressed={statusFilter === "due_soon"}
              aria-label="Filter table to not yet due"
            >
              <KpiCard
                label="Not yet due"
                value={formatInrCompact(arTotals.notYetDue)}
                hint={`${arTotals.notYetDueCount} open`}
                icon={Timer}
                tone="warning"
                loading={loading}
              />
            </button>
            <button
              type="button"
              className="h-full w-full cursor-pointer rounded-xl text-left transition-[filter] duration-200 hover:brightness-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              onClick={() => setStatusFilter("overdue")}
              aria-pressed={statusFilter === "overdue"}
              aria-label="Filter table to overdue"
            >
              <KpiCard
                label="Overdue"
                value={formatInrCompact(arTotals.overdue)}
                hint={`${arTotals.overdueCount} open`}
                icon={AlertTriangle}
                tone="danger"
                loading={loading}
              />
            </button>
          </KpiStrip>
        </section>
      ) : null}

      <DataTable
        aria-label={copy.title}
        columns={columns}
        rows={visibleRows}
        getRowId={(row) => `${row.kind}:${row.id}`}
        title={copy.title}
        searchPlaceholder={copy.searchPlaceholder}
        pageSize={25}
        loading={loading}
        error={error}
        onRetry={() => void load()}
        minWidth={view === "receivable" ? 1620 : 1480}
        filters={
          <div className="flex flex-wrap items-center gap-1.5">
            {settlementChips.map((chip) => (
              <Button
                key={chip.value}
                type="button"
                size="sm"
                variant={settlementFilter === chip.value ? "default" : "outline"}
                className="h-7 cursor-pointer px-2.5 text-xs transition-colors duration-150"
                aria-pressed={settlementFilter === chip.value}
                onClick={() => applySettlementFilter(chip.value)}
              >
                {chip.label}
              </Button>
            ))}
            {view === "all"
              ? (["all", "receivable", "payable"] as const).map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={kindFilter === value ? "default" : "outline"}
                    className="h-7 cursor-pointer px-2.5 text-xs transition-colors duration-150"
                    aria-pressed={kindFilter === value}
                    onClick={() => setKindFilter(value)}
                  >
                    {value === "all" ? "All types" : value === "payable" ? "Payables" : "Receivables"}
                  </Button>
                ))
              : null}
            {statusFilters.map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={statusFilter === value ? "default" : "outline"}
                className="h-7 cursor-pointer px-2.5 text-xs transition-colors duration-150"
                aria-pressed={statusFilter === value}
                onClick={() => setStatusFilter(value)}
              >
                {value === "all" ? "All" : OBLIGATION_STATUS_LABEL[value]}
              </Button>
            ))}
            {view === "payable"
              ? (["all", ...apEntityOptions] as const).map((value) => {
                  const count =
                    value === "all"
                      ? rows.length
                      : (apEntityTotals?.[value]?.count ?? 0);
                  return (
                    <Button
                      key={`entity-${value}`}
                      type="button"
                      size="sm"
                      variant={entityFilter === value ? "default" : "outline"}
                      className="h-7 cursor-pointer px-2.5 text-xs transition-colors duration-150"
                      aria-pressed={entityFilter === value}
                      onClick={() => setEntityFilter(value)}
                    >
                      {value === "all" ? `All entities · ${count}` : `${value} · ${count}`}
                    </Button>
                  );
                })
              : null}
          </div>
        }
        empty={
          rows.length === 0 ? (
            <EmptyState title={copy.emptyTitle} description={copy.emptyHint} compact />
          ) : (
            <EmptyState
              preset="no-results"
              title={
                settlementFilter === "settled"
                  ? view === "payable"
                    ? "No paid POs in this list"
                    : "No received POs in this list"
                  : settlementFilter === "open"
                    ? view === "payable"
                      ? "Nothing left to pay"
                      : "Nothing left to receive"
                    : undefined
              }
              compact
            />
          )
        }
      />
      <SettlementDialog row={settleRow} onClose={() => setSettleRow(null)} onRecorded={onRecorded} />
      <SettlementHistoryDialog
        kind={historyRow?.kind ?? "payable"}
        obligationId={historyRow?.id ?? null}
        title={historyRow ? `Documents - ${historyRow.po_number || historyRow.document_number}` : ""}
        onClose={() => setHistoryRow(null)}
      />
      {view === "receivable" || view === "payable" ? (
        <ObligationsImportDialog
          open={importOpen}
          kind={view}
          onClose={() => setImportOpen(false)}
          onImported={() => void load()}
        />
      ) : null}
      {view === "receivable" || view === "payable" ? (
        <ConfirmDialog
          open={resetOpen}
          title="Reset Accounts Receivable and Payable?"
          description="This clears receivable rows and empties Accounts Payable (removes vendor-invoice overlays and payments). Procurement GRNs stay in SCM; Excel import can match them again. This cannot be undone."
          confirmLabel={resetBusy ? "Resetting…" : "Reset data"}
          tone="destructive"
          busy={resetBusy}
          confirmDisabled={resetBusy}
          onConfirm={() => void runReset()}
          onCancel={() => {
            if (resetBusy) return;
            setResetOpen(false);
            setResetError(null);
          }}
        >
          {resetError ? (
            <p className="px-6 pb-2 text-[13px] text-destructive" role="alert">
              {resetError}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </WorkspacePage>
  );
}
