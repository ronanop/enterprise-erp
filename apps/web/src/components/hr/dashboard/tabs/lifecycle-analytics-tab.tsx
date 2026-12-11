"use client";

import Link from "next/link";
import { UserMinus, UserPlus, Users, UserX } from "lucide-react";

import {
  ChartHeightContext,
  PremiumBarChart,
  PremiumLineChart,
  PremiumProgressBars,
} from "@/components/hr/dashboard/hr-analytics-charts";
import {
  ChartFrame,
  DashboardKpiCard,
  PeriodSelector,
  sliceNamed,
  TabSectionHeader,
  type AnalyticsPeriod,
} from "@/components/hr/dashboard/dashboard-shared";
import { sumNamed } from "@/components/hr/dashboard/dashboard-tab-analytics-service";
import type { HrExecutiveDashboard } from "@/types/hr-executive-dashboard";

type Props = {
  data: HrExecutiveDashboard | null;
  period: AnalyticsPeriod;
  onPeriodChange: (p: AnalyticsPeriod) => void;
};

export function LifecycleAnalyticsTab({ data, period, onPeriodChange }: Props) {
  const stats = data?.stats;
  const charts = data?.charts;

  const employeeGrowth = sliceNamed(charts?.employeeGrowth ?? [], period);
  const attritionByMonth = sliceNamed(charts?.attritionByMonth ?? [], period);
  const attritionByDepartment = charts?.attritionByDepartment ?? [];
  const attritionByReason = charts?.attritionByReason ?? [];
  const attritionTrend = sliceNamed(charts?.attritionTrend ?? [], period);
  const onboardingProgress = charts?.onboardingProgress ?? [];

  const resignations = sumNamed(attritionByMonth);

  return (
    <div className="space-y-6">
      <TabSectionHeader
        title="Employee lifecycle"
        subtitle="Joiners, exits, notice, and onboarding"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <PeriodSelector value={period} onChange={onPeriodChange} />
            <Link
              href="/hr/workforce"
              className="text-xs font-semibold text-emerald-700 transition-colors duration-150 hover:underline"
            >
              Workforce
            </Link>
          </div>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <DashboardKpiCard
          label="Active employees"
          value={stats?.activeEmployees ?? stats?.totalEmployees ?? 0}
          icon={Users}
          href="/hr/workforce"
          index={0}
        />
        <DashboardKpiCard label="New joiners" value={stats?.newJoiners ?? 0} icon={UserPlus} href="/hr/onboarding" index={1} />
        <DashboardKpiCard label="Resignations" value={resignations} icon={UserMinus} href="/hr/separation" index={2} />
        <DashboardKpiCard label="On notice" value={stats?.onNoticePeriod ?? 0} icon={UserX} href="/hr/separation" index={3} />
        <DashboardKpiCard label="Completed exits" value={resignations} icon={UserMinus} href="/hr/separation" index={4} />
      </div>

      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <ChartFrame href="/hr/workforce" hrefLabel="Open workforce">
            <PremiumBarChart title="Joining / headcount trend" data={employeeGrowth} showValues />
          </ChartFrame>
          <ChartFrame href="/hr/separation" hrefLabel="Open separation">
            <PremiumBarChart title="Resignations by month" data={attritionByMonth} showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumLineChart title="Attrition %" data={attritionTrend} />
          </ChartFrame>
          <ChartFrame>
            <PremiumProgressBars title="Onboarding progress" data={onboardingProgress} />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>

      <TabSectionHeader
        title="Attrition · employees leaving"
        subtitle="From completed separations and resigned / inactive employees"
      />
      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
          <ChartFrame>
            <PremiumBarChart title="Month wise" data={attritionByMonth} showValues />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Department wise"
              data={attritionByDepartment}
              layout="vertical"
              showValues
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Reason wise"
              data={attritionByReason}
              layout="vertical"
              showValues
            />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>
    </div>
  );
}