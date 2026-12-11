"use client";

import Link from "next/link";
import { FileStack, ShieldAlert, ShieldCheck, ShieldX, Activity } from "lucide-react";

import {
  ChartHeightContext,
  PremiumBarChart,
  PremiumLineChart,
} from "@/components/hr/dashboard/hr-analytics-charts";
import {
  ChartFrame,
  DashboardKpiCard,
  TabEmptyState,
  TabLoadingState,
  TabSectionHeader,
} from "@/components/hr/dashboard/dashboard-shared";
import type { AuditTabData } from "@/components/hr/dashboard/dashboard-tab-analytics-service";

type Props = {
  tabData: AuditTabData | null | undefined;
  loading?: boolean;
};

export function AuditAnalyticsTab({ tabData, loading }: Props) {
  if (loading && !tabData) {
    return <TabLoadingState label="Loading audit data…" />;
  }
  if (!tabData) {
    return <TabEmptyState title="Audit data unavailable" description="Refresh the dashboard to retry." />;
  }

  if (tabData.permissionDenied) {
    return (
      <TabEmptyState
        title="Audit access required"
        description="You need foundation.audit:read permission to view audit logs. Ask an administrator to grant access."
      />
    );
  }

  const { kpis, byModule, dailyTrend, monthlyTrend, recentCritical, documentCount } = tabData;

  return (
    <div className="space-y-6">
      <TabSectionHeader
        title="Audit & compliance"
        subtitle="Platform audit trail and document coverage"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <DashboardKpiCard label="Total events" value={kpis.totalEvents} icon={Activity} index={0} />
        <DashboardKpiCard label="Successful" value={kpis.successful} icon={ShieldCheck} index={1} />
        <DashboardKpiCard label="Failed / denied" value={kpis.failed} icon={ShieldX} index={2} />
        <DashboardKpiCard
          label="Security signals"
          value={kpis.unauthorizedAttempts}
          icon={ShieldAlert}
          index={3}
        />
      </div>

      <div className="rounded-xl border border-border/70 bg-muted/20 px-4 py-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileStack className="size-4 text-emerald-700" />
            <span className="font-medium">Employee document records</span>
          </div>
          <span className="tabular-nums text-muted-foreground">
            {documentCount == null
              ? "Count unavailable from API"
              : `${documentCount.toLocaleString("en-IN")} on file`}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Verification workflows use HR employee-documents; counts are from live API when permitted.
        </p>
        <Link
          href="/hr/edoc"
          className="mt-2 inline-flex text-xs font-semibold text-emerald-700 hover:underline"
        >
          Open eDoc
        </Link>
      </div>

      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <ChartFrame>
            <PremiumBarChart title="Events by module" data={byModule} layout="vertical" showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumLineChart title="Daily event trend" data={dailyTrend} />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart title="Monthly event volume" data={monthlyTrend} showValues />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>

      <section className="rounded-2xl border border-border/70 bg-card shadow-sm">
        <div className="border-b border-border/70 px-4 py-3">
          <h3 className="text-sm font-semibold">Recent critical activity</h3>
          <p className="text-[11px] text-muted-foreground">Deletes, failures, and security-related operations</p>
        </div>
        {recentCritical.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">No critical events in recent logs</p>
        ) : (
          <div className="max-h-[360px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-card text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border/70">
                  <th className="px-4 py-2 font-semibold">When</th>
                  <th className="px-4 py-2 font-semibold">Module</th>
                  <th className="px-4 py-2 font-semibold">Operation</th>
                </tr>
              </thead>
              <tbody>
                {recentCritical.map((row) => (
                  <tr key={row.id} className="border-b border-border/50">
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-muted-foreground">
                      {row.performed_at.slice(0, 19).replace("T", " ")}
                    </td>
                    <td className="px-4 py-2.5">{row.entity_name}</td>
                    <td className="px-4 py-2.5 font-medium">{row.operation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}