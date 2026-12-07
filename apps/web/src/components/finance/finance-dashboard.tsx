"use client";

import { useCallback, useEffect, useState } from "react";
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
import {
  CashFlowChart,
  PAID_COLOR,
  RECEIVED_COLOR,
  SettledDonut,
} from "@/components/finance/finance-dashboard-charts";
import { formatInrCompact } from "@/components/finance/obligations/obligations-format";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorBanner } from "@/components/shared/error-banner";
import { KpiCard, KpiStrip } from "@/components/shared/kpi-card";
import { WorkspacePage, WorkspaceSection } from "@/components/shared/workspace-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import { getObligationSummary, type ObligationSummary } from "@/services/obligations-service";

function Skeleton({ height = "h-10", rows = 3 }: { height?: string; rows?: number }) {
  return (
    <div className="space-y-2" aria-hidden>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className={cn(height, "animate-pulse rounded-lg bg-muted motion-reduce:animate-none")} />
      ))}
    </div>
  );
}

export function FinanceDashboard() {
  const [summary, setSummary] = useState<ObligationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSummary(await getObligationSummary());
      setError(null);
    } catch (err) {
      setSummary(null);
      setError(`Summary: ${formatApiError(err, "could not be loaded")}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rec = summary?.receivables;
  const pay = summary?.payables;
  const hasFlow = (summary?.monthly ?? []).some((month) => month.paid > 0 || month.received > 0);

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
        <WorkspaceSection title="Customers" subtitle="How much of the billed amount is received" icon={PieChart}>
          {loading ? (
            <Skeleton height="h-[150px]" rows={1} />
          ) : (
            <SettledDonut
              settled={rec?.settled_amount ?? 0}
              pending={rec?.outstanding_amount ?? 0}
              settledLabel="Received"
              settledColor={RECEIVED_COLOR}
              pendingLabel="To receive"
            />
          )}
        </WorkspaceSection>
        <WorkspaceSection title="Vendors" subtitle="How much of the bills is paid" icon={PieChart}>
          {loading ? (
            <Skeleton height="h-[150px]" rows={1} />
          ) : (
            <SettledDonut
              settled={pay?.settled_amount ?? 0}
              pending={pay?.outstanding_amount ?? 0}
              settledLabel="Paid"
              settledColor={PAID_COLOR}
              pendingLabel="To pay"
            />
          )}
        </WorkspaceSection>
      </div>

      <WorkspaceSection
        title="Monthly cash flow"
        subtitle="Received from customers and paid to vendors, last 6 months"
        icon={BarChart3}
      >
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
