"use client";

import Link from "next/link";
import {
  BadgeCheck,
  Bell,
  ClipboardCheck,
  ChevronDown,
  ChevronRight,
  FileStack,
  Fingerprint,
  GraduationCap,
  UserMinus,
  UserPlus,
  Wallet,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { CalendarEvent, LeaveTrendPoint, NamedCount } from "@/types/hr-executive-dashboard";

export const QUICK_ACTIONS = [
  { label: "Employees", href: "/hr/workforce", icon: Users },
  { label: "Attendance", href: "/hr/time", icon: ClipboardCheck },
  { label: "Onboarding", href: "/hr/onboarding", icon: UserPlus },
  { label: "Performance", href: "/hr/talent", icon: BadgeCheck },
  { label: "EDoc", href: "/hr/edoc", icon: FileStack },
  { label: "Employee Request", href: "/hr/ess", icon: Bell },
  { label: "Biometric Devices", href: "/hr/time/biometric-devices", icon: Fingerprint },
  { label: "Offboarding", href: "/hr/separation", icon: UserMinus },
  { label: "Payroll", href: "/hr/payroll?section=salary-structure", icon: Wallet },
  { label: "Training", href: "/hr/learning", icon: GraduationCap },
] as const;

export const EVENT_PILLS: Record<string, { label: string; className: string }> = {
  birthday: { label: "Birthday", className: "bg-emerald-50 text-emerald-700" },
  anniversary: { label: "Work Anniversary", className: "bg-amber-50 text-amber-700" },
};

export type AnalyticsPeriod = "this_month" | "last_3" | "last_6";

export function sliceNamed(rows: NamedCount[], period: AnalyticsPeriod): NamedCount[] {
  const n = period === "this_month" ? 1 : period === "last_3" ? 3 : 6;
  return rows.slice(-n);
}

export function sliceLeave(rows: LeaveTrendPoint[], period: AnalyticsPeriod): LeaveTrendPoint[] {
  const n = period === "this_month" ? 1 : period === "last_3" ? 3 : 6;
  return rows.slice(-n);
}

export function relativeDayLabel(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((day.getTime() - today.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
}

export function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]!.slice(0, 1)}${parts[parts.length - 1]!.slice(0, 1)}`.toUpperCase();
}

export function ChartFrame({
  children,
  compact = false,
  href,
  hrefLabel,
}: {
  children: ReactNode;
  compact?: boolean;
  href?: string;
  hrefLabel?: string;
}) {
  return (
    <div
      className={cn(
        "relative",
        compact ? "h-[280px] min-h-[240px]" : "h-[380px] min-h-[320px]",
      )}
    >
      {children}
      {href && hrefLabel ? (
        <div className="absolute right-3 bottom-2 z-10">
          <Link
            href={href}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-card/95 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 shadow-sm ring-1 ring-border transition-colors duration-150 hover:bg-emerald-50"
          >
            {hrefLabel}
            <ChevronRight className="size-3.5" />
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function DashboardListBox({
  title,
  subtitle,
  icon: Icon,
  children,
  headerHref,
  headerLabel,
  footerHref,
  footerLabel,
  className,
}: {
  title: string;
  subtitle: string;
  icon?: LucideIcon;
  children: ReactNode;
  headerHref?: string;
  headerLabel?: string;
  footerHref?: string;
  footerLabel?: string;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex h-full min-h-0 flex-col rounded-2xl border border-border/70 bg-card shadow-sm",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2 px-4 pt-3.5 pb-1.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{subtitle}</p>
        </div>
        {headerHref && headerLabel ? (
          <Link
            href={headerHref}
            className="shrink-0 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-700 transition-colors duration-150 hover:bg-emerald-100"
          >
            {headerLabel}
          </Link>
        ) : Icon ? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Icon className="size-4" />
          </span>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">{children}</div>
      {footerHref && footerLabel ? (
        <div className="mt-auto px-4 pb-3">
          <Link
            href={footerHref}
            className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-emerald-700 transition-colors duration-150 hover:underline"
          >
            {footerLabel}
            <ChevronRight className="size-3.5" />
          </Link>
        </div>
      ) : null}
    </section>
  );
}

export function AttendanceBar({
  label,
  value,
  icon: Icon,
  tone,
  href,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  tone: string;
  href?: string;
}) {
  const body = (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-white/80">
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold tabular-nums leading-none">
          {value.toLocaleString("en-IN")}
        </p>
        <p className="mt-0.5 text-[10px] font-semibold tracking-wide uppercase opacity-80">
          {label}
        </p>
      </div>
      {href ? <ChevronRight className="size-3.5 shrink-0 opacity-70" /> : null}
    </>
  );
  const className = cn(
    "flex min-h-[2.75rem] flex-1 items-center gap-2 rounded-lg px-2.5 py-2 transition-colors duration-150",
    tone,
    href && "cursor-pointer hover:brightness-[0.97]",
  );
  if (href) {
    return (
      <Link href={href} className={className}>
        {body}
      </Link>
    );
  }
  return <div className={className}>{body}</div>;
}

function eventDisplayTitle(event: CalendarEvent): string {
  return event.title
    .replace(/\s+[---]\s*Birthday\s*$/i, "")
    .replace(/\s+[---]\s*\d+\s*Year(?:s)?\s*Anniversary\s*$/i, "")
    .replace(/\s+Anniversary\s*$/i, "")
    .trim();
}

export function EventRow({ event }: { event: CalendarEvent }) {
  const name = eventDisplayTitle(event);
  const pill = EVENT_PILLS[event.type] ?? {
    label: event.type,
    className: "bg-muted text-muted-foreground",
  };
  const body = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-[11px] font-semibold text-emerald-700">
        {initialsFromName(name)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "inline-flex rounded-md px-1.5 py-0.5 text-[9px] font-semibold tracking-wide uppercase",
              pill.className,
            )}
          >
            {pill.label}
          </span>
        </div>
        <p className="mt-0.5 truncate text-xs font-medium text-foreground">{name}</p>
        <p className="truncate text-[10px] text-muted-foreground">
          {relativeDayLabel(event.at)}
          {event.meta ? ` · ${event.meta}` : ""}
        </p>
      </div>
      {event.employeeId ? (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
    </>
  );
  if (event.employeeId) {
    return (
      <li>
        <Link
          href={`/hr/workforce/${event.employeeId}`}
          className="flex cursor-pointer items-center gap-2.5 py-2.5 transition-colors duration-150 hover:bg-muted/40"
        >
          {body}
        </Link>
      </li>
    );
  }
  return <li className="flex items-center gap-2.5 py-2.5">{body}</li>;
}

export function HolidayRow({ event }: { event: CalendarEvent }) {
  const d = new Date(event.at);
  const day = Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-IN", { day: "2-digit" })
    : "--";
  const month = Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-IN", { month: "short" }).toUpperCase()
    : "";
  const weekday = Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-IN", { weekday: "long" })
    : "";
  return (
    <li>
      <Link
        href="/hr/setup?section=leave"
        className="flex cursor-pointer items-center gap-3 py-2.5 transition-colors duration-150 hover:bg-muted/40"
      >
        <div className="w-11 shrink-0 text-center">
          <p className="text-lg font-bold leading-none tabular-nums text-emerald-700">{day}</p>
          <p className="mt-0.5 text-[10px] font-semibold tracking-wide text-emerald-600">{month}</p>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-foreground">{event.title}</p>
          <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
            {weekday}
            {event.meta ? ` · ${event.meta}` : ""}
          </p>
        </div>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}

const KPI_ICON_TONES = [
  "bg-emerald-50 text-emerald-700",
  "bg-teal-50 text-teal-700",
  "bg-sky-50 text-sky-700",
  "bg-amber-50 text-amber-700",
] as const;

export function DashboardKpiCard({
  label,
  value,
  icon: Icon,
  href,
  index = 0,
}: {
  label: string;
  value: string | number;
  icon: LucideIcon;
  href?: string;
  index?: number;
}) {
  const tone = KPI_ICON_TONES[index % KPI_ICON_TONES.length];
  const display =
    typeof value === "number" ? value.toLocaleString("en-IN") : value;
  const card = (
    <div
      className={cn(
        "relative flex items-center gap-3 overflow-hidden rounded-xl border border-border/70 px-4 py-3.5 shadow-sm",
        "bg-[linear-gradient(135deg,var(--kpi-hero-from)_0%,var(--kpi-hero-via)_45%,var(--kpi-hero-to)_100%)]",
        href && "transition-[box-shadow,border-color] duration-200 hover:border-border hover:shadow-md",
      )}
    >
      <span
        className={cn(
          "relative flex size-11 shrink-0 items-center justify-center rounded-xl",
          tone,
        )}
      >
        <Icon className="size-5" />
      </span>
      <div className="relative min-w-0 flex-1">
        <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </p>
        <p className="mt-0.5 text-2xl leading-none font-semibold text-foreground tabular-nums">
          {display}
        </p>
      </div>
    </div>
  );
  if (href) {
    return (
      <Link href={href} className="block cursor-pointer">
        {card}
      </Link>
    );
  }
  return card;
}

export function PeriodSelector({
  value,
  onChange,
  className,
}: {
  value: AnalyticsPeriod;
  onChange: (p: AnalyticsPeriod) => void;
  className?: string;
}) {
  return (
    <label className={cn("relative inline-flex h-9 items-center", className)}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as AnalyticsPeriod)}
        className="h-9 cursor-pointer appearance-none rounded-xl border border-border bg-card py-1.5 pr-8 pl-3 text-xs font-medium shadow-sm outline-none transition-colors duration-150 hover:border-primary/40 focus:ring-2 focus:ring-primary/20"
      >
        <option value="this_month">This Month</option>
        <option value="last_3">Last 3 months</option>
        <option value="last_6">Last 6 months</option>
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
    </label>
  );
}

export function TabSectionHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {subtitle ? (
          <p className="mt-0.5 text-[11px] text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      {action}
    </div>
  );
}

export function TabLoadingState({ label }: { label?: string }) {
  return (
    <div className="flex min-h-[200px] items-center justify-center rounded-2xl border border-dashed border-border/70 bg-muted/20">
      <p className="text-sm text-muted-foreground">{label ?? "Loading analytics…"}</p>
    </div>
  );
}

export function TabEmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex min-h-[160px] flex-col items-center justify-center rounded-2xl border border-dashed border-border/70 bg-muted/15 px-4 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description ? (
        <p className="mt-1 max-w-md text-xs text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}