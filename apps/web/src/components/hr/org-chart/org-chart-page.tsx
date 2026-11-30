"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Minus, Plus, RotateCcw, Search, UserRound, Users, X } from "lucide-react";

import { HrAuthBanner, HrEmptyState } from "@/components/hr/hr-primitives";
import { EmsAvatar, EmsSkeleton } from "@/components/hr/workforce/ems-primitives";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isAuthenticated } from "@/lib/auth";
import {
  buildOrgChildrenByParent,
  countDescendants,
  designationRank,
  orgLeaders,
  personDisplayName,
  pickDefaultOrgRoot,
  reportingForestRoots,
  type OrgChildLink,
  type OrgLinkKind,
} from "@/lib/hr/org-chart-hierarchy";
import { cn } from "@/lib/utils";
import { ApiClientError, formatApiError } from "@/services/api-client";
import { listPeopleRoles, type PeopleRoleRow } from "@/services/people-role-service";

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.75;
const ZOOM_STEP = 0.15;
const ZOOM_DEFAULT = 1;

function personName(row: PeopleRoleRow): string {
  return personDisplayName(row);
}

function personMeta(row: PeopleRoleRow): string {
  const bits = [row.designation, row.employee_code].filter(Boolean);
  return bits.join(" · ");
}

function OrgPersonCard({
  row,
  active,
  compact,
  reportCount,
  linkKind,
  onSelect,
}: {
  row: PeopleRoleRow;
  active?: boolean;
  compact?: boolean;
  reportCount?: number;
  linkKind?: OrgLinkKind;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(row.id)}
      className={cn(
        "group relative z-[1] flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border bg-card px-3 py-3 text-center shadow-sm transition-all duration-200",
        "hover:border-primary/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        active ? "border-primary ring-2 ring-primary/25" : "border-border",
        compact ? "w-[140px] px-2.5 py-2.5" : "w-[168px]",
      )}
    >
      <EmsAvatar name={personName(row)} size={compact ? "sm" : "md"} />
      <span className="w-full truncate text-[12px] font-semibold text-foreground">
        {personName(row)}
      </span>
      <span className="line-clamp-2 min-h-[2rem] w-full text-[10px] leading-tight text-muted-foreground">
        {row.designation || row.employee_code || "—"}
      </span>
      {typeof reportCount === "number" && reportCount > 0 ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
          <Users className="size-2.5" aria-hidden />
          {reportCount}
        </span>
      ) : null}
      {linkKind === "designation" ? (
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
          By designation
        </span>
      ) : null}
    </button>
  );
}

function OrgStem() {
  return (
    <div className="relative flex h-7 w-px items-end justify-center bg-border" aria-hidden>
      <ChevronDown className="absolute -bottom-1.5 size-3.5 text-muted-foreground" />
    </div>
  );
}

const MAX_ORG_DEPTH = 8;

function OrgChildrenRow({
  children,
  childrenByManager,
  byId,
  activeId,
  onSelect,
  depth,
  ancestry,
}: {
  children: OrgChildLink[];
  childrenByManager: Map<string, OrgChildLink[]>;
  byId: Map<string, PeopleRoleRow>;
  activeId: string | null;
  onSelect: (id: string) => void;
  depth: number;
  ancestry: Set<string>;
}) {
  const multi = children.length > 1;

  return (
    <div className="flex flex-col items-center">
      <ul className="flex flex-wrap justify-center">
        {children.map((childLink, index) => {
          const child = byId.get(childLink.id);
          if (!child) return null;
          if (ancestry.has(child.id)) return null;
          const grand = childrenByManager.get(child.id) ?? [];
          const canExpand = depth < MAX_ORG_DEPTH && grand.length > 0;
          const isFirst = index === 0;
          const isLast = index === children.length - 1;
          return (
            <li key={child.id} className="relative flex flex-col items-center px-2.5 pt-4">
              <span
                className="absolute left-1/2 top-0 h-4 w-px -translate-x-1/2 bg-border"
                aria-hidden
              />
              {multi ? (
                <span
                  className={cn(
                    "absolute top-0 h-px bg-border",
                    isFirst ? "left-1/2 right-0" : isLast ? "left-0 right-1/2" : "left-0 right-0",
                  )}
                  aria-hidden
                />
              ) : null}

              {canExpand ? (
                <div className="flex flex-col items-center">
                  <OrgPersonCard
                    row={child}
                    active={child.id === activeId}
                    compact
                    reportCount={grand.length}
                    linkKind={childLink.kind}
                    onSelect={onSelect}
                  />
                  <OrgStem />
                  <OrgChildrenRow
                    children={grand}
                    childrenByManager={childrenByManager}
                    byId={byId}
                    activeId={activeId}
                    onSelect={onSelect}
                    depth={depth + 1}
                    ancestry={new Set([...ancestry, child.id])}
                  />
                </div>
              ) : (
                <OrgPersonCard
                  row={child}
                  active={child.id === activeId}
                  compact
                  reportCount={grand.length}
                  linkKind={childLink.kind}
                  onSelect={onSelect}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function OrgBranch({
  parent,
  children,
  childrenByManager,
  byId,
  activeId,
  onSelect,
}: {
  parent: PeopleRoleRow;
  children: OrgChildLink[];
  childrenByManager: Map<string, OrgChildLink[]>;
  byId: Map<string, PeopleRoleRow>;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const reportingCount = children.filter((c) => c.kind === "reporting").length;
  const designationCount = children.filter((c) => c.kind === "designation").length;

  return (
    <div className="flex flex-col items-center">
      <OrgPersonCard
        row={parent}
        active={parent.id === activeId}
        reportCount={children.length}
        onSelect={onSelect}
      />

      {children.length === 0 ? (
        <div className="mt-5 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center">
          <p className="text-sm font-medium text-foreground">No direct reports</p>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">
            Set a reporting manager on employee profiles to build this person’s team tree. Use search
            to jump to another manager.
          </p>
        </div>
      ) : (
        <>
          <OrgStem />
          {reportingCount > 0 ? (
            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Direct reports
            </p>
          ) : designationCount > 0 ? (
            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Linked by designation
            </p>
          ) : null}
          <OrgChildrenRow
            children={children}
            childrenByManager={childrenByManager}
            byId={byId}
            activeId={activeId}
            onSelect={onSelect}
            depth={1}
            ancestry={new Set([parent.id])}
          />
        </>
      )}
    </div>
  );
}

export function OrgChartPage() {
  const [rows, setRows] = useState<PeopleRoleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchHighlight, setSearchHighlight] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      if (!searchWrapRef.current?.contains(e.target as Node)) setSearchOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, []);

  const load = useCallback(async () => {
    if (!isAuthenticated()) {
      setAuthBlocked(true);
      setLoading(false);
      return;
    }
    setAuthBlocked(false);
    setLoading(true);
    setError(null);
    try {
      const data = await listPeopleRoles();
      const active = data.filter((r) => {
        const status = String(r.status ?? "active").toLowerCase();
        return status !== "deleted" && status !== "archived" && status !== "separated";
      });
      setRows(active);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setAuthBlocked(true);
      } else {
        setError(formatApiError(err, "Couldn't load the org chart. Refresh the page."));
      }
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  // Prefer reporting_manager_id edges; designation fallback only for disconnected leaders.
  const childrenByManager = useMemo(
    () => buildOrgChildrenByParent(rows, { designationFallback: true }),
    [rows],
  );

  const topLeaders = useMemo(
    () => orgLeaders(rows, childrenByManager) as PeopleRoleRow[],
    [rows, childrenByManager],
  );

  const forestRoots = useMemo(
    () => reportingForestRoots(rows, childrenByManager) as PeopleRoleRow[],
    [rows, childrenByManager],
  );

  const defaultRootId = useMemo(
    () => pickDefaultOrgRoot(rows, childrenByManager),
    [rows, childrenByManager],
  );

  useEffect(() => {
    if (rows.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((prev) => {
      if (prev && rows.some((r) => r.id === prev)) return prev;
      return defaultRootId ?? topLeaders[0]?.id ?? rows[0]?.id ?? null;
    });
  }, [rows, defaultRootId, topLeaders]);

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return rows
      .filter((r) => {
        const hay =
          `${personName(r)} ${r.employee_code} ${r.designation} ${r.reporting_manager_name ?? ""} ${r.reporting_manager_code ?? ""}`.toLowerCase();
        return tokens.every((token) => hay.includes(token));
      })
      .sort((a, b) => {
        const an = personName(a).toLowerCase();
        const bn = personName(b).toLowerCase();
        const aStarts = an.startsWith(q) ? 0 : an.includes(q) ? 1 : 2;
        const bStarts = bn.startsWith(q) ? 0 : bn.includes(q) ? 1 : 2;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return (
          designationRank(a.designation) - designationRank(b.designation) ||
          an.localeCompare(bn)
        );
      })
      .slice(0, 12);
  }, [rows, query]);

  useEffect(() => {
    setSearchHighlight(0);
  }, [query]);

  function focusEmployee(id: string) {
    setSelectedId(id);
    setQuery("");
    setSearchOpen(false);
    setSearchHighlight(0);
  }

  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const directReports = selectedId ? (childrenByManager.get(selectedId) ?? []) : [];
  const reportingDirect = directReports.filter((c) => c.kind === "reporting");
  const designationCount = directReports.filter((c) => c.kind === "designation").length;
  const teamSize = selectedId ? countDescendants(selectedId, childrenByManager) : 0;
  const manager = selected?.reporting_manager_id
    ? (byId.get(selected.reporting_manager_id) ?? null)
    : null;
  const managerRoots = forestRoots.filter((r) => (childrenByManager.get(r.id)?.length ?? 0) > 0);

  const zoomPct = Math.round(zoom * 100);

  function zoomIn() {
    setZoom((z) => Math.min(ZOOM_MAX, Math.round((z + ZOOM_STEP) * 100) / 100));
  }
  function zoomOut() {
    setZoom((z) => Math.max(ZOOM_MIN, Math.round((z - ZOOM_STEP) * 100) / 100));
  }
  function zoomReset() {
    setZoom(ZOOM_DEFAULT);
  }

  return (
    <div className="flex h-[calc(100dvh-8.5rem)] min-h-[28rem] flex-col gap-3 pb-2">
      <div className="relative z-40 shrink-0 overflow-visible">
        <PageHeader
          title="Org Chart"
          description="Built from reporting managers — search anyone, click a card to focus their team"
          actions={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div ref={searchWrapRef} className="relative z-50 w-[min(100%,20rem)]">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  ref={searchInputRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  onFocus={() => setSearchOpen(true)}
                  onKeyDown={(e) => {
                    if (!searchOpen && (e.key === "ArrowDown" || e.key === "Enter")) {
                      setSearchOpen(true);
                    }
                    if (!searchHits.length) return;
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSearchOpen(true);
                      setSearchHighlight((i) => (i + 1) % searchHits.length);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSearchOpen(true);
                      setSearchHighlight((i) => (i - 1 + searchHits.length) % searchHits.length);
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const hit = searchHits[searchHighlight] ?? searchHits[0];
                      if (hit) focusEmployee(hit.id);
                    } else if (e.key === "Escape") {
                      setSearchOpen(false);
                      searchInputRef.current?.blur();
                    }
                  }}
                  placeholder="Search by name, Emp ID, or manager…"
                  className="h-8 cursor-text pl-8 pr-8 text-xs"
                  aria-label="Search employees"
                  aria-autocomplete="list"
                  aria-expanded={searchOpen && Boolean(query.trim())}
                  autoComplete="off"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors duration-200 hover:text-foreground"
                    onClick={() => {
                      setQuery("");
                      setSearchOpen(false);
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
                {searchOpen && query.trim() ? (
                  <div
                    role="listbox"
                    className="absolute right-0 top-full z-50 mt-1 w-[min(100vw-2rem,24rem)] overflow-hidden rounded-lg border border-border bg-card shadow-lg"
                  >
                    {searchHits.length ? (
                      <ul className="erp-scroll max-h-72 overflow-auto py-1">
                        {searchHits.map((row, index) => (
                          <li key={row.id} role="option" aria-selected={index === searchHighlight}>
                            <button
                              type="button"
                              className={cn(
                                "flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors duration-150",
                                "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none",
                                (index === searchHighlight || row.id === selectedId) && "bg-muted/50",
                              )}
                              onMouseEnter={() => setSearchHighlight(index)}
                              onClick={() => focusEmployee(row.id)}
                            >
                              <EmsAvatar name={personName(row)} size="sm" />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] font-medium">
                                  {personName(row)}
                                </span>
                                <span className="block truncate text-[11px] text-muted-foreground">
                                  {personMeta(row) || "—"}
                                  {row.reporting_manager_name
                                    ? ` · reports to ${row.reporting_manager_name}`
                                    : ""}
                                </span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="px-3 py-3 text-xs text-muted-foreground">
                        No employee matches “{query.trim()}”. Try a name or Emp ID.
                      </p>
                    )}
                  </div>
                ) : null}
              </div>
              {defaultRootId && selectedId !== defaultRootId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 cursor-pointer"
                  onClick={() => setSelectedId(defaultRootId)}
                >
                  View top of org
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 cursor-pointer"
                onClick={() => void load()}
                disabled={loading}
              >
                Refresh
              </Button>
            </div>
          }
        />
      </div>

      {authBlocked ? (
        <div className="shrink-0">
          <HrAuthBanner />
        </div>
      ) : null}
      {error ? (
        <p className="shrink-0 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {loading && rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <EmsSkeleton rows={10} cards={2} />
        </div>
      ) : rows.length === 0 && !authBlocked ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <HrEmptyState
            title="No employees in scope"
            description="Add employees and set reporting managers under Org Setup → People roles."
          />
        </div>
      ) : (
        <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-muted/30 shadow-sm">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/70 bg-card px-2 py-1.5">
            {managerRoots.length > 1 ? (
              <div className="erp-scroll flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Managers
                </span>
                {managerRoots.slice(0, 24).map((root) => {
                  const count = childrenByManager.get(root.id)?.filter((c) => c.kind === "reporting").length ?? 0;
                  return (
                    <button
                      key={root.id}
                      type="button"
                      onClick={() => setSelectedId(root.id)}
                      className={cn(
                        "shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors duration-150",
                        root.id === selectedId
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
                      )}
                    >
                      {personName(root)}
                      {count > 0 ? ` (${count})` : ""}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="min-w-0 flex-1" />
            )}
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 w-8 cursor-pointer p-0"
                onClick={zoomOut}
                disabled={zoom <= ZOOM_MIN}
                aria-label="Zoom out"
              >
                <Minus className="size-3.5" />
              </Button>
              <span className="min-w-[3rem] text-center text-xs font-medium tabular-nums text-muted-foreground">
                {zoomPct}%
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 w-8 cursor-pointer p-0"
                onClick={zoomIn}
                disabled={zoom >= ZOOM_MAX}
                aria-label="Zoom in"
              >
                <Plus className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 cursor-pointer gap-1 px-2 text-xs"
                onClick={zoomReset}
                disabled={zoom === ZOOM_DEFAULT}
                aria-label="Reset zoom"
              >
                <RotateCcw className="size-3.5" />
                Reset
              </Button>
            </div>
          </div>

          {!selected ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center text-center">
              <UserRound className="size-8 text-muted-foreground/50" aria-hidden />
              <p className="mt-3 text-sm font-medium text-foreground">Search an employee</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Use the search bar above to focus their reporting diagram
              </p>
            </div>
          ) : (
            <div className="erp-scroll min-h-0 flex-1 overflow-x-auto overflow-y-auto">
              <div
                className="inline-block min-w-full px-6 py-8 transition-transform duration-200 motion-reduce:transition-none"
                style={{
                  transform: `scale(${zoom})`,
                  transformOrigin: "top center",
                }}
              >
                <div className="flex min-w-max flex-col items-center">
                  {manager ? (
                    <div className="mb-0 flex flex-col items-center">
                      <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Reports to
                      </p>
                      <OrgPersonCard
                        row={manager}
                        compact
                        reportCount={
                          childrenByManager.get(manager.id)?.filter((c) => c.kind === "reporting")
                            .length
                        }
                        onSelect={setSelectedId}
                      />
                      <OrgStem />
                    </div>
                  ) : null}

                  <OrgBranch
                    parent={selected}
                    children={directReports}
                    childrenByManager={childrenByManager}
                    byId={byId}
                    activeId={selectedId}
                    onSelect={setSelectedId}
                  />

                  <div className="mt-8 flex flex-wrap items-center justify-center gap-3 border-t border-border/70 pt-4 text-xs text-muted-foreground">
                    <Link
                      href={`/hr/workforce/${selected.id}`}
                      className="cursor-pointer font-medium text-primary transition-opacity duration-150 hover:opacity-80"
                    >
                      Open {personName(selected).split(" ")[0]}’s profile
                    </Link>
                    <span aria-hidden>·</span>
                    <span>
                      {reportingDirect.length} direct report
                      {reportingDirect.length === 1 ? "" : "s"}
                      {designationCount > 0 ? ` · ${designationCount} linked by designation` : ""}
                      {teamSize > directReports.length ? ` · ${teamSize} in team` : ""}
                      {rows.length > teamSize + 1 ? ` · ${rows.length} people loaded` : ""}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
