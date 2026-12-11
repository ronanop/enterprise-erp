"use client";

import Link from "next/link";
import {
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  FolderOpen,
  Wallet,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { hrmsPastelSurface } from "@/config/hrms-theme";
import { cn } from "@/lib/utils";

const CARDS = [
  {
    href: "/hr/reports/timesheet",
    title: "Timesheet report",
    description: "Employee × day attendance matrix with Excel and CSV export.",
    icon: ClipboardList,
  },
  {
    href: "/hr/reports/payroll",
    title: "Payroll report",
    description: "Executive KPIs, department cost, gross/net, PF — Excel, PDF, CSV.",
    icon: Wallet,
  },
  {
    href: "/hr/reports/attendance",
    title: "Attendance report",
    description: "Presence %, exceptions, hours, and department discipline analytics.",
    icon: ClipboardCheck,
  },
  {
    href: "/hr/reports/leave-ot",
    title: "Leave · OT · OD",
    description: "Leave, OT and OD requests — same as Employee Requests.",
    icon: CalendarDays,
  },
  {
    href: "/hr/reports/comp-off-attendance",
    title: "Comp Off · Attendance Reg",
    description: "Comp Off and Attendance Regularisation — same as Employee Requests.",
    icon: FolderOpen,
  },
  {
    href: "/hr/reports/cycle-cut",
    title: "Cycle cut report",
    description: "21st snapshot and month-end close — leave, OD, present, regularization.",
    icon: CalendarRange,
  },
] as const;

export function HrReportsHub() {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports"
        description="Management dashboards for payroll, attendance, OT, and leave — KPIs, charts, filters, and exports."
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {CARDS.map((card, i) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.href}
              href={card.href}
              className={cn(
                "cursor-pointer rounded-2xl border border-border p-4 shadow-sm transition-all duration-200",
                "hover:border-primary/30 hover:shadow-md",
                hrmsPastelSurface(i),
              )}
            >
              <div className="flex items-start gap-3">
                <span className="rounded-xl bg-primary p-2 text-primary-foreground">
                  <Icon className="size-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold">{card.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{card.description}</p>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
