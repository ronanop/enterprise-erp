"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Pencil,
  Search,
  UserRound,
  UserX,
  X,
} from "lucide-react";

import { HrEmptyState } from "@/components/hr/hr-primitives";
import { SetupField, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmsPagination } from "@/components/hr/workforce/ems-primitives";
import { cn } from "@/lib/utils";
import {
  formatHoursMinutes,
  loadAttendanceForEmployee,
  type AttendanceDirectory,
} from "@/services/attendance-management-service";
import type { AttendancePunch, AttendanceRecord } from "@/types/attendance-management";

type StatusFilter = "all" | "present" | "absent" | "half_day";

type EmpOption = AttendanceDirectory["options"]["employees"][number];

const PAGE_SIZE = 15;

function currentMonthYm(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthBounds(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return { from: "", to: "" };
  const last = new Date(y, m, 0).getDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(last).padStart(2, "0")}`,
  };
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(y, m - 1, 1).toLocaleString(undefined, { month: "long", year: "numeric" });
}

function recentMonths(count = 18): string[] {
  const out: string[] = [];
  const now = new Date();
  for (let i = 0; i < count; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function formatTime12(iso: string): string {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return iso;
  }
}

/** Title-case each word (e.g. "software development engineer" → "Software Development Engineer"). */
function toTitleCase(value: string): string {
  const raw = String(value || "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!raw) return "";
  return raw
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function isPresentStatus(row: AttendanceRecord): boolean {
  return (
    row.status === "present" ||
    row.status === "late" ||
    row.status === "work_from_home" ||
    row.apiStatus === "on_duty"
  );
}

function matchesStatus(row: AttendanceRecord, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "present") return isPresentStatus(row);
  if (filter === "absent") return row.status === "absent";
  return row.status === "half_day";
}

function inDateRange(row: AttendanceRecord, from: string, to: string): boolean {
  if (from && row.attendanceDate < from) return false;
  if (to && row.attendanceDate > to) return false;
  return true;
}

export function EmployeeAttendanceExplorer({
  directory,
  loading,
  onCorrect,
}: {
  directory: AttendanceDirectory | null;
  loading: boolean;
  onCorrect: (row: AttendanceRecord) => void;
}) {
  const employees = directory?.options.employees ?? [];
  const initialRange = monthBounds(currentMonthYm());

  const [employeeId, setEmployeeId] = useState("");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [month, setMonth] = useState(currentMonthYm);
  const [dateFrom, setDateFrom] = useState(initialRange.from);
  const [dateTo, setDateTo] = useState(initialRange.to);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [rows, setRows] = useState<AttendanceRecord[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [punchesPopup, setPunchesPopup] = useState<{
    date: string;
    punches: AttendancePunch[];
  } | null>(null);

  const searchWrapRef = useRef<HTMLDivElement>(null);
  const autoMonthRef = useRef("");

  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      if (!searchWrapRef.current?.contains(e.target as Node)) setSearchOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, []);

  useEffect(() => {
    if (!employeeId) {
      setRows([]);
      setRowsLoading(false);
      return;
    }
    let cancelled = false;
    setRowsLoading(true);
    void loadAttendanceForEmployee(employeeId, directory)
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      })
      .finally(() => {
        if (!cancelled) setRowsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId, directory]);

  useEffect(() => {
    if (!employeeId || !rows.length) return;
    if (autoMonthRef.current === employeeId) return;
    autoMonthRef.current = employeeId;
    const monthsWithData = new Set(rows.map((r) => r.attendanceDate.slice(0, 7)).filter(Boolean));
    if (monthsWithData.has(month)) return;
    const latest = Array.from(monthsWithData).sort().reverse()[0];
    if (!latest) return;
    const bounds = monthBounds(latest);
    setMonth(latest);
    setDateFrom(bounds.from);
    setDateTo(bounds.to);
  }, [employeeId, rows, month]);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q.length < 1) return [];
    return employees
      .filter(
        (e) =>
          e.label.toLowerCase().includes(q) ||
          e.code.toLowerCase().includes(q) ||
          e.designation.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [employees, search]);

  const employeeMeta = employees.find((e) => e.id === employeeId);

  function selectEmployee(emp: EmpOption) {
    setEmployeeId(emp.id);
    setSearch("");
    setSearchOpen(false);
    setStatusFilter("all");
  }

  function clearEmployee() {
    autoMonthRef.current = "";
    setEmployeeId("");
    setSearch("");
    setRows([]);
    setStatusFilter("all");
  }

  function applyMonth(ym: string) {
    setMonth(ym);
    const bounds = monthBounds(ym);
    setDateFrom(bounds.from);
    setDateTo(bounds.to);
  }

  const rangedRows = useMemo(
    () => rows.filter((r) => inDateRange(r, dateFrom, dateTo)),
    [rows, dateFrom, dateTo],
  );

  const summary = useMemo(
    () => ({
      present: rangedRows.filter(isPresentStatus).length,
      absent: rangedRows.filter((r) => r.status === "absent").length,
      half: rangedRows.filter((r) => r.status === "half_day").length,
    }),
    [rangedRows],
  );

  const listRows = useMemo(
    () =>
      rangedRows
        .filter((r) => matchesStatus(r, statusFilter))
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)),
    [rangedRows, statusFilter],
  );

  const pageRows = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return listRows.slice(start, start + PAGE_SIZE);
  }, [listRows, page]);

  useEffect(() => setPage(1), [employeeId, dateFrom, dateTo, statusFilter]);

  const monthOptions = useMemo(() => {
    const set = new Set(recentMonths());
    for (const r of rows) {
      if (r.attendanceDate.length >= 7) set.add(r.attendanceDate.slice(0, 7));
    }
    if (dateFrom.length >= 7) set.add(dateFrom.slice(0, 7));
    return Array.from(set).sort().reverse();
  }, [rows, dateFrom]);

  const busy = loading || rowsLoading;

  if (!employees.length && !loading) {
    return (
      <HrEmptyState
        title="No employees"
        description="Add employees in Workforce to browse attendance by person."
      />
    );
  }

  const cards: {
    key: StatusFilter;
    label: string;
    value: number;
    icon: typeof CheckCircle2;
    tone: string;
  }[] = [
    {
      key: "present",
      label: "Present",
      value: summary.present,
      icon: CheckCircle2,
      tone: "bg-hrms-mint text-hrms-success",
    },
    {
      key: "absent",
      label: "Absent",
      value: summary.absent,
      icon: UserX,
      tone: "bg-hrms-pink text-hrms-danger",
    },
    {
      key: "half_day",
      label: "Half day",
      value: summary.half,
      icon: Clock3,
      tone: "bg-hrms-peach text-hrms-warning",
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
      <div className="shrink-0 rounded-xl border border-border/70 bg-card p-4 shadow-sm">
        <div ref={searchWrapRef} className="relative max-w-xl">
          <label htmlFor="attendance-employee-search" className="sr-only">
            Search employee
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="attendance-employee-search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            placeholder="Search employee by name or code…"
            autoComplete="off"
            className="h-9 pl-8 pr-8"
          />
          {search ? (
            <button
              type="button"
              aria-label="Clear search"
              className="absolute top-1/2 right-2 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors duration-200 hover:text-foreground"
              onClick={() => setSearch("")}
            >
              <X className="size-3.5" />
            </button>
          ) : null}

          {searchOpen && search.trim() ? (
            <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-border bg-card shadow-md">
              {matches.length ? (
                <ul className="erp-scroll max-h-64 overflow-auto py-1">
                  {matches.map((emp) => (
                    <li key={emp.id}>
                      <button
                        type="button"
                        className={cn(
                          "flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2 text-left text-sm transition-colors duration-200",
                          "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none",
                          emp.id === employeeId && "bg-muted/40",
                        )}
                        onClick={() => selectEmployee(emp)}
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{toTitleCase(emp.label)}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {emp.code}
                            {emp.designation ? ` · ${toTitleCase(emp.designation)}` : ""}
                          </span>
                        </span>
                        <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-3 py-3 text-xs text-muted-foreground">
                  No employee matches “{search.trim()}”. Try name or code.
                </p>
              )}
            </div>
          ) : null}
        </div>

        {employeeMeta ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{toTitleCase(employeeMeta.label)}</p>
              <p className="truncate text-xs text-muted-foreground">
                {employeeMeta.code}
                {employeeMeta.designation ? ` · ${toTitleCase(employeeMeta.designation)}` : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href={`/hr/workforce/${employeeId}?tab=attendance`}>
                <Button size="sm" variant="outline" className="h-7 cursor-pointer text-xs">
                  <ExternalLink className="size-3.5" />
                  Profile
                </Button>
              </Link>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 cursor-pointer text-xs"
                onClick={clearEmployee}
              >
                Clear
              </Button>
            </div>
          </div>
        ) : null}

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SetupField label="Month">
            <SetupSelect value={month} onChange={(e) => applyMonth(e.target.value)}>
              {monthOptions.map((ym) => (
                <option key={ym} value={ym}>
                  {monthLabel(ym)}
                </option>
              ))}
            </SetupSelect>
          </SetupField>
          <SetupField label="From">
            <Input
              type="date"
              className="h-8"
              value={dateFrom}
              onChange={(e) => {
                const value = e.target.value;
                setDateFrom(value);
                if (value.length >= 7) setMonth(value.slice(0, 7));
              }}
            />
          </SetupField>
          <SetupField label="To">
            <Input
              type="date"
              className="h-8"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </SetupField>
          <SetupField label="Status">
            <SetupSelect
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            >
              <option value="all">All</option>
              <option value="present">Present</option>
              <option value="absent">Absent</option>
              <option value="half_day">Half day</option>
            </SetupSelect>
          </SetupField>
        </div>
      </div>

      {!employeeId ? (
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-dashed border-border/70">
        <HrEmptyState
          title="Search an employee"
          description="Type a name or employee code, then pick a person to see present, absent, and half-day for the selected dates."
        />
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
          {busy ? (
            <div
              className="flex min-h-0 flex-1 flex-col gap-2 p-3"
              aria-busy="true"
              aria-label="Loading attendance"
            >
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="h-11 shrink-0 rounded-lg bg-foreground/10 motion-safe:animate-pulse"
                />
              ))}
            </div>
          ) : !listRows.length ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <HrEmptyState
                title="No attendance for this filter"
                description="Try another month, custom date range, or status. Mark attendance if this period is empty."
              />
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border/60 px-4 py-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <CalendarDays className="size-3.5" />
                  <span>
                    {listRows.length} Day{listRows.length === 1 ? "" : "s"}
                    {statusFilter !== "all" ? ` · ${toTitleCase(statusFilter)}` : ""}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {cards.map((card) => {
                    const active = statusFilter === card.key;
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setStatusFilter(active ? "all" : card.key)}
                        className={cn(
                          "cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-left transition-all duration-200",
                          "hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                          active ? "border-primary/50 ring-1 ring-primary/20" : "border-border/70",
                        )}
                      >
                        <Icon className="size-3 text-muted-foreground" />
                        <span className="text-[10px] font-medium text-muted-foreground">
                          {toTitleCase(card.label)}
                        </span>
                        <span className="text-xs font-semibold tabular-nums">{card.value}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="erp-scroll min-h-0 flex-1 overflow-auto">
                <table className="w-full min-w-[880px] text-left text-sm">
                  <thead className="sticky top-0 z-10 border-b border-border/70 bg-muted/90 backdrop-blur-sm">
                    <tr>
                      {[
                        "Date",
                        "Status",
                        "Punches",
                        "Hours",
                        "Device",
                        "Location",
                        "Notes",
                        "",
                      ].map((h) => (
                        <th
                          key={h || "act"}
                          className="px-3 py-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground"
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((row) => (
                      <tr
                        key={row.id}
                        className="border-b border-border/40 transition-colors duration-200 hover:bg-muted/25"
                      >
                        <td className="px-3 py-2 font-mono text-xs">{row.attendanceDate}</td>
                        <td className="px-3 py-2">
                          <span
                            className={cn(
                              "inline-flex rounded-md border px-1.5 py-0.5 text-[10px] font-medium tracking-wide",
                              row.status === "absent"
                                ? "border-transparent bg-hrms-pink text-hrms-danger"
                                : row.status === "late" ||
                                    row.status === "present" ||
                                    row.status === "work_from_home"
                                  ? "border-transparent bg-hrms-mint text-hrms-success"
                                  : row.status === "half_day"
                                    ? "border-transparent bg-hrms-peach text-hrms-warning"
                                    : "border-transparent bg-hrms-blue text-hrms-info",
                            )}
                          >
                            {toTitleCase(row.status)}
                          </span>
                        </td>
                        <td className="max-w-[220px] px-3 py-2 text-xs">
                          {(() => {
                            const punchTimes = row.punches ?? [];
                            if (!punchTimes.length) {
                              return <span className="text-muted-foreground">—</span>;
                            }
                            if (punchTimes.length === 1) {
                              const p = punchTimes[0];
                              return (
                                <span
                                  title={[p.deviceName || p.deviceCode, p.deviceLocation]
                                    .filter(Boolean)
                                    .join(" · ")}
                                  className="inline-flex rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                                >
                                  {formatTime12(p.punchedAt)}
                                </span>
                              );
                            }
                            return (
                              <button
                                type="button"
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border/70 bg-background px-2 text-[11px] font-medium text-primary transition-colors duration-200 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                onClick={() =>
                                  setPunchesPopup({ date: row.attendanceDate, punches: punchTimes })
                                }
                              >
                                View
                                <span className="rounded bg-muted px-1 py-px text-[10px] tabular-nums text-muted-foreground">
                                  {punchTimes.length}
                                </span>
                              </button>
                            );
                          })()}
                        </td>
                        <td className="px-3 py-2 text-xs tabular-nums">
                          {formatHoursMinutes(row.workingHours)}
                        </td>
                        <td className="px-3 py-2 text-xs">{toTitleCase(row.device) || "—"}</td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          {row.location ? toTitleCase(row.location) : "—"}
                        </td>
                        <td
                          className="max-w-[240px] truncate px-3 py-2 text-xs text-muted-foreground"
                          title={row.notes}
                        >
                          {row.notes || "—"}
                        </td>
                        <td className="px-3 py-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="size-7 cursor-pointer transition-colors duration-150 hover:bg-muted"
                            title="Correct attendance"
                            aria-label="Correct attendance"
                            onClick={() => onCorrect(row)}
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <EmsPagination page={page} pageSize={PAGE_SIZE} total={listRows.length} onPageChange={setPage} />
            </>
          )}
        </div>
      )}

      {punchesPopup ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <button
            type="button"
            className="absolute inset-0 cursor-pointer bg-slate-950/40"
            aria-label="Close punches"
            onClick={() => setPunchesPopup(null)}
          />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-border bg-card p-4 shadow-lg">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold tracking-tight">Punches</h3>
                <p className="text-[11px] text-muted-foreground">
                  {punchesPopup.date} · {punchesPopup.punches.length} punch
                  {punchesPopup.punches.length === 1 ? "" : "es"}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 cursor-pointer transition-colors duration-200"
                onClick={() => setPunchesPopup(null)}
              >
                Close
              </Button>
            </div>
            <ul className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
              {punchesPopup.punches.map((p, index) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="font-mono text-xs tabular-nums">{formatTime12(p.punchedAt)}</p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {[p.deviceName || p.deviceCode, p.deviceLocation].filter(Boolean).join(" · ") ||
                        `Punch ${index + 1}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {p.source ? (
                      <span className="rounded-md border border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-medium capitalize text-foreground">
                        {p.source}
                      </span>
                    ) : null}
                    <span className="rounded-md bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      #{index + 1}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
