"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  BadgeCheck,
  Banknote,
  CalendarClock,
  FileText,
  HandCoins,
  Receipt,
  RefreshCw,
  Scale,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  AmountCell,
  ObligationStatusBadge,
  OutstandingCell,
  SettledCell,
  SettlementBadge,
  TdsCell,
  formatInrCompact,
  formatMoney,
  formatObligationDate,
  termsLabel,
} from "@/components/finance/obligations/obligations-format";
import { SettledProgress } from "@/components/finance/obligations/settled-progress";
import { SettlementDialog } from "@/components/finance/obligations/settlement-dialog";
import {
  SettlementHistoryDialog,
  SettlementTable,
} from "@/components/finance/obligations/settlement-history";
import { DataTable, type DataTableColumn } from "@/components/shared/data-table";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorBanner } from "@/components/shared/error-banner";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage, WorkspaceSection } from "@/components/shared/workspace-ui";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  getParty,
  type ObligationRow,
  type PartyDetail,
  type PartyKind,
} from "@/services/obligations-service";

const COPY: Record<
  PartyKind,
  {
    label: string;
    docs: string;
    docsTitle: string;
    billed: string;
    settled: string;
    settledShort: string;
    outstanding: string;
    historyTitle: string;
    historyHint: string;
    action: string;
  }
> = {
  customer: {
    label: "Customer",
    docs: "deliveries",
    docsTitle: "Deliveries and invoices",
    billed: "Total billed",
    settled: "Received to date",
    settledShort: "Received",
    outstanding: "Still to receive",
    historyTitle: "Money received",
    historyHint: "Every receipt recorded for this customer, with its proof document",
    action: "Received",
  },
  vendor: {
    label: "Vendor",
    docs: "GRNs",
    docsTitle: "GRNs and purchase orders",
    billed: "Total purchased",
    settled: "Paid to date",
    settledShort: "Paid",
    outstanding: "Still to pay",
    historyTitle: "Payments made",
    historyHint: "Every payment recorded for this vendor, with its proof document",
    action: "Paid",
  },
};

export function PartyDetailPage({ kind }: { kind: PartyKind }) {
  const copy = COPY[kind];
  const params = useParams<{ key: string }>();
  const key = useMemo(() => {
    const raw = String(params?.key ?? "");
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }, [params?.key]);

  const [detail, setDetail] = useState<PartyDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settleRow, setSettleRow] = useState<ObligationRow | null>(null);
  const [historyRow, setHistoryRow] = useState<ObligationRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await getParty(kind, key));
    } catch (err) {
      setDetail(null);
      setError(formatApiError(err, `Could not load this ${copy.label.toLowerCase()}`));
    } finally {
      setLoading(false);
    }
  }, [copy.label, key, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns = useMemo<DataTableColumn<ObligationRow>[]>(
    () => [
      {
        key: "po",
        header: "PO number",
        cell: (row) => <span className="font-medium">{row.po_number || "-"}</span>,
        sortValue: (row) => row.po_number,
      },
      {
        key: "sales_employee",
        header: "Sales employee",
        cell: (row) => row.sales_employee_name || "-",
        searchValue: (row) => row.sales_employee_name ?? "",
        sortValue: (row) => row.sales_employee_name,
      },
      {
        key: "document",
        header: kind === "vendor" ? "Document number" : "Invoice",
        cell: (row) => row.document_number || "-",
        sortValue: (row) => row.document_number,
      },
      {
        key: "reference_date",
        header: kind === "vendor" ? "Document date" : "Delivered on",
        cell: (row) => formatObligationDate(row.reference_date),
        sortValue: (row) => row.reference_date,
      },
      {
        key: "terms",
        header: "Payment terms",
        cell: (row) => termsLabel(row),
        sortValue: (row) => row.terms_days,
      },
      {
        key: "due",
        header: "Due date",
        cell: (row) => <span className="font-medium">{formatObligationDate(row.due_date)}</span>,
        sortValue: (row) => row.due_date,
      },
      {
        key: "status",
        header: "Status",
        cell: (row) => <ObligationStatusBadge row={row} />,
        sortValue: (row) => row.days_to_due,
      },
      {
        key: "amount",
        header: "Amount",
        align: "right",
        cell: (row) => <AmountCell row={row} />,
        sortValue: (row) => row.amount_base,
      },
      {
        key: "settlement",
        header: kind === "vendor" ? "Payment" : "Receipt",
        cell: (row) => <SettlementBadge kind={row.kind} status={row.settlement_status} />,
        sortValue: (row) => row.settlement_status,
      },
      {
        key: "settled",
        header: copy.settledShort,
        align: "right",
        cell: (row) => <SettledCell row={row} />,
        sortValue: (row) => row.settled_amount_base,
      },
      {
        key: "tds",
        header: "TDS",
        align: "right",
        cell: (row) => <TdsCell row={row} />,
        sortValue: (row) => row.tds_amount ?? 0,
      },
      {
        key: "outstanding",
        header: "Pending",
        align: "right",
        cell: (row) => <OutstandingCell row={row} />,
        sortValue: (row) => row.outstanding_amount_base,
      },
      {
        key: "company_entity",
        header: "Company entity",
        cell: (row) => row.company_entity || row.entity_code || "-",
        searchValue: (row) => row.company_entity ?? row.entity_code ?? "",
        sortValue: (row) => row.company_entity || row.entity_code,
      },
      {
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
                  onClick={() => setHistoryRow(row)}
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
                  variant={kind === "vendor" ? "outline" : "default"}
                  className="h-7 cursor-pointer gap-1 px-2.5 text-xs transition-colors duration-150"
                  aria-label={`Mark ${copy.action.toLowerCase()}: ${row.po_number}`}
                  onClick={() => setSettleRow(row)}
                >
                  <BadgeCheck className="size-3.5" aria-hidden />
                  {copy.action}
                </Button>
              ) : null}
            </div>
          );
        },
        searchValue: (row) =>
          [...(row.proof_document_names ?? []), ...(row.bank_codes ?? [])].join(" "),
        sortValue: (row) => row.proof_document_names?.[0] ?? row.bank_codes?.[0] ?? "",
      },
    ],
    [copy.action, copy.settledShort, kind],
  );

  function onRecorded() {
    // Totals, history and status all change together; reload the whole party.
    void load();
  }

  const party = detail?.party;
  const backHref = kind === "vendor" ? "/finance/list?tab=vendors" : "/finance/list";

  return (
    <WorkspacePage>
      <PageHeader
        title={party?.name ?? copy.label}
        description={
          party
            ? `${party.document_count} ${copy.docs} · ${party.open_count} open`
            : `${copy.label} details`
        }
        backHref={backHref}
        backLabel="List"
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

      {error ? (
        <ErrorBanner onRetry={() => void load()} retrying={loading}>
          {error}
        </ErrorBanner>
      ) : null}

      {!loading && !error && !detail ? (
        <EmptyState title={`${copy.label} not found`} compact />
      ) : null}

      {loading || detail ? (
        <>
          <KpiStrip>
            <KpiCard
              label={copy.billed}
              value={formatInrCompact(party?.total_amount ?? 0)}
              hint={`${party?.document_count ?? 0} ${copy.docs}`}
              icon={Scale}
              loading={loading}
            />
            <KpiCard
              label={copy.settled}
              value={formatInrCompact(party?.settled_amount ?? 0)}
              hint={
                party?.last_settled_on
                  ? `Last on ${formatObligationDate(party.last_settled_on)}`
                  : "Nothing recorded yet"
              }
              icon={Banknote}
              tone="success"
              loading={loading}
            />
            <KpiCard
              label={copy.outstanding}
              value={formatInrCompact(party?.outstanding_amount ?? 0)}
              hint={`${party?.open_count ?? 0} open ${copy.docs}`}
              icon={kind === "vendor" ? Receipt : HandCoins}
              loading={loading}
            />
            <KpiCard
              label="Overdue"
              value={formatInrCompact(party?.overdue_amount ?? 0)}
              hint={
                party?.next_due_date
                  ? `Next due ${formatObligationDate(party.next_due_date)}`
                  : `${party?.overdue_count ?? 0} overdue`
              }
              icon={(party?.overdue_count ?? 0) > 0 ? AlertTriangle : CalendarClock}
              tone={(party?.overdue_count ?? 0) > 0 ? "danger" : "default"}
              loading={loading}
            />
          </KpiStrip>

          {party ? (
            <div className="rounded-xl border border-border/70 bg-card p-4 shadow-sm">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="font-medium">
                  {copy.settledShort} {formatMoney(party.settled_amount)} of {formatMoney(party.total_amount)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatMoney(party.outstanding_amount)} pending
                  {party.unvalued_count > 0 ? ` · ${party.unvalued_count} without a value` : ""}
                </span>
              </div>
              <SettledProgress
                settled={party.settled_amount}
                total={party.total_amount}
                tone={kind === "vendor" ? "paid" : "received"}
              />
            </div>
          ) : null}

          <DataTable
            aria-label={copy.docsTitle}
            columns={columns}
            rows={detail?.obligations ?? []}
            getRowId={(row) => `${row.kind}:${row.id}`}
            title={copy.docsTitle}
            searchPlaceholder="Search PO or document..."
            pageSize={25}
            loading={loading}
            onRetry={() => void load()}
            minWidth={1380}
            empty={<EmptyState title="No documents" compact />}
          />

          <WorkspaceSection
            title={copy.historyTitle}
            subtitle={copy.historyHint}
            icon={kind === "vendor" ? Receipt : HandCoins}
          >
            {loading ? (
              <div className="h-20 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" aria-hidden />
            ) : (
              <SettlementTable rows={detail?.settlements ?? []} />
            )}
          </WorkspaceSection>
        </>
      ) : null}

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
