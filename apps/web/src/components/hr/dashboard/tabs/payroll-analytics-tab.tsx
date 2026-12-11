"use client";

import Link from "next/link";
import { Banknote, Building2, Landmark, Receipt, Wallet } from "lucide-react";

import {
  ChartHeightContext,
  PremiumBarChart,
  PremiumDonutChart,
} from "@/components/hr/dashboard/hr-analytics-charts";
import {
  ChartFrame,
  DashboardKpiCard,
  TabEmptyState,
  TabLoadingState,
  TabSectionHeader,
} from "@/components/hr/dashboard/dashboard-shared";
import type { PayrollTabData } from "@/components/hr/dashboard/dashboard-tab-analytics-service";

type Props = {
  tabData: PayrollTabData | null | undefined;
  loading?: boolean;
};

export function PayrollAnalyticsTab({ tabData, loading }: Props) {
  if (loading && !tabData) {
    return <TabLoadingState label="Loading payroll analytics…" />;
  }
  if (!tabData || tabData.totals.employeeCount === 0) {
    return (
      <TabEmptyState
        title="No payroll run data for this month"
        description="Process a payroll run or open Payroll to review structures and runs."
      />
    );
  }

  const { totals, formatted, statusMix, monthlyTrend, monthLabel } = tabData;

  return (
    <div className="space-y-6">
      <TabSectionHeader
        title="Payroll analytics"
        subtitle={`Cycle: ${monthLabel}`}
        action={
          <Link
            href="/hr/payroll"
            className="text-xs font-semibold text-emerald-700 transition-colors duration-150 hover:underline"
          >
            Open payroll
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <DashboardKpiCard label="Total gross" value={formatted.gross} icon={Wallet} index={0} />
        <DashboardKpiCard label="Total net" value={formatted.net} icon={Banknote} index={1} />
        <DashboardKpiCard label="Employer PF" value={formatted.employerPf} icon={Landmark} index={2} />
        <DashboardKpiCard label="TDS" value={formatted.tds} icon={Receipt} index={3} />
        <DashboardKpiCard label="Payroll cost" value={formatted.payrollCost} icon={Building2} index={4} />
      </div>

      <ChartHeightContext.Provider value={268}>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <ChartFrame>
            <PremiumDonutChart
              title="Earnings components"
              data={totals.componentDistribution}
            />
          </ChartFrame>
          <ChartFrame>
            <PremiumDonutChart title="Payroll run status" data={statusMix} />
          </ChartFrame>
          <ChartFrame>
            <PremiumBarChart
              title="Net pay by department"
              data={totals.deptExpenditure}
              layout="vertical"
              showValues
            />
          </ChartFrame>
          <ChartFrame href="/hr/payroll" hrefLabel="View runs">
            <PremiumBarChart title="Monthly net trend" data={monthlyTrend} showValues />
          </ChartFrame>
        </div>
      </ChartHeightContext.Provider>
    </div>
  );
}