"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Activity, Clock3, Filter, MapPin, RefreshCw, Users, type LucideIcon } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import {
  ServiceCityTierSlaChart,
  ServicePriorityDonutChart,
  ServiceReopenStatusBarChart,
  ServiceSlaComplianceBarChart,
  ServiceStatusBarChart,
} from "@/components/service/service-dashboard-charts";
import {
  SERVICE_STATUS_GROUPS,
  type ServiceDashboardLinkOpts,
  serviceSlaLabelHref,
  serviceStatusGroupHref,
} from "@/config/service-dashboard";
import { useUserPermissions } from "@/hooks/use-user-permissions";
import { isAuthenticated } from "@/lib/auth";
import { shouldScopeServiceToMine } from "@/lib/service-engineer-access";
import { resolveServiceLoginRoleLabel } from "@/lib/service-role-label";
import { cn } from "@/lib/utils";
import {
  approveReopenRequest,
  ApiClientError,
  getServiceDashboardSummary,
  listPendingReopenRequests,
  rejectReopenRequest,
  type DashboardPeriod,
  type PendingReopenQueueItem,
  type ServiceDashboardSummary,
  type SlaComplianceSummary,
} from "@/services/service-request-ticket-service";

const CHART_PERIODS: { value: DashboardPeriod; label: string }[] = [
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

const PERIOD_RANGE_HINT: Record<DashboardPeriod, string> = {
  weekly: "Last 7 days",
  monthly: "Last 30 days",
  quarterly: "Last 90 days",
  yearly: "Last 365 days",
};

function slaComplianceCounts(summary: SlaComplianceSummary, linkOpts?: ServiceDashboardLinkOpts) {
  return [
    { name: "Currently breached", count: summary.active_breached, href: serviceSlaLabelHref("Currently breached", linkOpts) },
    { name: "SLA paused", count: summary.active_paused ?? 0, href: serviceSlaLabelHref("SLA paused", linkOpts) },
    { name: "Closed within SLA", count: summary.closed_within_sla, href: serviceSlaLabelHref("Closed within SLA", linkOpts) },
    { name: "Closed after breach", count: summary.closed_after_breach, href: serviceSlaLabelHref("Closed after breach", linkOpts) },
  ];
}

function statusGroupBar(
  byStatus: ServiceDashboardSummary["by_status"],
  linkOpts?: ServiceDashboardLinkOpts,
): { name: string; value: number; href?: string }[] {
  const countByKey = new Map(byStatus.map((s) => [s.key, s.count]));
  return SERVICE_STATUS_GROUPS.map((group) => ({
    name: group.label,
    value: group.statuses.reduce((sum, st) => sum + (countByKey.get(st) ?? 0), 0),
    href: serviceStatusGroupHref(group.label, linkOpts),
  })).filter((item) => item.value > 0);
}

function priorityDonut(
  byPriority: ServiceDashboardSummary["by_priority"],
  linkOpts?: ServiceDashboardLinkOpts,
): { name: string; count: number; href?: string }[] {
  return byPriority.map((p) => ({
    name: p.label || p.key.toUpperCase(),
    count: p.count,
    href: `/service/service-request-tickets?priority=${encodeURIComponent(p.key)}${linkOpts?.mine ? "&mine=1" : ""}`,
  }));
}

const REOPEN_BAR_ORDER = [
  { key: "pending", name: "Pending", href: "/service/approvals" },
  { key: "approved", name: "Approved", href: "/service/resolved-tickets" },
  { key: "rejected", name: "Rejected", href: "/service/resolved-tickets" },
] as const;

function reopenStatusBar(
  byReopen: NonNullable<ServiceDashboardSummary["by_reopen_status"]>,
): { name: string; count: number; href?: string }[] {
  const counts = new Map(byReopen.map((item) => [item.key.toLowerCase(), item.count]));
  return REOPEN_BAR_ORDER.map((row) => ({
    name: row.name,
    count: counts.get(row.key) ?? 0,
    href: row.href,
  }));
}

function KpiTile({
  label,
  value,
  hint,
  href,
}: {
  label: string;
  value: number;
  hint?: string;
  href?: string;
}) {
  const body = (
    <>
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <p className="mt-1 font-mono text-2xl font-semibold tabular-nums tracking-tight text-foreground">
        {value.toLocaleString("en-IN")}
      </p>
      {hint ? <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p> : null}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className="block rounded-xl border border-border/60 bg-card px-4 py-3 shadow-sm transition-colors hover:bg-muted/40"
      >
        {body}
      </Link>
    );
  }
  return <div className="rounded-xl border border-border/60 bg-card px-4 py-3 shadow-sm">{body}</div>;
}

function PeriodFilterMenu({
  value,
  onChange,
  disabled,
  menuTitle = "Period",
  ariaLabel = "Period filter",
  className,
}: {
  value: DashboardPeriod;
  onChange: (period: DashboardPeriod) => void;
  disabled?: boolean;
  menuTitle?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={cn("relative flex shrink-0 items-start", className)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        title={`Period: ${PERIOD_RANGE_HINT[value]}`}
        onClick={() => setOpen((v) => !v)}
        className="text-muted-foreground"
      >
        <Filter className="size-3.5" />
      </Button>
      {open ? (
        <div
          role="menu"
          className="absolute top-full right-0 z-30 mt-1.5 min-w-40 overflow-hidden rounded-lg border border-border/80 bg-card py-1 shadow-md"
        >
          <p className="border-b border-border/60 px-3 py-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
            {menuTitle}
          </p>
          {CHART_PERIODS.map((opt) => {
            const active = value === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={cn(
                  "flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/60",
                  active ? "bg-muted/40 font-medium text-foreground" : "text-muted-foreground",
                )}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                <span>{opt.label}</span>
                <span className="text-[10px] tabular-nums">{PERIOD_RANGE_HINT[opt.value]}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function ChartPanel({
  title,
  subtitle,
  icon: Icon,
  actions,
  children,
  className,
}: {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "group relative overflow-hidden rounded-2xl border border-border/60 bg-card p-4 shadow-sm",
        "transition-[box-shadow,border-color] duration-200 hover:border-primary/25 hover:shadow-md",
        className,
      )}
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/35 to-transparent"
        aria-hidden
      />
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          {Icon ? (
            <span
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-foreground"
              aria-hidden
            >
              <Icon className="size-3.5" />
            </span>
          ) : null}
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
            {subtitle ? (
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>
        </div>
        {actions ? <div className="shrink-0">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function ServiceDashboard() {
  const { profile, loading: profileLoading } = useUserPermissions();
  const scopedToMine = shouldScopeServiceToMine(profile?.roleCodes, profile?.permissions);
  const canApproveReopen = (profile?.permissions ?? []).includes("service.request:approve");
  const linkOpts = useMemo<ServiceDashboardLinkOpts>(() => ({ mine: scopedToMine }), [scopedToMine]);
  const loginRoleLabel = useMemo(
    () =>
      profile
        ? resolveServiceLoginRoleLabel({
            email: profile.email,
            designation: profile.designation,
            roleName: profile.roleName,
            roleNames: profile.roleNames,
            roleCodes: profile.roleCodes,
            permissions: profile.permissions,
          })
        : null,
    [profile],
  );

  const [summariesByPeriod, setSummariesByPeriod] = useState<
    Partial<Record<DashboardPeriod, ServiceDashboardSummary>>
  >({});
  const [pendingReopens, setPendingReopens] = useState<PendingReopenQueueItem[]>([]);
  const [reopenBusyId, setReopenBusyId] = useState<string | null>(null);
  const [kpiPeriod, setKpiPeriod] = useState<DashboardPeriod>("monthly");
  const [chartPeriods, setChartPeriods] = useState<Record<string, DashboardPeriod>>({
    status: "monthly",
    sla: "monthly",
    cityTier: "monthly",
    priority: "monthly",
    reopen: "monthly",
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    setAuthenticated(isAuthenticated());
  }, []);

  const load = useCallback(async () => {
    if (profileLoading) return;

    setLoading(true);
    setError(null);
    try {
      const authed = isAuthenticated();
      setAuthenticated(authed);
      if (!authed) {
        setSummariesByPeriod({});
        setPendingReopens([]);
        return;
      }

      const periods = CHART_PERIODS.map((p) => p.value);
      const results = await Promise.all(
        periods.map(async (period) => {
          const data = await getServiceDashboardSummary({ mine: scopedToMine, period });
          return [period, data] as const;
        }),
      );
      const next: Partial<Record<DashboardPeriod, ServiceDashboardSummary>> = {};
      for (const [period, data] of results) next[period] = data;
      setSummariesByPeriod(next);

      const monthly = next.monthly;
      if (canApproveReopen && (monthly?.pending_reopen_requests ?? 0) > 0) {
        try {
          setPendingReopens(await listPendingReopenRequests());
        } catch {
          setPendingReopens([]);
        }
      } else {
        setPendingReopens([]);
      }
    } catch (err) {
      setSummariesByPeriod({});
      setError(err instanceof ApiClientError ? err.message : "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }, [profileLoading, scopedToMine, canApproveReopen]);

  useEffect(() => {
    void load();
  }, [load]);

  const pick = useCallback(
    (period: DashboardPeriod) => summariesByPeriod[period] ?? null,
    [summariesByPeriod],
  );

  const statusBar = useMemo(
    () => statusGroupBar(pick(chartPeriods.status)?.by_status ?? [], linkOpts),
    [pick, chartPeriods.status, linkOpts],
  );
  const priorityDonutData = useMemo(
    () => priorityDonut(pick(chartPeriods.priority)?.by_priority ?? [], linkOpts),
    [pick, chartPeriods.priority, linkOpts],
  );
  const reopenBarData = useMemo(
    () => reopenStatusBar(pick(chartPeriods.reopen)?.by_reopen_status ?? []),
    [pick, chartPeriods.reopen],
  );
  const slaCompliance = useMemo(
    () =>
      slaComplianceCounts(
        pick(chartPeriods.sla)?.sla ?? {
          active_breached: 0,
          active_paused: 0,
          closed_within_sla: 0,
          closed_after_breach: 0,
        },
        linkOpts,
      ),
    [pick, chartPeriods.sla, linkOpts],
  );
  const cityTierSla = useMemo(
    () =>
      (pick(chartPeriods.cityTier)?.by_city_tier ?? []).map((row) => ({
        name: row.label,
        range_label: row.range_label,
        priority_label: row.priority_label ?? null,
        ticket_count: row.ticket_count,
        breached_count: row.breached_count,
      })),
    [pick, chartPeriods.cityTier],
  );

  const summaryForExtras = pick("monthly") ?? pick("weekly") ?? pick("quarterly") ?? pick("yearly");

  const onApproveReopen = async (id: string) => {
    setReopenBusyId(id);
    try {
      await approveReopenRequest(id);
      await load();
    } finally {
      setReopenBusyId(null);
    }
  };

  const onRejectReopen = async (id: string) => {
    const reason = window.prompt("Rejection reason (required):") ?? "";
    if (!reason.trim()) return;
    setReopenBusyId(id);
    try {
      await rejectReopenRequest(id, reason.trim() || undefined);
      await load();
    } finally {
      setReopenBusyId(null);
    }
  };

  const setChartPeriod = (key: string, period: DashboardPeriod) => {
    setChartPeriods((prev) => ({ ...prev, [key]: period }));
  };

  const authBlocked = !authenticated;
  const hasSummary = Object.keys(summariesByPeriod).length > 0;
  const periodDisabled = loading || !authenticated;
  const kpiSummary = pick(kpiPeriod);

  return (
    <div className="space-y-5">
      {profile && loginRoleLabel ? (
        <div className="flex items-center gap-3">
          <span
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted/50 text-xs font-semibold tracking-wide text-foreground"
            aria-hidden
          >
            {profile.initials}
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">{profile.displayName}</p>
            <p className="truncate text-xs text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">{loginRoleLabel}</span>
            </p>
          </div>
        </div>
      ) : null}

      <PageHeader
        title={scopedToMine ? "My Service Dashboard" : "Service Dashboard"}
        actions={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card px-3 text-sm font-medium shadow-sm transition-colors duration-200 hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        }
      />

      {authBlocked ? (
        <div className="rounded-xl border border-dashed border-amber-300/80 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Sign in to load live service data.{" "}
          <Link href="/login" className="cursor-pointer font-medium underline underline-offset-2">
            Go to login
          </Link>
        </div>
      ) : null}

      {error ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {hasSummary ? (
        <div className="flex items-start gap-2">
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <KpiTile label="Tickets" value={kpiSummary?.total_tickets ?? 0} />
            <KpiTile label="Open" value={kpiSummary?.open_tickets ?? 0} />
            <KpiTile label="Unassigned" value={kpiSummary?.unassigned_tickets ?? 0} />
            <KpiTile
              label="SLA paused"
              value={kpiSummary?.sla.active_paused ?? 0}
              href={serviceSlaLabelHref("SLA paused", linkOpts)}
            />
            <KpiTile
              label="Pending reopens"
              value={
                kpiSummary?.by_reopen_status?.find((x) => x.key === "pending")?.count ??
                kpiSummary?.pending_reopen_requests ??
                0
              }
              href={canApproveReopen ? "/service/approvals" : undefined}
            />
          </div>
          <PeriodFilterMenu
            value={kpiPeriod}
            onChange={setKpiPeriod}
            disabled={periodDisabled}
            menuTitle="Cards period"
            ariaLabel="Cards period filter"
            className="pt-1"
          />
        </div>
      ) : null}

      {canApproveReopen && pendingReopens.length > 0 ? (
        <section className="rounded-xl border border-amber-200/80 bg-amber-50/80 p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-amber-950">Pending reopen requests</h2>
            <Link href="/service/approvals" className="text-xs font-medium text-primary hover:underline">
              Open Approvals →
            </Link>
          </div>
          <ul className="mt-3 space-y-2">
            {pendingReopens.slice(0, 3).map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-200/60 bg-white/80 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <Link
                    href={`/service/service-request-tickets/${row.request_id}`}
                    className="font-mono text-xs font-medium text-primary hover:underline"
                  >
                    {row.document_number ?? row.request_id.slice(0, 8)}
                  </Link>
                  <p className="truncate text-sm font-medium text-foreground">{row.subject ?? "—"}</p>
                  <p className="text-xs text-muted-foreground">{row.reason ?? "No reason provided."}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    type="button"
                    size="sm"
                    disabled={reopenBusyId === row.id}
                    onClick={() => void onApproveReopen(row.id)}
                  >
                    Approve
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reopenBusyId === row.id}
                    onClick={() => void onRejectReopen(row.id)}
                  >
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartPanel
          title="Ticket status"
          icon={Activity}
          actions={
            <PeriodFilterMenu
              value={chartPeriods.status}
              onChange={(p) => setChartPeriod("status", p)}
              disabled={periodDisabled}
              menuTitle="Chart period"
              ariaLabel="Ticket status period filter"
            />
          }
        >
          <ServiceStatusBarChart data={statusBar} loading={loading} />
        </ChartPanel>
        <ChartPanel
          title="SLA overview"
          icon={Clock3}
          actions={
            <PeriodFilterMenu
              value={chartPeriods.sla}
              onChange={(p) => setChartPeriod("sla", p)}
              disabled={periodDisabled}
              menuTitle="Chart period"
              ariaLabel="SLA overview period filter"
            />
          }
        >
          <ServiceSlaComplianceBarChart data={slaCompliance} loading={loading} />
        </ChartPanel>
        <ChartPanel
          title="City-wise SLA (Tier = P)"
          icon={MapPin}
          actions={
            <PeriodFilterMenu
              value={chartPeriods.cityTier}
              onChange={(p) => setChartPeriod("cityTier", p)}
              disabled={periodDisabled}
              menuTitle="Chart period"
              ariaLabel="City-wise SLA period filter"
            />
          }
        >
          <ServiceCityTierSlaChart data={cityTierSla} loading={loading} />
        </ChartPanel>
        <ChartPanel
          title="Priority mix (P1/P2/P3)"
          icon={Users}
          actions={
            <PeriodFilterMenu
              value={chartPeriods.priority}
              onChange={(p) => setChartPeriod("priority", p)}
              disabled={periodDisabled}
              menuTitle="Chart period"
              ariaLabel="Priority mix period filter"
            />
          }
        >
          <ServicePriorityDonutChart data={priorityDonutData} loading={loading} />
        </ChartPanel>
        <ChartPanel
          title="Reopen status"
          icon={RefreshCw}
          actions={
            <PeriodFilterMenu
              value={chartPeriods.reopen}
              onChange={(p) => setChartPeriod("reopen", p)}
              disabled={periodDisabled}
              menuTitle="Chart period"
              ariaLabel="Reopen status period filter"
            />
          }
        >
          <ServiceReopenStatusBarChart data={reopenBarData} loading={loading} />
        </ChartPanel>
      </div>

      {summaryForExtras && !scopedToMine && summaryForExtras.engineer_workload.length > 0 ? (
        <ChartPanel title="Engineer workload">
          <div className="erp-scroll overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead>
                <tr className="border-b border-border/70 text-[11px] tracking-wide text-muted-foreground uppercase">
                  <th className="px-2 py-1.5">Engineer</th>
                  <th className="px-2 py-1.5">Open</th>
                  <th className="px-2 py-1.5">Breached</th>
                </tr>
              </thead>
              <tbody>
                {summaryForExtras.engineer_workload.slice(0, 12).map((row) => (
                  <tr key={row.owner_employee_id} className="border-b border-border/40">
                    <td className="px-2 py-1.5">{row.owner_name ?? "—"}</td>
                    <td className="px-2 py-1.5 font-mono text-xs tabular-nums">{row.open_tickets}</td>
                    <td className="px-2 py-1.5 font-mono text-xs tabular-nums text-destructive">
                      {row.breached_tickets}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ChartPanel>
      ) : null}

      {summaryForExtras && summaryForExtras.repeated_circuits.length > 0 ? (
        <ChartPanel title="Repeated circuits">
          <ul className="space-y-2 text-sm">
            {summaryForExtras.repeated_circuits.slice(0, 8).map((c) => (
              <li key={c.ckt_id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/50 px-3 py-2">
                <span className="font-mono text-xs">{c.ckt_id}</span>
                <span className="text-muted-foreground">{c.customer_name ?? "—"}</span>
                <span className="font-mono text-xs tabular-nums">{c.ticket_count} tickets</span>
              </li>
            ))}
          </ul>
        </ChartPanel>
      ) : null}
    </div>
  );
}