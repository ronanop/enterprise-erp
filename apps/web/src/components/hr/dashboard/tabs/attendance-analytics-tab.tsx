"use client";

import Link from "next/link";
import {
  AlertCircle,
  Clock,
  ClipboardCheck,
  Fingerprint,
  Home,
  Timer,
  UserCheck,
} from "lucide-react";

import {
  ChartHeightContext,
  PremiumAttendanceCompareChart,
  PremiumBarChart,
  PremiumDonutChart,
  PremiumStackedBarChart,
} from "@/components/hr/dashboard/hr-analytics-charts";
import {
  ChartFrame,
  DashboardKpiCard,
  TabEmptyState,
  TabLoadingState,
  TabSectionHeader,
} from "@/components/hr/dashboard/dashboard-shared";
import type { AttendanceTabData } from "@/components/hr/dashboard/dashboard-tab-analytics-service";
import type { HrDashboardCharts } from "@/types/hr-executive-dashboard";

type Props = {
  tabData: AttendanceTabData | null | undefined;
  charts?: HrDashboardCharts;
  loading?: boolean;
};

export function AttendanceAnalyticsTab({ tabData, charts, loading }: Props) {
  if (loading && !tabData) {
    return <TabLoadingState label="Loading attendance analytics…" />;
  }
  if (!tabData) {
    return (
      <TabEmptyState
        title="No attendance data"
        description="Open Attendance from the sidebar or refresh the dashboard."
      />
    );
  }

  const todayKpi = tabData.today.kpis;
  const monthKpi = tabData.month.kpis;
  const statusDonut = tabData.today.statusMix.map((r) => ({ label: r.label, value: r.value }));

  return (
    <div className="space-y-6">
      <TabSectionHeader
        title="Attendance analytics"
        subtitle="Today's snapshot and month-to-date patterns"
        action={
          <Link
            href="/hr/time"
            className="text-xs font-semibold text-emerald-700 transition-colors duration-150 hover:underline"
          >
            Open attendance
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <DashboardKpiCard label="Attendance %" value={`${todayKpi.attendancePct}%`} icon={UserCheck} index={0} />
        <DashboardKpiCard label="Late arrivals" value={todayKpi.late} icon={Clock} index={1} />
        <DashboardKpiCard label="Early checkout" value={todayKpi.earlyCheckout} icon={Timer} index={2} />
        <DashboardKpiCard label="Missing punches" value={todayKpi.missingPunch} icon={Fingerprint} index={3} />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <DashboardKpiCard label="WFH today" value={todayKpi.wfh} icon={Home} href="/hr/time" index={0} />
        <DashboardKpiCard label="Avg hours (MTD)" value={monthKpi.avgHours} icon={Clock} index={1} />
        <DashboardKpiCard
          label="Pending regularization"
          value={tabData.pendingRegularization}
          icon={AlertCircle}
          href="/hr/ess-inbox"
          index={2}
        />
        <DashboardKpiCard label="Present today" value={todayKpi.present} icon={ClipboardCheck} href="/hr/time" index={3} />
      </div>

      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <ChartFrame>
            <PremiumDonutChart title="Today — status mix" data={statusDonut} />
          </ChartFrame>
          <ChartFrame href="/hr/time?tab=list" hrefLabel="Open attendance">
            <PremiumAttendanceCompareChart
              title="Daily present trend"
              subtitle="From executive dashboard · this month vs last month"
              data={charts?.attendanceCompare ?? []}
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumStackedBarChart
              title="Monthly attendance stack"
              subtitle="Month to date"
              data={charts?.attendanceStacked ?? []}
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Working hours distribution"
              data={tabData.hoursDistribution}
              layout="vertical"
              showValues
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Department attendance %"
              data={tabData.deptAttendancePct}
              layout="vertical"
              showValues
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart title="By shift (MTD)" data={tabData.byShift} layout="vertical" showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="By location (MTD)"
              data={tabData.byLocation}
              layout="vertical"
              showValues
            />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>
    </div>
  );
}