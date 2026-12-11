/**
 * HRMS sidebar navigation - flat list under /hr (no section headers).
 */

import type { LucideIcon } from "lucide-react";
import {
  // BadgeCheck, // Performance nav (commented out below)
  Bell,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  FileStack,
  Fingerprint,
  DoorOpen,
  FileBarChart,
  FilePenLine,
  FileText,
  FolderOpen,
  Gift,
  LayoutDashboard,
  MessageSquarePlus,
  MonitorCog,
  Network,
  Package,
  // Plane, // Travel Desk (commented out below)
  Settings2,
  Shield,
  ShoppingBag,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
  GraduationCap,
} from "lucide-react";

export type HrNavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
  description?: string;
  /** Nested links (e.g. Org Setup sections) */
  children?: HrNavItem[];
  /** Parent expands/collapses only — not a navigable link (children remain clickable). */
  expandOnly?: boolean;
  /** Superadmin Panel - hidden from HR Admins */
  superAdminOnly?: boolean;
  /** Superadmin can grant this key to an HR Admin. Omit on Superadmin Panel. */
  navKey?: string;
  /** Open Microsoft Forms / other absolute URLs in a new tab. */
  external?: boolean;
  /** Always show in sidebar (skip HR nav-key ACL). */
  alwaysVisible?: boolean;
};

export type HrNavGroup = {
  label: string;
  items: HrNavItem[];
};

export type HrNavAccessToggle = { navKey: string; title: string };
export type HrNavAccessGroup = { label: string; items: HrNavAccessToggle[] };

/** Flat order: Dashboard → hire → employees → pay → reports → utilities → offboarding. */
export const hrNavGroups: HrNavGroup[] = [
  {
    label: "",
    items: [
      {
        title: "Dashboard",
        href: "/hr",
        icon: LayoutDashboard,
        description: "Executive HR overview & analytics",
        navKey: "dashboard",
      },
      {
        title: "Recruitment",
        href: "/hr/recruitment",
        icon: Briefcase,
        description: "ATS — jobs, pipeline & offers",
        navKey: "recruitment",
      },
      {
        title: "Onboarding",
        href: "/hr/onboarding",
        icon: UserPlus,
        description: "Pre-joining portal & activation",
        navKey: "onboarding",
      },
      {
        title: "Workforce",
        href: "/hr/workforce",
        icon: Users,
        description: "Employees, org chart, attendance & training",
        children: [
          {
            title: "Employees",
            href: "/hr/workforce",
            icon: Users,
            description: "Employee directory",
            navKey: "employees",
          },
          {
            title: "Attendance",
            href: "/hr/time?tab=list",
            icon: ClipboardCheck,
            description: "Attendance register & calendar",
            navKey: "attendance",
          },
          // Hidden for now — restore when Performance module is ready for HRMS sidebar.
          // {
          //   title: "Performance",
          //   href: "/hr/talent",
          //   icon: BadgeCheck,
          //   description: "Goals, KPIs, reviews & appraisals",
          //   navKey: "performance",
          // },
          {
            title: "Org Chart",
            href: "/hr/org-chart",
            icon: Network,
            description: "Reporting hierarchy — click a person to see their team",
            navKey: "org-chart",
          },
          {
            title: "HR Letters",
            href: "/hr/letters",
            icon: FilePenLine,
            description: "Appointment, increment, relieving & other letter templates",
            navKey: "hr-letters",
          },
          {
            title: "Training",
            href: "/hr/learning",
            icon: GraduationCap,
            description: "Programs and completion",
            navKey: "training",
          },
          {
            title: "Balances",
            href: "/hr/leave?tab=balances",
            icon: CalendarDays,
            description: "Leave balances & Excel upload",
            navKey: "leave",
          },
        ],
      },
      {
        title: "Payroll",
        href: "/hr/payroll",
        icon: Wallet,
        description: "Salary structures, runs, payslips & incentives",
        children: [
          {
            title: "Salary structure",
            href: "/hr/payroll?section=salary-structure",
            icon: Wallet,
            description: "CTC templates and components",
            navKey: "payroll-salary-structure",
          },
          {
            title: "Assign salary",
            href: "/hr/payroll?section=assign-salary",
            icon: Users,
            description: "Assign CTC or bulk-upload Excel by employee code",
            navKey: "payroll-assign-salary",
          },
          {
            title: "Run payroll",
            href: "/hr/payroll?section=run-payroll",
            icon: ClipboardList,
            description: "Monthly payroll run and month lock",
            navKey: "payroll-run",
          },
          {
            title: "Payslip",
            href: "/hr/payroll?section=payslip",
            icon: FileText,
            description: "Generate and download employee payslips",
            navKey: "payroll-payslip",
          },
          {
            title: "Revised salary",
            href: "/hr/payroll?section=revised-salary",
            icon: FilePenLine,
            description: "Salary revisions and effective dates",
            navKey: "payroll-revised-salary",
          },
          {
            title: "Incentives",
            href: "/hr/payroll?section=incentives",
            icon: Gift,
            description: "Bonuses, arrears, and incentives",
            navKey: "payroll-incentives",
          },
          {
            title: "Salary configuration",
            href: "/hr/payroll?section=salary-configuration",
            icon: Settings2,
            description: "30-day salary basis, sandwich, and PF",
            navKey: "payroll-salary-configuration",
          },
        ],
      },
      {
        title: "Reports",
        href: "/hr/reports",
        icon: FileBarChart,
        description: "Timesheet, payroll, attendance, OT & leave request reports",
        expandOnly: true,
        children: [
          {
            title: "Timesheet report",
            href: "/hr/reports/timesheet",
            icon: ClipboardList,
            description: "Employee × day attendance matrix with Excel / CSV export",
            navKey: "report-timesheet",
          },
          {
            title: "Payroll report",
            href: "/hr/reports/payroll",
            icon: Wallet,
            description: "Office / Client payroll report with Excel, CSV, and print",
            navKey: "report-payroll",
          },
          {
            title: "Attendance report",
            href: "/hr/reports/attendance",
            icon: ClipboardCheck,
            description: "Attendance summaries by status, department & late arrivals",
            navKey: "report-attendance",
          },
          {
            title: "Leave · OT · OD",
            href: "/hr/reports/leave-ot",
            icon: CalendarDays,
            description: "Leave, OT and OD requests — Excel & PDF",
            navKey: "report-leave-ot",
          },
          {
            title: "Comp Off · Attendance Reg",
            href: "/hr/reports/comp-off-attendance",
            icon: FolderOpen,
            description: "Comp Off and Attendance Regularisation — Excel & PDF",
            navKey: "report-comp-off-attendance",
          },
          {
            title: "Cycle cut report",
            href: "/hr/reports/cycle-cut",
            icon: CalendarRange,
            description: "21st snapshot and month-end close — leave, OD, present, regularization",
            navKey: "report-cycle-cut",
          },
        ],
      },
      {
        title: "Employee Requests",
        href: "/hr/ess",
        icon: Bell,
        description: "Employee requests & approval notifications",
        navKey: "employee-requests",
      },
      {
        title: "EDoc",
        href: "/hr/edoc",
        icon: FileStack,
        description: "Employee document vault, types & onboarding policies",
        navKey: "edoc",
      },
      {
        title: "Org Setup",
        href: "/hr/setup",
        icon: Settings2,
        description: "Organisation, employment, leave & roster configuration",
        children: [
          {
            title: "Organisation",
            href: "/hr/setup?section=organization",
            icon: Building2,
            description: "Branches, departments, designations",
            navKey: "org-organisation",
          },
          {
            title: "Employment",
            href: "/hr/setup?section=employment",
            icon: Briefcase,
            description: "Groups, types, documents & onboarding policies",
            navKey: "org-employment",
          },
          {
            title: "Leave Setup",
            href: "/hr/setup?section=leave",
            icon: CalendarDays,
            description: "Leave types, holidays, attendance policy",
            navKey: "org-leave-setup",
          },
          {
            title: "Shifts & Roster",
            href: "/hr/roster",
            icon: ClipboardList,
            description: "Shifts, roster & rotations",
            navKey: "org-shifts-roster",
          },
        ],
      },
      {
        title: "IT & Admin",
        href: "/hr/it-admin",
        icon: MonitorCog,
        description: "Meeting rooms, stock, requisitions, devices, forms & superadmin",
        expandOnly: true,
        children: [
          {
            title: "Meeting Room",
            href: "/hr/meeting-rooms",
            icon: DoorOpen,
            description: "Rooms, equipment, and meeting requests",
            navKey: "it-meeting-room",
          },
          {
            title: "Stock Storage",
            href: "/hr/it-admin/stocks",
            icon: Package,
            description: "Admin stock inventory & issues",
            navKey: "it-stocks",
          },
          // Hidden for now — restore when Travel Desk is ready for HRMS sidebar.
          // {
          //   title: "Travel Desk",
          //   href: "/hr/it-admin/travel",
          //   icon: Plane,
          //   description: "Travel requests & bookings",
          //   navKey: "it-travel",
          // },
          {
            title: "Requisition",
            href: "/hr/it-admin/requisition",
            icon: ShoppingBag,
            description: "ID card, visiting card, t-shirts, gifts",
            navKey: "it-requisition",
          },
          {
            title: "Biometric Devices",
            href: "/hr/time/biometric-devices",
            icon: Fingerprint,
            description: "Device registry & punch sync API",
            navKey: "biometric-devices",
          },
          {
            title: "Lead Web Form",
            href: "https://forms.cloud.microsoft/Pages/ResponsePage.aspx?id=wYYSMPwX2kiEseoRX2d4tKRY4d-KeFJLoGvKu8A4eYlUMUowWkswNlBHUzI4N0VFTlpHNEJZOVBHTC4u",
            icon: MessageSquarePlus,
            description: "Share feedback via Microsoft Forms",
            external: true,
            navKey: "feedback-form",
          },
          {
            title: "Superadmin Panel",
            href: "/hr/superadmin",
            icon: Shield,
            description: "Assign HR module users - visible only to HR module admins",
            superAdminOnly: true,
          },
        ],
      },
      {
        title: "Offboarding",
        href: "/hr/separation",
        icon: UserMinus,
        description: "Resignation, clearance, exit interview & FNF",
        navKey: "offboarding",
      },
    ],
  },
];

export function isHrPath(pathname: string): boolean {
  return pathname === "/hr" || pathname.startsWith("/hr/");
}

/** Flatten hrefs including nested children for active-path resolution. */
export function flattenHrNavHrefs(groups: HrNavGroup[] = hrNavGroups): string[] {
  const hrefs: string[] = [];
  for (const g of groups) {
    for (const item of g.items) {
      // Skip absolute external URLs — they are not in-app routes for active matching.
      if (!item.expandOnly && !item.external) hrefs.push(item.href);
      for (const child of item.children ?? []) {
        if (!child.external) hrefs.push(child.href);
      }
    }
  }
  return hrefs;
}

export function collectHrNavKeys(groups: HrNavGroup[] = hrNavGroups): string[] {
  const keys: string[] = [];
  for (const g of groups) {
    for (const item of g.items) {
      if (item.superAdminOnly) continue;
      if (item.children?.length) {
        for (const child of item.children) {
          if (child.superAdminOnly) continue;
          if (child.navKey) keys.push(child.navKey);
        }
      } else if (item.navKey) {
        keys.push(item.navKey);
      }
    }
  }
  return keys;
}

export const ALL_HR_NAV_KEYS = collectHrNavKeys();

export function hrNavAccessGroups(groups: HrNavGroup[] = hrNavGroups): HrNavAccessGroup[] {
  const out: HrNavAccessGroup[] = [];
  for (const g of groups) {
    for (const item of g.items) {
      if (item.superAdminOnly) continue;
      if (item.children?.length) {
        out.push({
          label: item.title,
          items: item.children
            .filter(
              (child): child is HrNavItem & { navKey: string } =>
                Boolean(child.navKey) && !child.superAdminOnly,
            )
            .map((child) => ({ navKey: child.navKey, title: child.title })),
        });
        continue;
      }
      if (!item.navKey) continue;
      const last = out[out.length - 1];
      if (last && last.label === "") {
        last.items.push({ navKey: item.navKey, title: item.title });
      } else {
        out.push({ label: "", items: [{ navKey: item.navKey, title: item.title }] });
      }
    }
  }
  return out;
}
