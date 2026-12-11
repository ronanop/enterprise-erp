"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type HeaderFilterColumn = {
  key: string;
  label: string;
  filter?: "text" | "select" | "none";
  options?: { value: string; label: string }[];
  className?: string;
  /** Placeholder for text filter — defaults to column label */
  placeholder?: string;
};

function columnHasFilter(col: HeaderFilterColumn): boolean {
  return col.filter === "text" || col.filter === "select";
}

/** Single header row: filter control = column title (no duplicate CODE / EMPLOYEE labels). */
export function ReportHeaderRow({
  columns,
  values,
  onChange,
  showFilters,
}: {
  columns: HeaderFilterColumn[];
  values?: Record<string, string>;
  onChange?: (key: string, value: string) => void;
  showFilters?: boolean;
}) {
  return (
    <tr className="border-b border-border/50">
      {columns.map((col) => {
        const filtered = showFilters && columnHasFilter(col) && values && onChange;
        return (
          <th
            key={col.key}
            className={cn(
              "px-2 py-2 align-bottom font-medium",
              !filtered && "px-3 text-[11px] uppercase tracking-wide text-muted-foreground",
              col.className,
            )}
          >
            {filtered && col.filter === "select" ? (
              <select
                value={values[col.key] ?? ""}
                onChange={(e) => onChange(col.key, e.target.value)}
                className="h-8 w-full min-w-[5rem] cursor-pointer rounded-md border border-border bg-card px-1.5 text-[11px] font-medium normal-case text-foreground transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={col.label}
              >
                <option value="">{col.placeholder ?? col.label}</option>
                {(col.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : filtered && col.filter === "text" ? (
              <input
                type="search"
                value={values[col.key] ?? ""}
                onChange={(e) => onChange(col.key, e.target.value)}
                placeholder={col.placeholder ?? col.label}
                className="h-8 w-full min-w-[5rem] rounded-md border border-border bg-card px-2 text-[11px] font-medium normal-case text-foreground transition-colors duration-200 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={col.label}
              />
            ) : (
              col.label
            )}
          </th>
        );
      })}
    </tr>
  );
}

export function ReportDataTable({
  columns,
  headerFilters,
  filterValues,
  onFilterChange,
  children,
  footer,
  meta,
}: {
  columns: HeaderFilterColumn[];
  headerFilters?: boolean;
  filterValues?: Record<string, string>;
  onFilterChange?: (key: string, value: string) => void;
  children: ReactNode;
  footer?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
      {meta ? (
        <div className="border-b border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {meta}
        </div>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="bg-muted/40">
            <ReportHeaderRow
              columns={columns}
              values={filterValues}
              onChange={onFilterChange}
              showFilters={Boolean(headerFilters && filterValues && onFilterChange)}
            />
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}

export function matchesHeaderFilters(
  haystacks: Record<string, string | number | null | undefined>,
  filters: Record<string, string>,
  exactKeys: string[] = [],
): boolean {
  const exact = new Set(exactKeys);
  for (const [key, raw] of Object.entries(filters)) {
    const q = String(raw || "").trim().toLowerCase();
    if (!q) continue;
    const cell = String(haystacks[key] ?? "").toLowerCase();
    if (exact.has(key)) {
      if (cell !== q) return false;
    } else if (!cell.includes(q)) {
      return false;
    }
  }
  return true;
}
