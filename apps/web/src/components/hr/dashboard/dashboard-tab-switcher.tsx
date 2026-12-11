"use client";

import {
  CalendarDays,
  ClipboardCheck,
  LayoutGrid,
  ShieldCheck,
  UserRoundCheck,
  Wallet,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type DashboardAnalyticsTabId =
  | "overview"
  | "attendance"
  | "payroll"
  | "lifecycle"
  | "leave"
  | "audit";

type TabDef = {
  id: DashboardAnalyticsTabId;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
};

export const DASHBOARD_ANALYTICS_TABS: TabDef[] = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "attendance", label: "Attendance", icon: ClipboardCheck },
  { id: "payroll", label: "Payroll", icon: Wallet },
  { id: "lifecycle", label: "Employee Lifecycle", shortLabel: "Lifecycle", icon: UserRoundCheck },
  { id: "leave", label: "Leave", icon: CalendarDays },
  { id: "audit", label: "Audit & Compliance", shortLabel: "Audit", icon: ShieldCheck },
];

export function DashboardTabSwitcher({
  value,
  onChange,
}: {
  value: DashboardAnalyticsTabId;
  onChange: (tab: DashboardAnalyticsTabId) => void;
  /** Reserved — UI message hidden for now. */
  refreshing?: boolean;
}) {
  return (
    <nav
      className="rounded-xl border border-border/70 bg-card p-1.5 shadow-sm"
      aria-label="HR analytics tabs"
    >
      <ul className="flex gap-1 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {DASHBOARD_ANALYTICS_TABS.map((tab) => {
          const active = tab.id === value;
          const Icon = tab.icon;
          return (
            <li key={tab.id} className="shrink-0">
              <button
                type="button"
                onClick={() => onChange(tab.id)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors duration-200",
                  active
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "text-muted-foreground hover:bg-emerald-50 hover:text-emerald-900",
                )}
                aria-current={active ? "page" : undefined}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="hidden sm:inline">{tab.label}</span>
                <span className="sm:hidden">{tab.shortLabel ?? tab.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}