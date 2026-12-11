"use client";

import Link from "next/link";
import { CalendarCheck, CalendarClock, CalendarX, CheckCircle2, Users } from "lucide-react";

import {
  ChartHeightContext,
  PremiumBarChart,
  PremiumDonutChart,
  PremiumMultiLineChart,
} from "@/components/hr/dashboard/hr-analytics-charts";
import {
  ChartFrame,
  DashboardKpiCard,
  PeriodSelector,
  sliceLeave,
  TabEmptyState,
  TabLoadingState,
  TabSectionHeader,
  type AnalyticsPeriod,
} from "@/components/hr/dashboard/dashboard-shared";
import type { LeaveTabData } from "@/components/hr/dashboard/dashboard-tab-analytics-service";
import type { HrDashboardCharts } from "@/types/hr-executive-dashboard";

type Props = {
  tabData: LeaveTabData | null | undefined;
  charts?: HrDashboardCharts;
  period: AnalyticsPeriod;
  onPeriodChange: (p: AnalyticsPeriod) => void;
  loading?: boolean;
};

export function LeaveAnalyticsTab({
  tabData,
  charts,
  period,
  onPeriodChange,
  loading,
}: Props) {
  if (loading && !tabData) {
    return <TabLoadingState label="Loading leave analytics…" />;
  }
  if (!tabData) {
    return (
      <TabEmptyState
        title="No leave data"
        description="Leave requests will appear after employees apply for leave."
      />
    );
  }

  const { kpis, byType, byStatus, byDept, monthlyTrend, balanceSummary, upcomingApproved } = tabData;
  const leaveTrendByType = sliceLeave(charts?.leaveTrendByType ?? [], period);

  return (
    <div className="space-y-6">
      <TabSectionHeader
        title="Leave analytics"
        subtitle="Requests, balances, and upcoming time off"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <PeriodSelector value={period} onChange={onPeriodChange} />
            <Link
              href="/hr/leave"
              className="text-xs font-semibold text-emerald-700 transition-colors duration-150 hover:underline"
            >
              Open leave
            </Link>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <DashboardKpiCard label="Total requests" value={kpis.total} icon={Users} index={0} />
        <DashboardKpiCard label="Approved" value={kpis.approved} icon={CheckCircle2} index={1} />
        <DashboardKpiCard label="Pending" value={kpis.pending} icon={CalendarClock} index={2} />
        <DashboardKpiCard label="Rejected" value={kpis.rejected} icon={CalendarX} index={3} />
        <DashboardKpiCard
          label="On leave today"
          value={kpis.onLeaveToday}
          icon={CalendarCheck}
          href="/hr/leave?view=on-leave-today"
          index={4}
        />
      </div>

      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <ChartFrame>
            <PremiumDonutChart title="Leave type distribution" data={byType} />
          </ChartFrame>
          <ChartFrame>
            <PremiumDonutChart title="Request status" data={byStatus} />
          </ChartFrame>
          <ChartFrame>
            <PremiumMultiLineChart title="Leave by type (monthly trend)" data={leaveTrendByType} />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart title="Leave days by month" data={monthlyTrend} showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart title="Requests by department" data={byDept} layout="vertical" showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Available balance (aggregate)"
              data={balanceSummary}
              layout="vertical"
              showValues
            />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>

      <section className="rounded-2xl border border-border/70 bg-card shadow-sm">
        <div className="border-b border-border/70 px-4 py-3">
          <h3 className="text-sm font-semibold">Upcoming approved leave</h3>
          <p className="text-[11px] text-muted-foreground">Next approved requests starting today or later</p>
        </div>
        {upcomingApproved.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">No upcoming approved leave</p>
        ) : (
          <ul className="divide-y divide-border/70">
            {upcomingApproved.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1 font-medium">{r.employeeName || r.employeeCode}</span>
                <span className="text-xs text-muted-foreground">{r.leaveTypeName}</span>
                <span className="tabular-nums text-xs">
                  {r.fromDate} → {r.toDate}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}