"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatApiError } from "@/services/api-client";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, RefreshCw, Search } from "lucide-react";

import { HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import { SetupField, SetupSelect } from "@/components/hr/setup/setup-drawer";
import { SetupToastHost, toast } from "@/components/hr/setup/setup-toast";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  buildPayrollCycle,
  readPayrollCutoverDay,
  resolvePayrollCutoverForWorkforce,
  writePayrollCutoverDay,
} from "@/lib/payroll-cycle";
import { splitPresentAndHalf } from "@/lib/payroll-attendance-cycle";
import { formatInr } from "@/services/payroll-service";
import {
  previewPayrollRunEmployees,
  runPayroll,
  isMonthLocked,
  workforceCategoryLabel,
} from "@/services/payroll-management-service";
import {
  monthLabel,
  type PayrollAttendanceOverride,
  type PayrollRunEmployeeLine,
  type PayrollWorkforceCategory,
} from "@/types/payroll-management";

const LIST_HREF = "/hr/payroll?section=run-payroll";
const PREVIEW_CACHE_KEY = "erp_pay_preview_cache_v3";
const UUID_LIKE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function displayCode(code?: string | null, fallbackId?: string): string {
  const c = String(code ?? "").trim();
  if (c && !UUID_LIKE.test(c)) return c;
  const id = String(fallbackId ?? "").trim();
  if (id && !UUID_LIKE.test(id)) return id;
  return "—";
}

type PreviewCacheEntry = {
  month: string;
  cutoverDay: number;
  workforceCategory: PayrollWorkforceCategory;
  lines: PayrollRunEmployeeLine[];
  savedAt: string;
};

function cacheKey(month: string, cutoverDay: number, category: PayrollWorkforceCategory) {
  return `${month}|${cutoverDay}|${category}`;
}

function readPreviewCache(
  month: string,
  cutoverDay: number,
  category: PayrollWorkforceCategory,
): PreviewCacheEntry | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PREVIEW_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, PreviewCacheEntry>;
    const hit = map[cacheKey(month, cutoverDay, category)];
    if (!hit?.lines?.length) return null;
    return hit;
  } catch {
    return null;
  }
}

function writePreviewCache(entry: PreviewCacheEntry) {
  if (typeof window === "undefined") return;
  try {
    const raw = sessionStorage.getItem(PREVIEW_CACHE_KEY);
    const map = (raw ? JSON.parse(raw) : {}) as Record<string, PreviewCacheEntry>;
    map[cacheKey(entry.month, entry.cutoverDay, entry.workforceCategory)] = entry;
    sessionStorage.setItem(PREVIEW_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore quota */
  }
}

function monthOptions(count = 12) {
  const now = new Date();
  return Array.from({ length: count }).map((_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    return { value: ym, label: monthLabel(ym) };
  });
}

function recomputeLine(
  line: PayrollRunEmployeeLine,
  next: {
    presentDays?: number;
    leaveDays?: number;
    weeklyOff?: number;
    lopDays?: number;
  },
): PayrollRunEmployeeLine {
  const period = line.periodDays || line.workingDaysInCycle || 30;
  const clamp = (n: number) => Math.max(0, Math.round(n * 10) / 10);
  const presentDays =
    next.presentDays != null ? clamp(next.presentDays) : line.presentDays;
  const leaveDays = next.leaveDays != null ? clamp(next.leaveDays) : line.leaveDays;
  const weeklyOff =
    next.weeklyOff != null ? clamp(next.weeklyOff) : (line.weeklyOff ?? 0);
  const lopDays =
    next.lopDays != null
      ? Math.min(period, clamp(next.lopDays))
      : (line.lopDays ?? line.absentDays);
  const payableDays = Math.max(0, Math.round((period - lopDays) * 10) / 10);
  const factor = period > 0 ? Math.min(1, Math.max(0, payableDays / period)) : 1;
  const monthly = line.monthlyCtc || 0;
  const prevFactor =
    line.attendanceFactor > 0
      ? line.attendanceFactor
      : period > 0 && line.payableDays != null
        ? line.payableDays / period
        : 1;
  const baseNet = prevFactor > 0 ? line.net / prevFactor : monthly;
  return {
    ...line,
    presentDays,
    leaveDays,
    weeklyOff,
    lopDays,
    absentDays: lopDays,
    payableDays,
    periodDays: period,
    workingDaysInCycle: period,
    attendanceFactor: Math.round(factor * 1000) / 1000,
    net: Math.round(baseNet * factor),
    gross: Math.round((prevFactor > 0 ? line.gross / prevFactor : monthly) * factor),
    deductionTotal: Math.round(
      (prevFactor > 0 ? line.deductionTotal / prevFactor : monthly * 0.12) * factor,
    ),
  };
}

export function PayrollRunNewPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [month, setMonth] = useState(
    () => searchParams.get("month")?.slice(0, 7) || defaultMonth,
  );
  const [officeCutoverDay, setOfficeCutoverDay] = useState(() => {
    const fromQuery = Number(searchParams.get("cutover") || "");
    return Number.isFinite(fromQuery) && fromQuery >= 1 && fromQuery <= 28
      ? fromQuery
      : readPayrollCutoverDay();
  });
  const [workforceCategory, setWorkforceCategory] = useState<PayrollWorkforceCategory>(() =>
    searchParams.get("workforce") === "client" ? "client" : "office",
  );
  const [lines, setLines] = useState<PayrollRunEmployeeLine[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [fromCache, setFromCache] = useState(false);
  const [running, setRunning] = useState(false);
  const [locked, setLocked] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const options = useMemo(() => monthOptions(), []);

  /** Client = calendar month (1–last); Office = configured cutover (e.g. 21–20). */
  const cutoverDay = resolvePayrollCutoverForWorkforce(workforceCategory, officeCutoverDay);
  const cycle = useMemo(() => buildPayrollCycle(month, cutoverDay), [month, cutoverDay]);
  const payableCount = useMemo(() => lines.filter((l) => l.monthlyCtc > 0).length, [lines]);
  const canEditDays = workforceCategory === "client" && !loading;

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) =>
      [l.employeeName, l.employeeCode, l.employeeId, l.department].join(" ").toLowerCase().includes(q),
    );
  }, [lines, search]);

  const loadPreview = useCallback(
    async (force: boolean) => {
      setLocked(isMonthLocked(month));
      if (!force) {
        const cached = readPreviewCache(month, cutoverDay, workforceCategory);
        if (cached) {
          setLines(cached.lines);
          setFromCache(true);
          setLoading(false);
          return;
        }
      }
      setLoading(true);
      setFromCache(false);
      try {
        const { lines: next } = await previewPayrollRunEmployees(month, cutoverDay, {
          workforceCategory,
        });
        setLines(next);
        writePreviewCache({
          month,
          cutoverDay,
          workforceCategory,
          lines: next,
          savedAt: new Date().toISOString(),
        });
      } catch (err) {
        setLines([]);
        toast(formatApiError(err, "Couldn't load attendance for payroll."), "error");
      } finally {
        setLoading(false);
      }
    },
    [month, cutoverDay, workforceCategory],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      await loadPreview(reloadTick > 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadPreview, reloadTick]);

  function patchLine(
    employeeId: string,
    patch: {
      presentDays?: number;
      leaveDays?: number;
      weeklyOff?: number;
      lopDays?: number;
    },
  ) {
    if (workforceCategory !== "client") return;
    setLines((prev) => {
      const next = prev.map((line) =>
        line.employeeId === employeeId || line.employeeCode === employeeId
          ? recomputeLine(line, patch)
          : line,
      );
      writePreviewCache({
        month,
        cutoverDay,
        workforceCategory,
        lines: next,
        savedAt: new Date().toISOString(),
      });
      return next;
    });
  }

  async function handleGenerate() {
    if (locked) {
      toast("This month is locked", "error");
      return;
    }
    setRunning(true);
    try {
      const overrides: PayrollAttendanceOverride[] =
        workforceCategory === "client"
          ? lines.map((l) => ({
              employeeId: l.employeeId,
              presentDays: l.presentDays,
              leaveDays: l.leaveDays,
              weeklyOff: l.weeklyOff ?? 0,
              lopDays: l.lopDays ?? l.absentDays,
            }))
          : [];
      const run = await runPayroll(month, cutoverDay, {
        workforceCategory,
        attendanceOverrides: overrides,
      });
      toast(
        `${workforceCategoryLabel(workforceCategory)} payroll updated for ${monthLabel(month)}`,
      );
      router.push(`/hr/payroll/runs/${run.id}`);
    } catch (e) {
      toast(formatApiError(e, "Couldn't complete that action. Try again."), "error");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-5">
      <SetupToastHost />
      <PageHeader
        title="Generate payroll"
        backHref={LIST_HREF}
        backLabel="payroll runs"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading || running}
              onClick={() => setReloadTick((n) => n + 1)}
            >
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              Refresh attendance
            </Button>
            <Button
              type="button"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={loading || running || locked || payableCount === 0}
              onClick={() => void handleGenerate()}
            >
              {running ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {running
                ? "Generating…"
                : locked
                  ? "Month locked"
                  : `Generate ${workforceCategoryLabel(workforceCategory)}`}
            </Button>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-4">
        <SetupField label="Workforce" required>
          <SetupSelect
            value={workforceCategory}
            onChange={(e) => setWorkforceCategory(e.target.value as PayrollWorkforceCategory)}
          >
            <option value="office">Office</option>
            <option value="client">Client</option>
          </SetupSelect>
        </SetupField>
        <SetupField label="Month">
          <SetupSelect value={month} onChange={(e) => setMonth(e.target.value)}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SetupSelect>
        </SetupField>
        {workforceCategory === "client" ? (
          <SetupField label="Period type">
            <p className="flex h-8 items-center text-sm">Calendar month (1 – last)</p>
          </SetupField>
        ) : (
          <SetupField label="Cutover day">
            <SetupSelect
              value={String(officeCutoverDay)}
              onChange={(e) => {
                const day = Number(e.target.value);
                setOfficeCutoverDay(day);
                writePayrollCutoverDay(day);
              }}
            >
              {Array.from({ length: 28 }).map((_, i) => {
                const day = i + 1;
                return (
                  <option key={day} value={day}>
                    {day}
                  </option>
                );
              })}
            </SetupSelect>
          </SetupField>
        )}
        <SetupField label="Pay cycle">
          <p className="flex h-8 items-center text-sm tabular-nums">{cycle.label}</p>
        </SetupField>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <HrStatusBadge status={workforceCategoryLabel(workforceCategory)} />
        <span>
          {workforceCategory === "client"
            ? "Client: calendar month (not 21–20). Present, Leave, WO, and LOP are editable. Payable = 30 − LOP."
            : "Office: 21–20 attendance cycle (cutover configurable). Attendance read-only from biometric + leave."}
        </span>
        {fromCache && !loading ? (
          <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5">
            Using saved attendance — Refresh attendance to recalculate
          </span>
        ) : null}
      </div>

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search employee name or code…"
          className="h-9 pl-8"
        />
      </div>

      {loading ? (
        <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card px-4 py-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Calculating present / leave / LOP for {workforceCategoryLabel(workforceCategory)} employees…
          Stay on this page — closing a popup used to cancel this.
        </div>
      ) : lines.length === 0 ? (
        <HrEmptyState
          title={`No ${workforceCategoryLabel(workforceCategory).toLowerCase()} employees`}
          description={
            workforceCategory === "client"
              ? "Only people tagged client_side with salary appear here. Import with Client template or set tag on the profile."
              : "Assign salary to office_staff, or switch Office / Client above."
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border/70">
          <div className="border-b border-border/60 px-3 py-2 text-xs text-muted-foreground">
            {visible.length} employee{visible.length === 1 ? "" : "s"}
            {payableCount
              ? ` · ${payableCount} with assigned salary`
              : " · assign salary to enable Generate"}
            {` · tag ${workforceCategory === "client" ? "client_side" : "office_staff"}`}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px] text-left text-sm">
              <thead className="border-b bg-muted/40 text-[11px] uppercase text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Present</th>
                  <th className="px-3 py-2 font-medium">Leave</th>
                  <th className="px-3 py-2 font-medium" title="Weekly off">
                    WO
                  </th>
                  <th
                    className="px-3 py-2 font-medium"
                    title="Loss of pay — unpaid days deducted from salary"
                  >
                    LOP
                  </th>
                  <th className="px-3 py-2 font-medium">Payable</th>
                  <th className="px-3 py-2 font-medium">Salary</th>
                  <th className="px-3 py-2 font-medium">Net</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((l) => {
                  const att = splitPresentAndHalf(l.presentDays, l.halfDays);
                  const presentValue =
                    att.half > 0 ? att.present + att.half * 0.5 : att.present;
                  const code = displayCode(l.employeeCode, l.employeeId);
                  const dayMax = l.periodDays || 30;
                  return (
                    <tr key={l.employeeId} className="border-b border-border/50">
                      <td className="px-3 py-2">
                        <p className="font-medium">{l.employeeName}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {code}
                          {l.department && l.department !== "—"
                            ? ` · ${l.department}`
                            : ""}
                        </p>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {canEditDays ? (
                          <Input
                            type="number"
                            min={0}
                            max={dayMax}
                            step={0.5}
                            className="h-7 w-16 cursor-pointer text-right tabular-nums transition-colors duration-200"
                            value={presentValue}
                            onChange={(e) =>
                              patchLine(l.employeeId, {
                                presentDays: Number(e.target.value),
                              })
                            }
                          />
                        ) : (
                          presentValue
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {canEditDays ? (
                          <Input
                            type="number"
                            min={0}
                            max={dayMax}
                            step={0.5}
                            className="h-7 w-16 cursor-pointer text-right tabular-nums transition-colors duration-200"
                            value={l.leaveDays}
                            onChange={(e) =>
                              patchLine(l.employeeId, {
                                leaveDays: Number(e.target.value),
                              })
                            }
                          />
                        ) : (
                          l.leaveDays
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {canEditDays ? (
                          <Input
                            type="number"
                            min={0}
                            max={dayMax}
                            step={0.5}
                            className="h-7 w-16 cursor-pointer text-right tabular-nums transition-colors duration-200"
                            value={l.weeklyOff ?? 0}
                            onChange={(e) =>
                              patchLine(l.employeeId, {
                                weeklyOff: Number(e.target.value),
                              })
                            }
                          />
                        ) : (
                          (l.weeklyOff ?? 0)
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {canEditDays ? (
                          <Input
                            type="number"
                            min={0}
                            max={dayMax}
                            step={0.5}
                            className="h-7 w-16 cursor-pointer text-right tabular-nums transition-colors duration-200"
                            value={l.lopDays ?? l.absentDays}
                            onChange={(e) =>
                              patchLine(l.employeeId, {
                                lopDays: Number(e.target.value),
                              })
                            }
                          />
                        ) : (
                          (l.lopDays ?? l.absentDays)
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {l.payableDays}/{l.periodDays || l.workingDaysInCycle || 30}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {l.monthlyCtc > 0 ? formatInr(l.monthlyCtc) : "—"}
                      </td>
                      <td className="px-3 py-2 tabular-nums font-medium">
                        {l.monthlyCtc > 0 ? formatInr(l.net) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
