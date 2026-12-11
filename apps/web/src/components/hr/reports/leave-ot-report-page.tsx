"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Briefcase,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  Clock,
  CreditCard,
  FolderOpen,
  Timer,
  Users,
  type LucideIcon,
} from "lucide-react";

import { HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import { ManagementReportShell } from "@/components/hr/reports/management/management-report-shell";
import {
  matchesHeaderFilters,
  ReportDataTable,
  type HeaderFilterColumn,
} from "@/components/hr/reports/management/report-header-filters";
import {
  employeeMatchesWorkforceFilter,
  useReportPaging,
  type ReportWorkforceFilter,
} from "@/components/hr/reports/report-list-controls";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { isAuthenticated } from "@/lib/auth";
import { downloadXlsx } from "@/lib/spreadsheet";
import { cn } from "@/lib/utils";
import { ApiClientError, formatApiError } from "@/services/api-client";
import { loadEmployeeDirectory } from "@/services/employee-management-service";
import {
  INBOX_CATEGORY_LABELS,
  loadHrEssInbox,
  type HrEssInboxCategory,
  type HrEssInboxItem,
} from "@/services/hr-ess-inbox-service";
import { downloadManagementReportPdf } from "@/utils/management-report-pdf";

/** Report tabs — same request sources as Employee Requests (ESS inbox). */
export type RequestReportTab =
  | "leave"
  | "ot"
  | "od"
  | "compoff"
  | "attendance";

const TAB_CATEGORY: Record<RequestReportTab, HrEssInboxCategory> = {
  leave: "leave",
  ot: "ot_allotment",
  od: "on_duty",
  compoff: "compoff",
  attendance: "attendance_correction",
};

const LEAVE_OT_OD_TABS: {
  id: RequestReportTab;
  label: string;
  icon: LucideIcon;
}[] = [
  { id: "leave", label: "Leave", icon: CreditCard },
  { id: "ot", label: "OT", icon: Timer },
  { id: "od", label: "OD", icon: Briefcase },
];

const COMP_OFF_ATTENDANCE_TABS: {
  id: RequestReportTab;
  label: string;
  icon: LucideIcon;
}[] = [
  { id: "compoff", label: "Comp Off", icon: FolderOpen },
  { id: "attendance", label: "Attendance Regularisation", icon: CalendarDays },
];

export type RequestReportVariant = "leave-ot-od" | "comp-off-attendance";

const TABS_BY_VARIANT: Record<
  RequestReportVariant,
  typeof LEAVE_OT_OD_TABS
> = {
  "leave-ot-od": LEAVE_OT_OD_TABS,
  "comp-off-attendance": COMP_OFF_ATTENDANCE_TABS,
};

const DEFAULT_TAB: Record<RequestReportVariant, RequestReportTab> = {
  "leave-ot-od": "leave",
  "comp-off-attendance": "compoff",
};

const TITLE_BY_TAB: Record<RequestReportTab, string> = {
  leave: "Leave Request Report",
  ot: "OT Request Report",
  od: "On Duty / OD Report",
  compoff: "Comp Off Report",
  attendance: "Attendance Regularisation Report",
};

const HINT_BY_VARIANT: Record<RequestReportVariant, string> = {
  "leave-ot-od": "Same sources as Employee Requests · Leave · OT · OD",
  "comp-off-attendance":
    "Same sources as Employee Requests · Comp Off · Attendance Regularisation",
};

const COLUMNS: HeaderFilterColumn[] = [
  { key: "employee", label: "Employee", filter: "text" },
  { key: "code", label: "ID", filter: "text" },
  { key: "type", label: "Type", filter: "none" },
  { key: "detail", label: "Detail", filter: "text" },
  { key: "applied", label: "Applied", filter: "text" },
  { key: "status", label: "Status", filter: "select" },
];

function sixMonthsAgoIso(): string {
  const d = new Date();
  d.setMonth(d.getMonth() - 6);
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseTab(
  raw: string | null,
  variant: RequestReportVariant,
): RequestReportTab {
  const allowed = new Set(TABS_BY_VARIANT[variant].map((t) => t.id));
  const v = (raw || "").trim().toLowerCase();
  let parsed: RequestReportTab = DEFAULT_TAB[variant];
  if (v === "ot" || v === "overtime") parsed = "ot";
  else if (v === "od" || v === "on_duty" || v === "onduty") parsed = "od";
  else if (v === "compoff" || v === "comp_off" || v === "comp-off") {
    parsed = "compoff";
  } else if (v === "attendance" || v === "attendance_correction" || v === "reg") {
    parsed = "attendance";
  } else if (v === "leave") parsed = "leave";
  return allowed.has(parsed) ? parsed : DEFAULT_TAB[variant];
}

function parseEmployee(item: HrEssInboxItem): { name: string; code: string } {
  const raw = item.employee_name || "";
  const match = raw.match(/^(.*)\s+\(([^)]+)\)\s*$/);
  if (match) return { name: match[1].trim(), code: match[2].trim() };
  return { name: raw || "—", code: "—" };
}

function occurredDate(item: HrEssInboxItem): string {
  return String(item.occurred_at || "").slice(0, 10);
}

function uniqueStatuses(rows: HrEssInboxItem[]): { value: string; label: string }[] {
  const set = new Set(rows.map((r) => String(r.status || "").toLowerCase()).filter(Boolean));
  return [...set].sort().map((s) => ({
    value: s,
    label: s.replaceAll("_", " "),
  }));
}

export function LeaveOtReportPage({
  variant = "leave-ot-od",
  initialTab,
}: {
  variant?: RequestReportVariant;
  initialTab?: RequestReportTab;
} = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabs = TABS_BY_VARIANT[variant];
  const tab = parseTab(
    searchParams.get("tab") ?? initialTab ?? DEFAULT_TAB[variant],
    variant,
  );

  const [dateFrom, setDateFrom] = useState(sixMonthsAgoIso);
  const [dateTo, setDateTo] = useState(todayIso);
  const [workforce, setWorkforce] = useState<ReportWorkforceFilter>("all");
  const [items, setItems] = useState<HrEssInboxItem[]>([]);
  const [tagsById, setTagsById] = useState<Map<string, string[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [authError, setAuthError] = useState(false);
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);

  const setTab = useCallback(
    (next: RequestReportTab) => {
      setColFilters({});
      const qs = new URLSearchParams(searchParams.toString());
      qs.set("tab", next);
      router.replace(`${pathname}?${qs.toString()}`);
    },
    [pathname, router, searchParams],
  );

  const load = useCallback(async () => {
    if (!isAuthenticated()) {
      setAuthError(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setAuthError(false);
    try {
      const [inbox, empDir] = await Promise.all([
        loadHrEssInbox({ includeCompoff: true }),
        loadEmployeeDirectory().catch(() => null),
      ]);
      setItems(inbox);
      const tagMap = new Map<string, string[]>();
      for (const e of empDir?.records ?? []) {
        tagMap.set(e.id, [
          ...new Set(
            [...(e.tags ?? []), ...(e.extension?.tags ?? [])]
              .map((t) => String(t || "").trim().toLowerCase())
              .filter(Boolean),
          ),
        ]);
      }
      setTagsById(tagMap);
      setGeneratedAt(new Date().toISOString());
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 401) setAuthError(true);
      else toast(formatApiError(err, "Couldn't load request report."), "error");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const category = TAB_CATEGORY[tab];

  const scoped = useMemo(() => {
    return items.filter((item) => {
      if (item.category !== category) return false;
      if (!employeeMatchesWorkforceFilter(tagsById.get(item.employee_id), workforce)) {
        return false;
      }
      const d = occurredDate(item);
      if (dateFrom && d && d < dateFrom) return false;
      if (dateTo && d && d > dateTo) return false;
      return true;
    });
  }, [items, category, tagsById, workforce, dateFrom, dateTo]);

  const columns = useMemo<HeaderFilterColumn[]>(() => {
    const statusOpts = uniqueStatuses(scoped);
    return COLUMNS.map((c) =>
      c.key === "status"
        ? { ...c, filter: "select" as const, options: statusOpts }
        : c,
    );
  }, [scoped]);

  const filtered = useMemo(() => {
    return scoped.filter((item) => {
      const emp = parseEmployee(item);
      return matchesHeaderFilters(
        {
          employee: emp.name,
          code: emp.code,
          type: INBOX_CATEGORY_LABELS[item.category],
          detail: `${item.title} ${item.detail}`,
          applied: occurredDate(item),
          status: item.status,
        },
        colFilters,
        ["status"],
      );
    });
  }, [scoped, colFilters]);

  const { pageRows, Pagination } = useReportPaging(filtered);

  const kpis = useMemo(() => {
    const pending = scoped.filter((i) => i.pending).length;
    const approved = scoped.filter((i) =>
      String(i.status).toLowerCase().includes("approv"),
    ).length;
    return [
      { key: "total", label: "Total requests", value: scoped.length, icon: ClipboardList },
      { key: "pending", label: "Pending", value: pending, icon: Clock },
      { key: "approved", label: "Approved", value: approved, icon: CheckCircle2 },
      {
        key: "people",
        label: "Employees",
        value: new Set(scoped.map((i) => i.employee_id)).size,
        icon: Users,
      },
    ];
  }, [scoped]);

  async function handleExcel() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadXlsx(
        `request-report-${tab}-${workforce}-${dateFrom}_${dateTo}.xlsx`,
        [
          {
            name: TITLE_BY_TAB[tab],
            rows: filtered.map((item) => {
              const emp = parseEmployee(item);
              return {
                Employee: emp.name,
                ID: emp.code,
                Type: INBOX_CATEGORY_LABELS[item.category],
                Detail: item.detail || item.title,
                Applied: occurredDate(item),
                Status: item.status,
                Pending: item.pending ? "Yes" : "No",
              };
            }),
          },
        ],
      );
      toast(`Excel downloaded (${filtered.length} rows)`, "success");
    } catch {
      toast("Could not download Excel", "error");
    } finally {
      setExporting(false);
    }
  }

  async function handlePdf() {
    if (!filtered.length) return toast("Nothing to export.", "error");
    setExporting(true);
    try {
      await downloadManagementReportPdf({
        title: TITLE_BY_TAB[tab],
        periodLabel: `${dateFrom} → ${dateTo}`,
        workforceLabel:
          workforce === "all" ? "All" : workforce === "office" ? "Office" : "Client",
        columns: ["Employee", "ID", "Type", "Detail", "Applied", "Status"],
        rows: filtered.map((item) => {
          const emp = parseEmployee(item);
          return [
            emp.name,
            emp.code,
            INBOX_CATEGORY_LABELS[item.category],
            item.detail || item.title,
            occurredDate(item),
            item.status,
          ];
        }),
        fileName: `request-report-${tab}-${workforce}-${dateFrom}_${dateTo}.pdf`,
      });
      toast(`PDF downloaded (${filtered.length} rows)`, "success");
    } catch {
      toast("Could not download PDF", "error");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <SetupToastHost />
      <ManagementReportShell
        title={TITLE_BY_TAB[tab]}
        lastUpdated={
          generatedAt
            ? new Date(generatedAt).toLocaleString("en-IN")
            : null
        }
        loading={loading}
        authError={authError}
        kpis={kpis}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        workforce={workforce}
        onWorkforceChange={setWorkforce}
        onRefresh={() => void load()}
        exports={{
          onExcel: () => void handleExcel(),
          onPdf: () => void handlePdf(),
          exporting,
          disableExports: !filtered.length,
        }}
        empty={null}
        table={
          <div className="space-y-3">
            <div
              className="inline-flex flex-wrap rounded-lg border border-border/70 bg-card p-0.5 shadow-sm"
              role="tablist"
              aria-label={
                variant === "leave-ot-od"
                  ? "Leave · OT · OD"
                  : "Comp Off · Attendance Regularisation"
              }
            >
              {tabs.map((t) => {
                const active = tab === t.id;
                const Icon = t.icon;
                const count = items.filter(
                  (i) => i.category === TAB_CATEGORY[t.id],
                ).length;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors duration-200",
                      active
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setTab(t.id)}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    {t.label}
                    <span
                      className={cn(
                        "rounded-full px-1.5 text-[10px] tabular-nums",
                        active ? "bg-white/20" : "bg-muted text-muted-foreground",
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {HINT_BY_VARIANT[variant]}
            </p>

            {!loading && !filtered.length ? (
              <HrEmptyState
                title={`No ${TITLE_BY_TAB[tab].replace(" Report", "").toLowerCase()}s`}
                description="Widen the date range, switch Office/Client/All, or clear column filters."
              />
            ) : (
              <ReportDataTable
                columns={columns}
                headerFilters
                filterValues={colFilters}
                onFilterChange={(key, value) =>
                  setColFilters((prev) => ({ ...prev, [key]: value }))
                }
                footer={Pagination}
              >
                {pageRows.map((item) => {
                  const emp = parseEmployee(item);
                  return (
                    <tr key={item.id} className="border-t border-border/40">
                      <td className="px-3 py-2 font-medium">{emp.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{emp.code}</td>
                      <td className="px-3 py-2">
                        {INBOX_CATEGORY_LABELS[item.category]}
                      </td>
                      <td className="max-w-[20rem] truncate px-3 py-2 text-muted-foreground" title={item.detail || item.title}>
                        {item.detail || item.title || "—"}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{occurredDate(item) || "—"}</td>
                      <td className="px-3 py-2">
                        <HrStatusBadge status={item.status || (item.pending ? "pending" : "—")} />
                      </td>
                    </tr>
                  );
                })}
              </ReportDataTable>
            )}
          </div>
        }
      />
    </>
  );
}
