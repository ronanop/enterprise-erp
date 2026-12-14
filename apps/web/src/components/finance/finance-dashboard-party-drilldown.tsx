"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Loader2 } from "lucide-react";

import {
  PAID_COLOR,
  RECEIVED_COLOR,
  SettledDonut,
} from "@/components/finance/finance-dashboard-charts";
import { formatInrCompact, formatInrFull } from "@/components/finance/obligations/obligations-format";
import { EmptyState } from "@/components/shared/empty-state";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  getParty,
  listParties,
  type ObligationDateRange,
  type ObligationRow,
  type PartyDetail,
  type PartyKind,
  type PartySummary,
} from "@/services/obligations-service";

type DrillLevel = "all" | "party" | "po";

type PartyDrilldownPanelProps = {
  kind: PartyKind;
  /** Dashboard From/To filter — scopes parties and drill-down totals. */
  dateRange?: ObligationDateRange;
  /** Fallback totals while the party list is loading (from /summary). */
  fallbackSettled?: number;
  fallbackPending?: number;
};

const COPY: Record<
  PartyKind,
  {
    noun: string;
    nounSingular: string;
    settledLabel: string;
    pendingLabel: string;
    settledColor: string;
    emptyTitle: string;
    emptyHint: string;
    docsLabel: string;
  }
> = {
  customer: {
    noun: "customers",
    nounSingular: "customer",
    settledLabel: "Received",
    pendingLabel: "To receive",
    settledColor: RECEIVED_COLOR,
    emptyTitle: "No customers yet",
    emptyHint: "A customer appears here once an invoice is generated for them.",
    docsLabel: "POs / invoices",
  },
  vendor: {
    noun: "vendors",
    nounSingular: "vendor",
    settledLabel: "Paid",
    pendingLabel: "To pay",
    settledColor: PAID_COLOR,
    emptyTitle: "No vendors yet",
    emptyHint: "A vendor appears here once a GRN is recorded against their PO.",
    docsLabel: "POs / GRNs",
  },
};

function settledOf(party: PartySummary): number {
  return party.settled_amount + (party.tds_amount ?? 0);
}

function obligationSettled(row: ObligationRow): number {
  return (row.settled_amount_base ?? row.settled_amount ?? 0) + (row.tds_amount_base ?? row.tds_amount ?? 0);
}

function obligationPending(row: ObligationRow): number {
  const outstanding = row.outstanding_amount_base ?? row.outstanding_amount;
  if (outstanding != null) return Math.max(0, outstanding);
  const total = row.amount_base ?? row.amount ?? 0;
  return Math.max(0, total - obligationSettled(row));
}

function poLabel(row: ObligationRow, kind: PartyKind): string {
  if (kind === "vendor") {
    return row.company_po_number || row.po_number || row.document_number || "PO";
  }
  const invoice = row.document_number?.trim();
  const po = row.company_po_number || row.po_number;
  if (invoice && po) return `${invoice} · ${po}`;
  return invoice || po || "Document";
}

function poSubLabel(row: ObligationRow, kind: PartyKind): string {
  if (kind === "vendor") {
    return row.document_number ? `GRN ${row.document_number}` : row.secondary_reference || "GRN";
  }
  return row.po_number && row.po_number !== row.company_po_number
    ? `Customer PO ${row.po_number}`
    : "Invoice";
}

export function PartyDrilldownPanel({
  kind,
  dateRange,
  fallbackSettled = 0,
  fallbackPending = 0,
}: PartyDrilldownPanelProps) {
  const copy = COPY[kind];
  const [parties, setParties] = useState<PartySummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<PartyDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [selectedPoId, setSelectedPoId] = useState<string | null>(null);

  const level: DrillLevel = selectedPoId ? "po" : selectedKey ? "party" : "all";
  const rangeKey = `${dateRange?.fromDate ?? ""}|${dateRange?.toDate ?? ""}`;

  const loadParties = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      setParties(await listParties(kind, dateRange));
    } catch (err) {
      setParties([]);
      setListError(formatApiError(err, `Could not load ${copy.noun}`));
    } finally {
      setListLoading(false);
    }
  }, [copy.noun, dateRange, kind]);

  useEffect(() => {
    void loadParties();
  }, [loadParties]);

  useEffect(() => {
    // Date window changed — reset drill-down so totals stay in sync.
    setSelectedKey(null);
    setDetail(null);
    setSelectedPoId(null);
  }, [rangeKey]);

  useEffect(() => {
    if (!selectedKey) {
      setDetail(null);
      setDetailError(null);
      setSelectedPoId(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    setSelectedPoId(null);
    void getParty(kind, selectedKey, dateRange)
      .then((next) => {
        if (!cancelled) setDetail(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetail(null);
          setDetailError(formatApiError(err, `Could not load this ${copy.nounSingular}`));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [copy.nounSingular, dateRange, kind, selectedKey]);

  const selectedParty = useMemo(
    () => parties.find((row) => row.key === selectedKey) ?? detail?.party ?? null,
    [detail?.party, parties, selectedKey],
  );

  const selectedPo = useMemo(
    () => detail?.obligations.find((row) => row.id === selectedPoId) ?? null,
    [detail?.obligations, selectedPoId],
  );

  const donut = useMemo(() => {
    if (level === "po" && selectedPo) {
      return {
        settled: obligationSettled(selectedPo),
        pending: obligationPending(selectedPo),
      };
    }
    if (level === "party" && (detail?.party || selectedParty)) {
      const party = detail?.party ?? selectedParty!;
      return {
        settled: settledOf(party),
        pending: party.outstanding_amount,
      };
    }
    if (parties.length > 0) {
      return {
        settled: parties.reduce((sum, row) => sum + settledOf(row), 0),
        pending: parties.reduce((sum, row) => sum + row.outstanding_amount, 0),
      };
    }
    return { settled: fallbackSettled, pending: fallbackPending };
  }, [detail?.party, fallbackPending, fallbackSettled, level, parties, selectedParty, selectedPo]);

  function goAll() {
    setSelectedKey(null);
    setSelectedPoId(null);
  }

  function goParty() {
    setSelectedPoId(null);
  }

  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,160px)_minmax(0,1fr)] sm:items-start">
      <div className="min-w-0">
        <SettledDonut
          settled={donut.settled}
          pending={donut.pending}
          settledLabel={copy.settledLabel}
          settledColor={copy.settledColor}
          pendingLabel={copy.pendingLabel}
        />
      </div>

      <div className="flex min-h-0 min-w-0 flex-col gap-2">
        <nav
          aria-label={`${copy.nounSingular} drill-down`}
          className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
        >
          <button
            type="button"
            className={cn(
              "cursor-pointer rounded px-1 py-0.5 transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              level === "all" ? "font-semibold text-foreground" : "underline-offset-2 hover:underline",
            )}
            onClick={goAll}
          >
            All {copy.noun}
          </button>
          {selectedParty ? (
            <>
              <ChevronRight className="size-3.5 shrink-0 opacity-60" aria-hidden />
              <button
                type="button"
                className={cn(
                  "max-w-[10rem] cursor-pointer truncate rounded px-1 py-0.5 transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  level === "party"
                    ? "font-semibold text-foreground"
                    : "underline-offset-2 hover:underline",
                )}
                onClick={goParty}
                title={selectedParty.name}
              >
                {selectedParty.name}
              </button>
            </>
          ) : null}
          {selectedPo ? (
            <>
              <ChevronRight className="size-3.5 shrink-0 opacity-60" aria-hidden />
              <span className="max-w-[10rem] truncate font-semibold text-foreground" title={poLabel(selectedPo, kind)}>
                {poLabel(selectedPo, kind)}
              </span>
            </>
          ) : null}
        </nav>

        {listError ? (
          <p className="text-xs text-destructive">{listError}</p>
        ) : null}
        {detailError ? (
          <p className="text-xs text-destructive">{detailError}</p>
        ) : null}

        {listLoading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            Loading {copy.noun}…
          </div>
        ) : level === "all" ? (
          parties.length === 0 ? (
            <EmptyState title={copy.emptyTitle} description={copy.emptyHint} compact />
          ) : (
            <ul
              className="max-h-[220px] space-y-0.5 overflow-y-auto overscroll-contain pr-1"
              aria-label={`All ${copy.noun}`}
            >
              {parties.map((party) => {
                const settled = settledOf(party);
                const pending = party.outstanding_amount;
                const total = settled + pending;
                const pct =
                  total <= 0
                    ? 0
                    : pending > 0.005
                      ? Math.min(99, Math.floor((settled / total) * 100))
                      : 100;
                return (
                  <li key={party.key}>
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-transparent px-2 py-1.5 text-left transition-colors duration-150 hover:border-border/70 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setSelectedKey(party.key)}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-foreground">{party.name}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {party.document_count} {copy.docsLabel.toLowerCase()} · {pct}% {copy.settledLabel.toLowerCase()}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-xs tabular-nums">
                        <span className="block font-semibold">{formatInrCompact(party.outstanding_amount)}</span>
                        <span className="block text-[11px] text-muted-foreground">open</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        ) : detailLoading && !detail ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            Loading documents…
          </div>
        ) : (detail?.obligations.length ?? 0) === 0 ? (
          <EmptyState
            title={`No ${copy.docsLabel.toLowerCase()} yet`}
            description={`Nothing to show for this ${copy.nounSingular}.`}
            compact
          />
        ) : (
          <ul
            className="max-h-[220px] space-y-0.5 overflow-y-auto overscroll-contain pr-1"
            aria-label={`${selectedParty?.name ?? copy.nounSingular} documents`}
          >
            {detail!.obligations.map((row) => {
              const settled = obligationSettled(row);
              const pending = obligationPending(row);
              const active = row.id === selectedPoId;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "border-primary/40 bg-accent/60"
                        : "border-transparent hover:border-border/70 hover:bg-muted/50",
                    )}
                    onClick={() => setSelectedPoId(row.id)}
                    aria-pressed={active}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {poLabel(row, kind)}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {poSubLabel(row, kind)} · {formatInrFull(settled)} {copy.settledLabel.toLowerCase()}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs tabular-nums">
                      <span className="block font-semibold">{formatInrCompact(pending)}</span>
                      <span className="block text-[11px] text-muted-foreground">open</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
