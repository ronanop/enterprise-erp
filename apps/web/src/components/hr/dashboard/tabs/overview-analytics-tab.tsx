"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Briefcase,
  Building2,
  CalendarDays,
  ChevronRight,
  LayoutGrid,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

import {
  ChartHeightContext,
  PremiumAttendanceCompareChart,
  PremiumBarChart,
  PremiumDonutChart,
  PremiumMultiLineChart,
} from "@/components/hr/dashboard/hr-analytics-charts";
import { Button } from "@/components/ui/button";
import {
  AttendanceBar,
  ChartFrame,
  DashboardKpiCard,
  DashboardListBox,
  EventRow,
  HolidayRow,
  PeriodSelector,
  QUICK_ACTIONS,
  sliceLeave,
  sliceNamed,
  TabSectionHeader,
  type AnalyticsPeriod,
} from "@/components/hr/dashboard/dashboard-shared";
import type { CalendarEvent, HrExecutiveDashboard } from "@/types/hr-executive-dashboard";
import { sumNamed } from "@/components/hr/dashboard/dashboard-tab-analytics-service";

type Props = {
  data: HrExecutiveDashboard | null;
  period: AnalyticsPeriod;
  onPeriodChange: (p: AnalyticsPeriod) => void;
  upcomingEvents: CalendarEvent[];
  upcomingHolidays: CalendarEvent[];
  chartsLoading?: boolean;
  openEmployeeList: (
    kind: "department" | "location" | "gender",
    label: string,
    count: number,
  ) => void;
  onNavigateTab: (tab: "lifecycle") => void;
};

export function OverviewAnalyticsTab({
  data,
  period,
  onPeriodChange,
  upcomingEvents,
  upcomingHolidays,
  chartsLoading,
  openEmployeeList,
  onNavigateTab,
}: Props) {
  const router = useRouter();
  const stats = data?.stats;
  const charts = data?.charts;

  const departmentWise = charts?.departmentWise ?? [];
  const locationWise = charts?.locationWise ?? [];
  const employeeGrowth = sliceNamed(charts?.employeeGrowth ?? [], period);
  const attendanceCompare = charts?.attendanceCompare ?? [];
  const leaveTrendByType = sliceLeave(charts?.leaveTrendByType ?? [], period);
  const attritionByMonth = sliceNamed(charts?.attritionByMonth ?? [], period);
  const attritionByDepartment = charts?.attritionByDepartment ?? [];
  const exitTotal = sumNamed(attritionByMonth);
  const topDept = [...attritionByDepartment].sort((a, b) => b.value - a.value)[0];

  return (
    <div className="space-y-7">
      <section className="grid auto-rows-fr grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <DashboardListBox
          title="Upcoming Events"
          subtitle="Birthdays and work anniversaries"
          headerHref="/hr/workforce"
          headerLabel="View all"
        >
          {upcomingEvents.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No upcoming events</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {upcomingEvents.slice(0, 4).map((e) => (
                <EventRow key={e.id} event={e} />
              ))}
            </ul>
          )}
        </DashboardListBox>

        <DashboardListBox title="Quick Actions" subtitle="Common HR actions" icon={LayoutGrid}>
          <div className="grid grid-cols-2 content-stretch gap-2">
            {QUICK_ACTIONS.map((a) => {
              const Icon = a.icon;
              return (
                <Link
                  key={a.href + a.label}
                  href={a.href}
                  className="flex min-h-[2.75rem] cursor-pointer items-center gap-2 rounded-xl bg-emerald-50/80 px-3 py-2 transition-colors duration-150 hover:bg-emerald-100"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-white text-emerald-700 shadow-sm ring-1 ring-emerald-100">
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1 text-left text-xs font-medium leading-snug text-foreground">
                    {a.label}
                  </span>
                </Link>
              );
            })}
          </div>
        </DashboardListBox>

        <DashboardListBox
          title="Holiday Calendar"
          subtitle="Upcoming holidays"
          headerHref="/hr/setup?section=leave"
          headerLabel="View all"
        >
          {upcomingHolidays.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No upcoming holidays</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {upcomingHolidays.slice(0, 4).map((e) => (
                <HolidayRow key={e.id} event={e} />
              ))}
            </ul>
          )}
        </DashboardListBox>

        <DashboardListBox
          title="Today's Attendance"
          subtitle={new Date().toLocaleDateString("en-IN", {
            weekday: "long",
            day: "numeric",
            month: "short",
          })}
          icon={CalendarDays}
          footerHref="/hr/time"
          footerLabel="View attendance details"
        >
          <div className="flex h-full flex-col justify-between gap-2">
            <AttendanceBar
              label="Present"
              value={stats?.presentToday ?? 0}
              icon={UserCheck}
              tone="bg-emerald-50 text-emerald-800"
              href="/hr/time?tab=list&stats=present"
            />
            <AttendanceBar
              label="Absent"
              value={stats?.absentToday ?? 0}
              icon={UserX}
              tone="bg-rose-50 text-rose-800"
              href="/hr/time?tab=list&stats=absent"
            />
            <AttendanceBar
              label="On Leave"
              value={stats?.onLeave ?? 0}
              icon={CalendarDays}
              tone="bg-sky-50 text-sky-800"
              href="/hr/leave?view=on-leave-today"
            />
          </div>
        </DashboardListBox>
      </section>

      <section>
        <TabSectionHeader title="Key Metrics" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <DashboardKpiCard label="Headcount" value={stats?.totalEmployees ?? 0} icon={Users} href="/hr/workforce" index={0} />
          <DashboardKpiCard label="On leave today" value={stats?.onLeave ?? 0} icon={CalendarDays} href="/hr/leave?view=on-leave-today" index={1} />
          <DashboardKpiCard label="Open roles" value={stats?.openPositions ?? 0} icon={Briefcase} href="/hr/recruitment" index={2} />
          <DashboardKpiCard
            label="Onboarding in process"
            value={stats?.onboardingInProcess ?? 0}
            icon={UserPlus}
            href="/hr/onboarding"
            index={3}
          />
        </div>
      </section>

      <section className="space-y-4">
        <TabSectionHeader
          title="HR Analytics"
          action={<PeriodSelector value={period} onChange={onPeriodChange} />}
        />

        {chartsLoading ? (
          <p className="text-sm text-muted-foreground">Loading charts…</p>
        ) : null}

        <ChartHeightContext.Provider value={210}>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <ChartFrame compact>
              <PremiumBarChart
                title="Department-wise Employees"
                data={departmentWise}
                layout="vertical"
                showValues
                clickHint="Click a bar to open the employee list"
                onBarClick={(label, value) => openEmployeeList("department", label, value)}
              />
            </ChartFrame>
            <ChartFrame compact>
              <PremiumBarChart
                title="Location-wise Employees"
                data={locationWise}
                layout="vertical"
                showValues
                clickHint="Click a bar to open the employee list"
                onBarClick={(label, value) => openEmployeeList("location", label, value)}
              />
            </ChartFrame>
          </div>
        </ChartHeightContext.Provider>

        <ChartHeightContext.Provider value={268}>
          <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-2">
            <ChartFrame>
              <PremiumDonutChart
                title="Gender Diversity"
                data={charts?.genderDiversity ?? []}
                clickHint="Click a slice or legend to open employees"
                onSliceClick={(label, value) => openEmployeeList("gender", label, value)}
              />
            </ChartFrame>
            <ChartFrame href="/hr/workforce" hrefLabel="Open workforce">
              <PremiumBarChart
                title="Headcount Trend"
                data={employeeGrowth}
                showValues
                clickHint="Open workforce directory"
                onBarClick={() => router.push("/hr/workforce")}
              />
            </ChartFrame>
            <ChartFrame href="/hr/time?tab=list" hrefLabel="Open attendance">
              <PremiumAttendanceCompareChart
                title="Attendance Trend"
                subtitle={`Present (incl. late / half day) · day 1–${new Date().getDate()} · This month vs last month`}
                data={attendanceCompare}
              />
            </ChartFrame>
            <ChartFrame href="/hr/leave" hrefLabel="Open leave">
              <PremiumMultiLineChart title="Leave by Type (monthly)" data={leaveTrendByType} />
            </ChartFrame>
          </div>
        </ChartHeightContext.Provider>

        <div className="relative mt-4 overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-rose-500 via-amber-400 to-emerald-500"
            aria-hidden
          />
          <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700 ring-1 ring-rose-100">
                  <UserMinus className="size-4" aria-hidden />
                </span>
                <div>
                  <h3 className="text-sm font-semibold tracking-tight">Attrition snapshot</h3>
                  <p className="text-[11px] text-muted-foreground">
                    Exits in selected period · full breakdown on Employee Lifecycle
                  </p>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                className="cursor-pointer rounded-xl bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => onNavigateTab("lifecycle")}
              >
                View lifecycle analytics
                <ChevronRight className="ml-1 size-3.5" />
              </Button>
              <Link
                href="/hr/separation"
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 transition-colors duration-150 hover:bg-emerald-100"
              >
                Open separation
                <ChevronRight className="size-3.5" />
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 border-t border-border/60 bg-muted/20 px-5 py-4 sm:grid-cols-3">
            {[
              {
                label: "Total exits",
                value: exitTotal.toLocaleString("en-IN"),
                hint: "Selected period",
                icon: UserMinus,
                tone: "bg-rose-50 text-rose-700 ring-rose-100",
              },
              {
                label: "On notice",
                value: (stats?.onNoticePeriod ?? 0).toLocaleString("en-IN"),
                hint: "Active notice period",
                icon: UserX,
                tone: "bg-amber-50 text-amber-700 ring-amber-100",
              },
              {
                label: "Top dept",
                value: topDept?.label ?? "—",
                hint:
                  topDept != null
                    ? `${topDept.value.toLocaleString("en-IN")} exit${topDept.value === 1 ? "" : "s"}`
                    : "No exits yet",
                icon: Building2,
                tone: "bg-sky-50 text-sky-700 ring-sky-100",
                truncate: true,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="flex items-center gap-3 rounded-xl border border-border/60 bg-card px-3.5 py-3 shadow-sm"
                >
                  <span
                    className={cn(
                      "flex size-10 shrink-0 items-center justify-center rounded-xl ring-1",
                      item.tone,
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      {item.label}
                    </p>
                    <p
                      className={cn(
                        "mt-0.5 font-semibold text-foreground",
                        item.truncate
                          ? "truncate text-sm"
                          : "text-2xl leading-none tabular-nums",
                      )}
                      title={item.truncate ? String(item.value) : undefined}
                    >
                      {item.value}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">{item.hint}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
