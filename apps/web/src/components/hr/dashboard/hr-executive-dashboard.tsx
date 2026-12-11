"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, RefreshCw, Search } from "lucide-react";

import { HrAuthBanner } from "@/components/hr/hr-primitives";
import {
  loadDashboardTabAnalytics,
  type DashboardTabAnalyticsCache,
} from "@/components/hr/dashboard/dashboard-tab-analytics-service";
import {
  DashboardTabSwitcher,
  type DashboardAnalyticsTabId,
} from "@/components/hr/dashboard/dashboard-tab-switcher";
import {
  initialsFromName,
  type AnalyticsPeriod,
} from "@/components/hr/dashboard/dashboard-shared";
import { AttendanceAnalyticsTab } from "@/components/hr/dashboard/tabs/attendance-analytics-tab";
import { AuditAnalyticsTab } from "@/components/hr/dashboard/tabs/audit-analytics-tab";
import { LeaveAnalyticsTab } from "@/components/hr/dashboard/tabs/leave-analytics-tab";
import { LifecycleAnalyticsTab } from "@/components/hr/dashboard/tabs/lifecycle-analytics-tab";
import { OverviewAnalyticsTab } from "@/components/hr/dashboard/tabs/overview-analytics-tab";
import { PayrollAnalyticsTab } from "@/components/hr/dashboard/tabs/payroll-analytics-tab";
import { SetupDrawer } from "@/components/hr/setup/setup-drawer";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { cn } from "@/lib/utils";
import {
  dashboardCacheScopeKey,
  greetingForHour,
  loadHrExecutiveDashboard,
  readDashboardCache,
  writeDashboardCache,
} from "@/services/hr-executive-dashboard-service";
import type {
  DashboardEmployeeBrief,
  DashboardRole,
  HrExecutiveDashboard,
} from "@/types/hr-executive-dashboard";
import { DASHBOARD_ROLE_LABELS } from "@/types/hr-executive-dashboard";

/** Flip to `true` to show Overview / Attendance / Payroll / … tab bar again. */
const SHOW_DASHBOARD_ANALYTICS_TABS = false;

function DashboardClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span>
        {now.toLocaleDateString("en-IN", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        })}
      </span>
      <span className="hidden sm:inline">·</span>
      <span className="font-mono tabular-nums">
        {now.toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })}
      </span>
    </div>
  );
}

function GreetingTitle({ role, displayName }: { role: DashboardRole; displayName?: string }) {
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    const id = window.setInterval(() => setHour(new Date().getHours()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
      {greetingForHour(new Date(2000, 0, 1, hour))}, {displayName ?? DASHBOARD_ROLE_LABELS[role]}
    </h1>
  );
}

export function HrExecutiveDashboardPage() {
  const router = useRouter();
  const { user: authUser } = useAuthUser();
  const cacheScope = dashboardCacheScopeKey(authUser?.id);
  const [data, setData] = useState<HrExecutiveDashboard | null>(() =>
    readDashboardCache(dashboardCacheScopeKey()),
  );
  const [loading, setLoading] = useState(() => !readDashboardCache(dashboardCacheScopeKey()));
  const [chartsLoading, setChartsLoading] = useState(
    () => !readDashboardCache(dashboardCacheScopeKey()),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [role, setRole] = useState<DashboardRole>("hr");
  const [query, setQuery] = useState("");
  const [period, setPeriod] = useState<AnalyticsPeriod>("last_6");
  const [analyticsTab, setAnalyticsTab] = useState<DashboardAnalyticsTabId>("overview");
  const [tabAnalytics, setTabAnalytics] = useState<DashboardTabAnalyticsCache>({});
  const [tabLoading, setTabLoading] = useState<DashboardAnalyticsTabId | null>(null);
  const [listDrill, setListDrill] = useState<{
    kind: "department" | "location" | "gender";
    label: string;
    count: number;
  } | null>(null);
  const [listSearch, setListSearch] = useState("");
  const dataRef = useRef(data);
  dataRef.current = data;

  const load = useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      const cached = readDashboardCache(cacheScope);
      const hasCached = Boolean(cached) || Boolean(dataRef.current);
      // Keep last API snapshot on screen while refreshing — never blank the dashboard.
      const silent = Boolean(opts?.silent) || hasCached;
      if (!silent) {
        setLoading(true);
        setChartsLoading(true);
      } else {
        setRefreshing(true);
        if (cached && !dataRef.current) setData(cached);
      }
      try {
        setRole("hr");
        // Cold start only: paint a lightweight core snapshot. Never write it to cache
        // or replace an existing (better) full payload mid-refresh.
        if (!hasCached) {
          const core = await loadHrExecutiveDashboard("hr", "core");
          setData(core);
          setLoading(false);
          setChartsLoading(false);
        }
        const full = await loadHrExecutiveDashboard("hr", "full");
        setData(full);
        writeDashboardCache(cacheScope, full);
      } catch {
        if (!silent) toast("Couldn't load the HR dashboard. Refresh the page.", "error");
        // On failure keep whatever was already on screen / in cache.
        const fallback = readDashboardCache(cacheScope);
        if (fallback) setData(fallback);
      } finally {
        setLoading(false);
        setChartsLoading(false);
        setRefreshing(false);
      }
    },
    [cacheScope],
  );

  useEffect(() => {
    const cached = readDashboardCache(cacheScope);
    if (cached) {
      setData(cached);
      setLoading(false);
      setChartsLoading(false);
      void load({ silent: true });
      return;
    }
    void load({ force: true });
  }, [cacheScope, load]);

  useEffect(() => {
    const id = window.setInterval(() => void load({ silent: true }), 120_000);
    return () => window.clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (analyticsTab === "overview" || analyticsTab === "lifecycle") return;
    if (tabAnalytics[analyticsTab]) return;
    const tabKey = analyticsTab;
    let cancelled = false;
    setTabLoading(tabKey);
    void loadDashboardTabAnalytics(tabKey)
      .then((payload) => {
        if (cancelled || payload === undefined) return;
        setTabAnalytics((prev) => ({ ...prev, [tabKey]: payload }));
      })
      .finally(() => {
        if (!cancelled) setTabLoading(null);
      });
    return () => {
      cancelled = true;
    };
  }, [analyticsTab, tabAnalytics]);

  const wasRefreshing = useRef(false);
  useEffect(() => {
    if (refreshing && !wasRefreshing.current) {
      const tab = analyticsTab;
      if (tab !== "overview" && tab !== "lifecycle") {
        setTabAnalytics((prev) => {
          const next = { ...prev };
          delete next[tab];
          return next;
        });
      }
    }
    wasRefreshing.current = refreshing;
  }, [refreshing, analyticsTab]);

  const filteredCalendar = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = data?.calendar ?? [];
    if (!q) return rows;
    return rows.filter((e) =>
      [e.title, e.type, e.meta ?? ""].join(" ").toLowerCase().includes(q),
    );
  }, [data, query]);

  const upcomingEvents = useMemo(
    () =>
      filteredCalendar
        .filter((e) => e.type === "birthday" || e.type === "anniversary")
        .sort((a, b) => a.at.localeCompare(b.at)),
    [filteredCalendar],
  );

  const upcomingHolidays = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return filteredCalendar
      .filter((e) => e.type === "holiday" && new Date(e.at).getTime() >= today.getTime())
      .sort((a, b) => a.at.localeCompare(b.at));
  }, [filteredCalendar]);

  const drillEmployees = useMemo(() => {
    if (!listDrill) return [] as DashboardEmployeeBrief[];
    const source =
      listDrill.kind === "location"
        ? data?.employeesByLocation
        : listDrill.kind === "gender"
          ? data?.employeesByGender
          : data?.employeesByDepartment;
    const list = source?.[listDrill.label] ?? [];
    const q = listSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) =>
      [e.name, e.code ?? "", e.designation ?? ""].join(" ").toLowerCase().includes(q),
    );
  }, [
    data?.employeesByDepartment,
    data?.employeesByLocation,
    data?.employeesByGender,
    listDrill,
    listSearch,
  ]);

  function openEmployeeList(
    kind: "department" | "location" | "gender",
    label: string,
    count: number,
  ) {
    setListSearch("");
    setListDrill({ kind, label, count });
  }

  const displayName = authUser?.displayName || data?.displayName;

  return (
    <div className="space-y-7 pb-6">
      <SetupToastHost />

      <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-card px-6 py-6 shadow-sm sm:px-8 sm:py-7">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-600 via-teal-500 to-emerald-400"
          aria-hidden
        />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.16em] text-emerald-700 uppercase">
              HRMS Executive Dashboard
            </p>
            <GreetingTitle role={role} displayName={displayName} />
            <p className="mt-1 text-sm text-muted-foreground">
              Welcome back{displayName ? `, ${displayName.split(" ")[0]}` : ""}. Here&apos;s
              what&apos;s happening today.
            </p>
            <DashboardClock />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search events…"
                className="h-10 rounded-xl border-border/70 bg-background pl-9"
              />
            </div>

            <div className="flex h-10 items-center gap-2.5 rounded-xl border border-border/70 bg-emerald-50/80 px-3 text-sm">
              <span className="flex size-7 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-semibold text-white">
                {(displayName ?? "HR").slice(0, 1).toUpperCase()}
              </span>
              <span className="hidden font-medium text-emerald-950 sm:inline">
                {displayName ?? DASHBOARD_ROLE_LABELS[role]}
              </span>
            </div>

            <Button
              size="sm"
              variant="outline"
              className="h-10 cursor-pointer rounded-xl border-border/70 px-4 hover:border-emerald-500/40 hover:bg-emerald-50"
              disabled={loading || chartsLoading || refreshing}
              onClick={() => void load({ silent: Boolean(dataRef.current || readDashboardCache(cacheScope)) })}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  (loading || chartsLoading || refreshing) && "animate-spin",
                )}
              />
              {refreshing && data ? "Updating…" : "Refresh"}
            </Button>
          </div>
        </div>
      </div>

      {data?.authBlocked ? <HrAuthBanner /> : null}
      {data?.partial && !data.authBlocked ? (
        <div className="rounded-xl border border-border/80 bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
          Some HR endpoints returned partial data. Showing live + operational workspace metrics.
        </div>
      ) : null}

      {/* Analytics tab bar hidden for now — set SHOW_DASHBOARD_ANALYTICS_TABS to re-enable. */}
      {SHOW_DASHBOARD_ANALYTICS_TABS ? (
        <DashboardTabSwitcher
          value={analyticsTab}
          onChange={setAnalyticsTab}
          refreshing={tabLoading !== null}
        />
      ) : null}

      {!SHOW_DASHBOARD_ANALYTICS_TABS || analyticsTab === "overview" ? (
        <OverviewAnalyticsTab
          data={data}
          period={period}
          onPeriodChange={setPeriod}
          upcomingEvents={upcomingEvents}
          upcomingHolidays={upcomingHolidays}
          chartsLoading={chartsLoading}
          openEmployeeList={openEmployeeList}
          onNavigateTab={() => {
            if (SHOW_DASHBOARD_ANALYTICS_TABS) {
              setAnalyticsTab("lifecycle");
              return;
            }
            // Tabs hidden — send users to Separation instead of a dead switch.
            router.push("/hr/separation");
          }}
        />
      ) : null}

      {SHOW_DASHBOARD_ANALYTICS_TABS && analyticsTab === "attendance" ? (
        <AttendanceAnalyticsTab
          tabData={tabAnalytics.attendance}
          charts={data?.charts}
          loading={tabLoading === "attendance"}
        />
      ) : null}

      {SHOW_DASHBOARD_ANALYTICS_TABS && analyticsTab === "payroll" ? (
        <PayrollAnalyticsTab
          tabData={tabAnalytics.payroll}
          loading={tabLoading === "payroll"}
        />
      ) : null}

      {SHOW_DASHBOARD_ANALYTICS_TABS && analyticsTab === "lifecycle" ? (
        <LifecycleAnalyticsTab data={data} period={period} onPeriodChange={setPeriod} />
      ) : null}

      {SHOW_DASHBOARD_ANALYTICS_TABS && analyticsTab === "leave" ? (
        <LeaveAnalyticsTab
          tabData={tabAnalytics.leave}
          charts={data?.charts}
          period={period}
          onPeriodChange={setPeriod}
          loading={tabLoading === "leave"}
        />
      ) : null}

      {SHOW_DASHBOARD_ANALYTICS_TABS && analyticsTab === "audit" ? (
        <AuditAnalyticsTab tabData={tabAnalytics.audit} loading={tabLoading === "audit"} />
      ) : null}

      <SetupDrawer
        open={!!listDrill}
        wide
        title={listDrill ? listDrill.label : "Employees"}
        description={
          listDrill
            ? `${listDrill.count.toLocaleString("en-IN")} employee${listDrill.count === 1 ? "" : "s"} · ${listDrill.kind} · click a name to open the profile`
            : undefined
        }
        onClose={() => {
          setListDrill(null);
          setListSearch("");
        }}
      >
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search name, code, or designation"
              className="h-9 pl-8 text-sm"
            />
          </div>
          {!drillEmployees.length ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {listSearch.trim()
                ? "No employees match this search."
                : "No employees found for this selection."}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {drillEmployees.map((emp) => (
                <li key={emp.id}>
                  <Link
                    href={`/hr/workforce/${emp.id}`}
                    className="flex cursor-pointer items-center gap-3 px-3 py-2.5 transition-colors duration-150 hover:bg-muted/50"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[11px] font-semibold text-emerald-700">
                      {initialsFromName(emp.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {emp.name}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {[emp.code, emp.designation].filter(Boolean).join(" · ") || "—"}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SetupDrawer>
    </div>
  );
}

/** Back-compat export used by `/hr` page */
export function HrDashboard() {
  return <HrExecutiveDashboardPage />;
}
