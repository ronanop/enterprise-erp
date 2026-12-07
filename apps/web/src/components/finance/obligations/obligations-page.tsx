"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarClock,
  FileText,
  HandCoins,
  ListChecks,
  Receipt,
  RefreshCw,
  Wallet,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  AmountCell,
  OBLIGATION_STATUS_LABEL,
  ObligationStatusBadge,
  OutstandingCell,
  SettledCell,
  formatInrCompact,
  formatObligationDate,
  termsLabel,
} from "@/components/finance/obligations/obligations-format";
import { SettlementDialog } from "@/components/finance/obligations/settlement-dialog";
import { SettlementHistoryDialog } from "@/components/finance/obligations/settlement-history";
import { DataTable, type DataTableColumn } from "@/components/shared/data-table";
import { EmptyState } from "@/components/shared/empty-state";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage } from "@/components/shared/workspace-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  listObligations,
  listPayables,
  listReceivables,
  type ObligationKind,
  type ObligationRow,
  type ObligationStatus,
} from "@/services/obligations-service";

export type ObligationsView = "receivable" | "payable" | "all";

const VIEW_COPY: Record<
  ObligationsView,
  { title: string; description: string; searchPlaceholder: string; emptyTitle: string; emptyHint: string }
> = {
  receivable: {
    title: "Accounts Receivable",
    description:
      "Customer deliveries marked Delivered. Due date is the delivered date plus the customer's payment terms.",
    searchPlaceholder: "Search PO, invoice, customer...",
    emptyTitle: "No receivables yet",
    emptyHint:
      "An item appears here as soon as its delivery is marked Delivered on the Procurement Delivery Status screen.",
  },
  payable: {
    title: "Accounts Payable",
    description:
      "Purchase orders that have a GRN. Due date is the GRN date plus the PO's payment terms.",
    searchPlaceholder: "Search PO, GRN, vendor...",
    emptyTitle: "No payables yet",
    emptyHint: "A purchase order appears here as soon as a GRN is recorded against it.",
  },
  all: {
    title: "Payables & Receivables",
    description: "Every open payable and receivable in one list, most urgent first.",
    searchPlaceholder: "Search PO, document, party...",
    emptyTitle: "Nothing to show yet",
    emptyHint: "Records appear after a GRN is recorded or a delivery is marked Delivered.",
  },
};

const STATUS_FILTERS: readonly (ObligationStatus | "all")[] = [
  "all",
  "overdue",
  "due_soon",
  "upcoming",
  "no_terms",
  "settled",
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

/** What is still to be paid / received on these rows (base currency). */
function sumOutstanding(rows: readonly ObligationRow[]): number {
  return rows.reduce((sum, row) => sum + (row.outstanding_amount_base ?? 0), 0);
}

function sumSettled(rows: readonly ObligationRow[]): number {
  return rows.reduce((sum, row) => sum + row.settled_amount_base, 0);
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
  const po: DataTableColumn<ObligationRow> = {
    key: "po",
    header: "PO number",
    cell: (row) => <span className="font-medium">{row.po_number || "-"}</span>,
    sortValue: (row) => row.po_number,
  };
  const document: DataTableColumn<ObligationRow> = {
    key: "document",
    header: view === "payable" ? "GRN number" : view === "receivable" ? "Invoice / GRN" : "Document",
    cell: (row) => row.document_number || "-",
    sortValue: (row) => row.document_number,
  };
  const reference: DataTableColumn<ObligationRow> = {
    key: "reference",
    header: view === "payable" ? "Vendor invoice" : "Challan GRN",
    cell: (row) => row.secondary_reference || "-",
    searchValue: (row) => row.secondary_reference ?? "",
  };
  const party: DataTableColumn<ObligationRow> = {
    key: "party",
    header: view === "payable" ? "Vendor" : view === "receivable" ? "Customer" : "Party",
    cell: (row) => row.party_name,
    sortValue: (row) => row.party_name,
  };
  const refDate: DataTableColumn<ObligationRow> = {
    key: "reference_date",
    searchable: false,
    header: view === "payable" ? "GRN date" : view === "receivable" ? "Delivered on" : "GRN / delivered on",
    cell: (row) => formatObligationDate(row.reference_date),
    sortValue: (row) => row.reference_date,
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
    sortValue: (row) => row.days_to_due,
    searchValue: (row) => OBLIGATION_STATUS_LABEL[row.status],
  };
  const amount: DataTableColumn<ObligationRow> = {
    key: "amount",
    searchable: false,
    header: "Amount",
    align: "right",
    cell: (row) => <AmountCell row={row} />,
    sortValue: (row) => row.amount_base,
  };

  const settled: DataTableColumn<ObligationRow> = {
    key: "settled_amount",
    searchable: false,
    header: view === "payable" ? "Paid" : view === "receivable" ? "Received" : "Settled",
    align: "right",
    cell: (row) => <SettledCell row={row} />,
    sortValue: (row) => row.settled_amount_base,
  };
  const outstanding: DataTableColumn<ObligationRow> = {
    key: "outstanding",
    searchable: false,
    header: "Outstanding",
    align: "right",
    cell: (row) => <OutstandingCell row={row} />,
    sortValue: (row) => row.outstanding_amount_base,
  };
  const action: DataTableColumn<ObligationRow> = {
    key: "actions",
    header: "Action",
    align: "right",
    cell: (row) => (
      <div className="flex items-center justify-end gap-1.5">
        {row.settlement_count > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 cursor-pointer gap-1 px-2 text-xs"
            title="View the uploaded documents"
            aria-label={`Documents for ${row.po_number}`}
            onClick={() => actions.onHistory(row)}
          >
            <FileText className="size-3.5" aria-hidden />
            Documents
          </Button>
        ) : null}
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
    ),
  };

  return view === "all"
    ? [kind, po, document, party, refDate, terms, due, status, amount, settled, outstanding, action]
    : [po, document, reference, party, refDate, terms, due, status, amount, settled, outstanding, action];
}

export function ObligationsPage({ view }: { view: ObligationsView }) {
  const copy = VIEW_COPY[view];
  const [rows, setRows] = useState<ObligationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ObligationStatus | "all">("all");
  const [kindFilter, setKindFilter] = useState<ObligationKind | "all">("all");
  const [settleRow, setSettleRow] = useState<ObligationRow | null>(null);
  const [historyRow, setHistoryRow] = useState<ObligationRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await FETCHERS[view]());
    } catch (err) {
      setError(formatApiError(err, "Could not load records"));
    } finally {
      setLoading(false);
    }
  }, [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleRows = useMemo(
    () =>
      rows.filter(
        (row) =>
          (statusFilter === "all" || row.status === statusFilter) &&
          (kindFilter === "all" || row.kind === kindFilter),
      ),
    [kindFilter, rows, statusFilter],
  );

  const columns = useMemo(
    () => buildColumns(view, { onSettle: setSettleRow, onHistory: setHistoryRow }),
    [view],
  );

  function onRecorded(updated: ObligationRow) {
    setRows((current) =>
      current.map((row) => (row.id === updated.id && row.kind === updated.kind ? updated : row)),
    );
  }

  const overdue = rows.filter((row) => row.status === "overdue");
  const dueSoon = rows.filter((row) => row.status === "due_soon");
  const noTerms = rows.filter((row) => row.status === "no_terms");
  const unvalued = rows.filter((row) => row.amount_base == null).length;
  const noun = view === "payable" ? "GRNs" : view === "receivable" ? "deliveries" : "records";
  const settledLabel = view === "payable" ? "Paid to date" : view === "receivable" ? "Received to date" : "Settled to date";
  const settledCount = rows.filter((row) => row.settlement_status === "settled").length;

  return (
    <WorkspacePage>
      <PageHeader
        title={copy.title}
        description={copy.description}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5 transition-colors duration-150"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"} aria-hidden />
            Refresh
          </Button>
        }
      />

      <KpiStrip>
        <KpiCard
          label="Total outstanding"
          value={formatInrCompact(sumOutstanding(rows))}
          hint={`${rows.length} ${noun}${unvalued ? ` · ${unvalued} without value` : ""}`}
          icon={ListChecks}
          loading={loading}
        />
        <KpiCard
          label="Overdue"
          value={formatInrCompact(sumOutstanding(overdue))}
          hint={`${overdue.length} ${overdue.length === 1 ? "record" : "records"}`}
          icon={AlertTriangle}
          tone="danger"
          loading={loading}
        />
        <KpiCard
          label="Due in 7 days"
          value={formatInrCompact(sumOutstanding(dueSoon))}
          hint={`${dueSoon.length} ${dueSoon.length === 1 ? "record" : "records"}`}
          icon={CalendarClock}
          tone="warning"
          loading={loading}
        />
        <KpiCard
          label={settledLabel}
          value={formatInrCompact(sumSettled(rows))}
          hint={`${settledCount} of ${rows.length} ${noun} fully settled${noTerms.length ? ` · ${noTerms.length} without terms` : ""}`}
          icon={Wallet}
          tone="success"
          loading={loading}
        />
      </KpiStrip>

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
        minWidth={1180}
        filters={
          <div className="flex flex-wrap items-center gap-1.5">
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
            {STATUS_FILTERS.map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={statusFilter === value ? "default" : "outline"}
                className="h-7 cursor-pointer px-2.5 text-xs transition-colors duration-150"
                aria-pressed={statusFilter === value}
                onClick={() => setStatusFilter(value)}
              >
                {value === "all" ? "All statuses" : OBLIGATION_STATUS_LABEL[value]}
              </Button>
            ))}
          </div>
        }
        empty={
          rows.length === 0 ? (
            <EmptyState title={copy.emptyTitle} description={copy.emptyHint} compact />
          ) : (
            <EmptyState preset="no-results" compact />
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
    </WorkspacePage>
  );
}
