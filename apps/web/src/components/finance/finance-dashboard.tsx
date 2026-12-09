"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Banknote,
  HandCoins,
  PieChart,
  Receipt,
  RefreshCw,
  Wallet,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { CashFlowChart } from "@/components/finance/finance-dashboard-charts";
import { PartyDrilldownPanel } from "@/components/finance/finance-dashboard-party-drilldown";
import { formatInrCompact } from "@/components/finance/obligations/obligations-format";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorBanner } from "@/components/shared/error-banner";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage, WorkspaceSection } from "@/components/shared/workspace-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  getObligationSummary,
  type ObligationDateRange,
  type ObligationSummary,
} from "@/services/obligations-service";

function Skeleton({ height = "h-10", rows = 3 }: { height?: string; rows?: number }) {
  return (
    <div className="space-y-2" aria-hidden>
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className={cn(height, "animate-pulse rounded-lg bg-muted motion-reduce:animate-none")}
        />
      ))}
    </div>
  );
}

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDisplayDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function FinanceDashboard() {
  const [summary, setSummary] = useState<ObligationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const range = useMemo<ObligationDateRange | undefined>(() => {
    if (!fromDate && !toDate) return undefined;
    return {
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    };
  }, [fromDate, toDate]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await getObligationSummary(range));
      setError(null);
    } catch (err) {
      setSummary(null);
      setError(`Summary: ${formatApiError(err, "could not be loaded")}`);
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  const rec = summary?.receivables;
  const pay = summary?.payables;
  const hasFlow = (summary?.monthly ?? []).some((month) => month.paid > 0 || month.received > 0);

  const rangeHint = useMemo(() => {
    if (fromDate && toDate) {
      return `${formatDisplayDate(fromDate)} → ${formatDisplayDate(toDate)}`;
    }
    if (fromDate) return `${formatDisplayDate(fromDate)} → today`;
    if (toDate) return formatDisplayDate(toDate);
    return "All dates (as of today)";
  }, [fromDate, toDate]);

  const cashFlowSubtitle = useMemo(() => {
    if (fromDate || toDate) {
      return `Received and paid for ${rangeHint}`;
    }
    return "Received from customers and paid to vendors, last 6 months";
  }, [fromDate, rangeHint, toDate]);

  function applyToday() {
    const today = todayIso();
    setFromDate(today);
    setToDate(today);
  }

  function clearDates() {
    setFromDate("");
    setToDate("");
  }

  return (
    <WorkspacePage>
      <PageHeader
        title="Finance Dashboard"
        description="Money received from customers and paid to vendors, and what is still to come."
        actions={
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
        }
      />

      {error ? (
        <ErrorBanner onRetry={() => void load()} retrying={loading}>
          {error}
        </ErrorBanner>
      ) : null}

      <section
        className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:p-4"
        aria-label="Dashboard date filter"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end sm:gap-3">
          <div className="space-y-1">
            <Label htmlFor="finance-dash-from" className="text-xs text-muted-foreground">
              From date
            </Label>
            <Input
              id="finance-dash-from"
              type="date"
              value={fromDate}
              max={toDate || undefined}
              onChange={(event) => setFromDate(event.target.value)}
              className="h-9 w-full cursor-pointer font-mono text-sm transition-colors duration-200 sm:w-[11.5rem]"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="finance-dash-to" className="text-xs text-muted-foreground">
              To date
            </Label>
            <Input
              id="finance-dash-to"
              type="date"
              value={toDate}
              min={fromDate || undefined}
              onChange={(event) => setToDate(event.target.value)}
              className="h-9 w-full cursor-pointer font-mono text-sm transition-colors duration-200 sm:w-[11.5rem]"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-9 cursor-pointer transition-colors duration-150"
              onClick={applyToday}
            >
              Today
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-9 cursor-pointer transition-colors duration-150"
              onClick={clearDates}
              disabled={!fromDate && !toDate}
            >
              Clear
            </Button>
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground sm:text-right">
          Showing: <span className="font-medium text-foreground">{rangeHint}</span>
          <span className="block sm:inline sm:before:content-['·_']">
            Received / Paid = cash in range · Receivable / Payable = open as of end date
          </span>
        </p>
      </section>

      <KpiStrip>
        <KpiCard
          label="Received"
          value={formatInrCompact(rec?.settled_amount ?? 0)}
          icon={Wallet}
          tone="success"
          href="/finance/accounts-receivable?settlement=settled"
          loading={loading}
        />
        <KpiCard
          label="Paid"
          value={formatInrCompact(pay?.settled_amount ?? 0)}
          icon={Banknote}
          tone="success"
          href="/finance/accounts-payable?settlement=settled"
          loading={loading}
        />
        <KpiCard
          label="Receivable"
          value={formatInrCompact(rec?.outstanding_amount ?? 0)}
          icon={HandCoins}
          href="/finance/accounts-receivable?settlement=open"
          loading={loading}
        />
        <KpiCard
          label="Payable"
          value={formatInrCompact(pay?.outstanding_amount ?? 0)}
          icon={Receipt}
          href="/finance/accounts-payable?settlement=open"
          loading={loading}
        />
      </KpiStrip>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceSection
          title="Customers"
          subtitle="Click a customer, then a PO / invoice — the pie updates at each step"
          icon={PieChart}
        >
          {loading ? (
            <Skeleton height="h-[180px]" rows={2} />
          ) : (
            <PartyDrilldownPanel
              kind="customer"
              dateRange={range}
              fallbackSettled={rec?.settled_amount ?? 0}
              fallbackPending={rec?.outstanding_amount ?? 0}
            />
          )}
        </WorkspaceSection>
        <WorkspaceSection
          title="Vendors"
          subtitle="Click a vendor, then a PO / GRN — the pie updates at each step"
          icon={PieChart}
        >
          {loading ? (
            <Skeleton height="h-[180px]" rows={2} />
          ) : (
            <PartyDrilldownPanel
              kind="vendor"
              dateRange={range}
              fallbackSettled={pay?.settled_amount ?? 0}
              fallbackPending={pay?.outstanding_amount ?? 0}
            />
          )}
        </WorkspaceSection>
      </div>

      <WorkspaceSection title="Monthly cash flow" subtitle={cashFlowSubtitle} icon={BarChart3}>
        {loading ? (
          <Skeleton height="h-[260px]" rows={1} />
        ) : hasFlow && summary ? (
          <CashFlowChart data={summary.monthly} />
        ) : (
          <EmptyState
            title="No payments or receipts yet"
            description="Use Paid or Received on the Accounts pages to record them, with the proof document."
            compact
          />
        )}
      </WorkspaceSection>
    </WorkspacePage>
  );
}
