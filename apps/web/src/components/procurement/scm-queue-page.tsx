"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  ClipboardList,
  PauseCircle,
  RefreshCw,
  Search,
  ShoppingCart,
  CircleCheckBig,
  CircleDashed,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  ProcurementErrorBanner,
  ProcurementKpiCard,
  ProcurementListPanel,
  ProcurementPage,
} from "@/components/procurement/procurement-ui";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ApiClientError } from "@/services/api-client";
import {
  formatInr,
  listScmFinalizeApprovals,
  listScmQueue,
  invalidateProcurementListCache,
  peekScmQueueFromCache,
  type ScmQueueItem,
} from "@/services/procurement-service";
import { textTokenMatch } from "@/utils/procurement-search";
import { getUnseenScmOvfIds, markScmQueueSeen } from "@/utils/scm-queue-seen";
import {
  deriveScmOvfQueueStatus,
  ovfEligibleForCombineCreatePo,
  pendingFinalizeOrderIds,
  type ScmOvfQueueStatus,
} from "@/utils/scm-queue-ovf-status";

type QueueFilter = "all" | "open" | "draft" | "partial" | "close" | "hold";
type OvfStatus = ScmOvfQueueStatus;

function formatReceivedDate(value?: string | null): string {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return String(value).slice(0, 10);
  }
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function queueDateMs(value?: string | null): number {
  if (!value) return 0;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

const QUEUE_FILTERS: { key: QueueFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "open", label: "Open" },
  { key: "draft", label: "Draft" },
  { key: "partial", label: "Partial" },
  { key: "close", label: "Close" },
  { key: "hold", label: "Hold" },
];

function parseQueueFilter(value: string | null): QueueFilter {
  if (
    value === "open" ||
    value === "draft" ||
    value === "partial" ||
    value === "close" ||
    value === "hold"
  ) {
    return value;
  }
  // Legacy deep-links from older KPI cards.
  if (value === "awaiting" || value === "with_po") return "open";
  if (value === "closed") return "close";
  return "all";
}

function payTermsLabel(days: number | null | undefined): string {
  const value = Number(days) || 0;
  if (value <= 0) return "-";
  return `Net ${value} days`;
}

function scmQueueRowMatchesSearch(
  row: ScmQueueItem & { ovf_status?: OvfStatus },
  rawQuery: string,
): boolean {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const poNumbers = [
    row.company_po_number,
    ...(row.purchase_orders || []).flatMap((po) => [
      po.company_po_number,
      po.document_number,
    ]),
  ]
    .map((value) => String(value ?? "").toLowerCase())
    .filter(Boolean);
  const customerName = String(row.customer_name ?? "").toLowerCase();
  const vendorName = String(row.distributor_name ?? "").toLowerCase();

  return tokens.every((token) => {
    if (/^\d+$/.test(token)) {
      return poNumbers.some((po) => po.includes(token));
    }
    return (
      poNumbers.some((po) => po.includes(token)) ||
      customerName.includes(token) ||
      vendorName.includes(token) ||
      textTokenMatch(
        [
          row.ovf_no,
          row.customer_name,
          row.account_name,
          row.vendor_name,
          row.distributor_name,
          row.oem_name,
          row.project_title,
          row.quote_name,
          row.po_number,
        ]
          .filter(Boolean)
          .join(" "),
        token,
      )
    );
  });
}

function ovfStatusLabel(status: OvfStatus): string {
  switch (status) {
    case "open":
      return "Open";
    case "partial":
      return "Partial";
    case "close":
      return "Close";
    case "draft":
      return "Draft";
    case "hold":
      return "Hold";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function OvfStatusBadge({ status }: { status: OvfStatus }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        "font-medium",
        status === "open" && "border-amber-300 bg-amber-50 text-amber-900",
        status === "partial" && "border-orange-300 bg-orange-50 text-orange-900",
        status === "close" && "border-emerald-300 bg-emerald-50 text-emerald-900",
        status === "draft" && "border-sky-300 bg-sky-50 text-sky-900",
        status === "hold" && "border-red-300 bg-red-50 text-red-800",
      )}
    >
      {ovfStatusLabel(status)}
    </Badge>
  );
}

export function ScmQueuePage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filter = parseQueueFilter(searchParams.get("filter"));

  const cachedOnMount = peekScmQueueFromCache();
  const [rows, setRows] = useState<ScmQueueItem[]>(() => cachedOnMount ?? []);
  const [loading, setLoading] = useState(() => cachedOnMount === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newOvfIds, setNewOvfIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState(() => searchParams.get("q")?.trim() ?? "");
  const [pendingApprovalOrderIds, setPendingApprovalOrderIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [selectedOvfIds, setSelectedOvfIds] = useState<Set<string>>(() => new Set());
  const queueOvfIdsRef = useRef<string[]>([]);

  const setFilter = useCallback(
    (next: QueueFilter) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === "all") params.delete("filter");
      else params.set("filter", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async (force = false) => {
    if (force) invalidateProcurementListCache();
    const hadInstant = !force && peekScmQueueFromCache() !== null;
    if (!hadInstant) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const queue = await listScmQueue();
      setRows(queue);
    } catch (err) {
      if (!hadInstant) {
        setRows([]);
      }
      setError(err instanceof ApiClientError ? err.message : "Failed to load SCM queue");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void listScmFinalizeApprovals()
      .then((rows) => {
        if (cancelled) return;
        setPendingApprovalOrderIds(
          new Set(rows.filter((row) => row.status === "pending").map((row) => row.order_id)),
        );
      })
      .catch(() => {
        if (!cancelled) setPendingApprovalOrderIds(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [rows]);

  useEffect(() => {
    if (loading) return;
    const ids = rows.map((row) => row.ovf_id).filter(Boolean);
    queueOvfIdsRef.current = ids;
    const unseen = getUnseenScmOvfIds(ids);
    setNewOvfIds(new Set(unseen));
  }, [loading, rows]);

  useEffect(() => {
    return () => {
      const ids = queueOvfIdsRef.current;
      if (ids.length > 0) markScmQueueSeen(ids);
    };
  }, []);

  const enriched = useMemo(() => {
    const pendingIds = pendingFinalizeOrderIds(
      new Map([...pendingApprovalOrderIds].map((id) => [id, { status: "pending" as const }])),
    );
    return rows.map((row) => ({
      ...row,
      ovf_status: deriveScmOvfQueueStatus(row, pendingIds),
    }));
  }, [rows, pendingApprovalOrderIds]);

  const kpis = useMemo(() => {
    const open = enriched.filter((r) => r.ovf_status === "open").length;
    const draft = enriched.filter((r) => r.ovf_status === "draft").length;
    const partial = enriched.filter((r) => r.ovf_status === "partial").length;
    const close = enriched.filter((r) => r.ovf_status === "close").length;
    const hold = enriched.filter((r) => r.ovf_status === "hold").length;
    return { open, draft, partial, close, hold, total: rows.length };
  }, [enriched, rows]);

  const filtered = useMemo(() => {
    let list = enriched;
    if (filter === "open") {
      list = enriched.filter((r) => r.ovf_status === "open");
    } else if (
      filter === "draft" ||
      filter === "partial" ||
      filter === "close" ||
      filter === "hold"
    ) {
      list = enriched.filter((r) => r.ovf_status === filter);
    }
    const q = query.trim();
    if (q) {
      list = list.filter((row) => scmQueueRowMatchesSearch(row, q));
    }
    return [...list].sort((a, b) => {
      const byDate = queueDateMs(b.received_at) - queueDateMs(a.received_at);
      if (byDate !== 0) return byDate;
      const an = newOvfIds.has(a.ovf_id) ? 0 : 1;
      const bn = newOvfIds.has(b.ovf_id) ? 0 : 1;
      return an - bn;
    });
  }, [enriched, filter, newOvfIds, query]);

  const selectedCombineRows = useMemo(
    () =>
      filtered.filter(
        (row) =>
          selectedOvfIds.has(row.ovf_id) &&
          ovfEligibleForCombineCreatePo(row, pendingApprovalOrderIds),
      ),
    [filtered, selectedOvfIds, pendingApprovalOrderIds],
  );

  // Drop selections that are no longer eligible (e.g. PO was created after select).
  useEffect(() => {
    setSelectedOvfIds((current) => {
      if (current.size === 0) return current;
      const next = new Set<string>();
      for (const id of current) {
        const row = enriched.find((item) => item.ovf_id === id);
        if (row && ovfEligibleForCombineCreatePo(row, pendingApprovalOrderIds)) {
          next.add(id);
        }
      }
      return next.size === current.size ? current : next;
    });
  }, [enriched, pendingApprovalOrderIds]);

  function toggleOvfSelection(ovfId: string, checked: boolean) {
    setSelectedOvfIds((current) => {
      const next = new Set(current);
      if (checked) next.add(ovfId);
      else next.delete(ovfId);
      return next;
    });
  }

  function startCombinedCreatePo() {
    const ids = selectedCombineRows.map((row) => row.ovf_id);
    if (ids.length < 2) return;
    const [primary, ...rest] = ids;
    const qs = new URLSearchParams({ combine: rest.join(",") });
    router.push(`/procurement/scm/ovf/${primary}/po?${qs.toString()}`);
  }

  return (
    <ProcurementPage>
      <PageHeader
        title="SCM Queue"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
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
            <Link
              href="/procurement/orders"
              className={cn(
                buttonVariants({ size: "sm" }),
                "cursor-pointer transition-colors duration-200",
              )}
            >
              <ShoppingCart className="mr-1.5 size-3.5" />
              Purchase Orders
            </Link>
          </div>
        }
      />

      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <ProcurementKpiCard
          label="TOTAL OVF"
          value={String(kpis.total)}
          icon={ClipboardList}
          href="/procurement/scm"
        />
        <ProcurementKpiCard
          label="OPEN OVF"
          value={String(kpis.open)}
          tone="warning"
          icon={ShoppingCart}
          href="/procurement/scm?filter=open"
        />
        <ProcurementKpiCard
          label="DRAFT OVF"
          value={String(kpis.draft)}
          icon={CircleDashed}
          href="/procurement/scm?filter=draft"
        />
        <ProcurementKpiCard
          label="PARTIAL OVF"
          value={String(kpis.partial)}
          tone="warning"
          icon={CircleDashed}
          href="/procurement/scm?filter=partial"
        />
        <ProcurementKpiCard
          label="CLOSE OVF"
          value={String(kpis.close)}
          tone="success"
          icon={CircleCheckBig}
          href="/procurement/scm?filter=close"
        />
        <ProcurementKpiCard
          label="HOLD OVF"
          value={String(kpis.hold)}
          tone="danger"
          icon={PauseCircle}
          href="/procurement/scm?filter=hold"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {QUEUE_FILTERS.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => setFilter(chip.key)}
              className={cn(
                "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-200",
                filter === chip.key
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <div className="relative w-full max-w-xs sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search PO # or customer name…"
            aria-label="Search SCM queue"
            className="h-8 bg-card pl-8 shadow-none transition-colors duration-200"
          />
        </div>
      </div>

      {error ? <ProcurementErrorBanner>{error}</ProcurementErrorBanner> : null}

      {selectedCombineRows.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/80 px-3 py-2 text-sm text-sky-950">
          <p>
            <span className="font-semibold tabular-nums">{selectedCombineRows.length}</span>{" "}
            OVF{selectedCombineRows.length === 1 ? "" : "s"} selected
            {selectedCombineRows.length < 2
              ? " — select at least one more open or partial OVF."
              : " — only uncovered line items merge into one new purchase order."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 cursor-pointer transition-colors duration-200"
              onClick={() => setSelectedOvfIds(new Set())}
            >
              Clear
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
              disabled={selectedCombineRows.length < 2}
              onClick={startCombinedCreatePo}
            >
              <ShoppingCart className="size-3.5" aria-hidden />
              Create combined PO
            </Button>
          </div>
        </div>
      ) : null}

      <ProcurementListPanel id="procurement-list" className="scroll-mt-24">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2 font-bold">
                  <span className="sr-only">Select</span>
                </th>
                <th className="px-3 py-2 font-bold">OVF number</th>
                <th className="px-3 py-2 font-bold">Customer name</th>
                <th className="px-3 py-2 font-bold">OVF owner</th>
                <th className="px-3 py-2 font-bold">Customer pay terms</th>
                <th className="px-3 py-2 font-bold">Vendor pay terms</th>
                <th className="px-3 py-2 font-bold">OVF date</th>
                <th className="px-3 py-2 font-bold text-right">Customer amt</th>
                <th className="px-3 py-2 font-bold text-right">Vendor amt</th>
                <th className="px-3 py-2 font-bold">OVF status</th>
                <th className="px-3 py-2 font-bold">View OVF</th>
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-3 py-8 text-center text-muted-foreground">
                    Loading SCM queue…
                  </td>
                </tr>
              ) : null}
              {!loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-3 py-8 text-center text-muted-foreground">
                    {query.trim()
                      ? "No queue rows match your search."
                      : filter === "open"
                        ? "No open OVFs awaiting Create PO."
                        : filter === "draft"
                          ? "No OVFs with draft purchase orders only."
                          : filter === "partial"
                            ? "No OVFs with partial Create PO coverage."
                            : filter === "close"
                              ? "No closed OVFs (all Create PO done) in the queue."
                              : filter === "hold"
                                ? "No held (cancelled) POs in the queue."
                                : "No OVFs shared to SCM yet. Share an approved OVF from CRM Sales."}
                  </td>
                </tr>
              ) : null}
              {filtered.map((row) => {
                const ovfStatus = row.ovf_status;
                const canCombine = ovfEligibleForCombineCreatePo(
                  row,
                  pendingApprovalOrderIds,
                );
                const isSelected = selectedOvfIds.has(row.ovf_id);
                return (
                  <tr
                    key={row.ovf_id}
                    role="link"
                    tabIndex={0}
                    onClick={() => router.push(`/procurement/scm/ovf/${row.ovf_id}`)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        router.push(`/procurement/scm/ovf/${row.ovf_id}`);
                      }
                    }}
                    className={cn(
                      "cursor-pointer border-b border-border/70 transition-colors duration-150 hover:bg-muted/30",
                      isSelected && "bg-sky-50/70",
                    )}
                  >
                    <td
                      className="px-3 py-2"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        className="size-3.5 cursor-pointer accent-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
                        checked={isSelected}
                        disabled={!canCombine}
                        title={
                          canCombine
                            ? "Select to combine uncovered lines into one new PO"
                            : "Only open or partial OVFs with remaining Create PO demand can be combined"
                        }
                        aria-label={`Select OVF ${row.ovf_no || row.customer_name || row.ovf_id}`}
                        onChange={(event) =>
                          toggleOvfSelection(row.ovf_id, event.target.checked)
                        }
                      />
                    </td>
                    <td className="px-3 py-2 font-medium tabular-nums">
                      {(row.ovf_no || "").trim() || "-"}
                    </td>
                    <td className="px-3 py-2">{row.customer_name || "-"}</td>
                    <td className="px-3 py-2">{row.owner_name || "-"}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {payTermsLabel(row.customer_payment_days)}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {payTermsLabel(row.vendor_payment_days)}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">
                      {formatReceivedDate(row.received_at)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatInr(row.customer_total || 0)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatInr(row.vendor_total || 0)}
                    </td>
                    <td className="px-3 py-2">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <OvfStatusBadge status={ovfStatus} />
                        {row.stock_fulfillment_status === "complete" ? (
                          <Badge
                            variant="outline"
                            className="border-emerald-300 bg-emerald-50 font-medium text-emerald-900"
                          >
                            Stock complete
                          </Badge>
                        ) : row.stock_fulfillment_status === "partial" ? (
                          <Badge
                            variant="outline"
                            className="border-amber-300 bg-amber-50 font-medium text-amber-900"
                          >
                            Partial stock
                          </Badge>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-2" onClick={(event) => event.stopPropagation()}>
                      <Link
                        href={`/procurement/scm/ovf/${row.ovf_id}`}
                        className={cn(
                          buttonVariants({ size: "sm", variant: "outline" }),
                          "cursor-pointer transition-colors duration-200",
                        )}
                      >
                        View OVF
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </ProcurementListPanel>
    </ProcurementPage>
  );
}
