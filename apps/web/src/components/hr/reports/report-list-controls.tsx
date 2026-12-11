"use client";

import { useEffect, useMemo, useState } from "react";

import { EmsPagination } from "@/components/hr/workforce/ems-primitives";
import { cn } from "@/lib/utils";
import {
  matchesWorkforceCategory,
  type PayrollWorkforceCategory,
} from "@/services/payroll-management-service";

export type ReportWorkforceFilter = "all" | PayrollWorkforceCategory;

export const REPORT_PAGE_SIZE = 10;

const WORKFORCE_OPTS: { value: ReportWorkforceFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "office", label: "Office" },
  { value: "client", label: "Client" },
];

export function ReportWorkforceToggle({
  value,
  onChange,
}: {
  value: ReportWorkforceFilter;
  onChange: (value: ReportWorkforceFilter) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Workforce">
      {WORKFORCE_OPTS.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            className={cn(
              "cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-200",
              active
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground",
            )}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function employeeMatchesWorkforceFilter(
  tags: string[] | null | undefined,
  filter: ReportWorkforceFilter,
): boolean {
  if (filter === "all") return true;
  return matchesWorkforceCategory({ tags: tags ?? [] }, filter);
}

export function useReportPaging<T>(rows: T[], pageSize: number = REPORT_PAGE_SIZE) {
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [rows, pageSize]);

  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, pageCount);

  const pageRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, safePage, pageSize]);

  return {
    page: safePage,
    setPage,
    pageRows,
    pageSize,
    total,
    Pagination: (
      <EmsPagination
        page={safePage}
        pageSize={pageSize}
        total={total}
        onPageChange={setPage}
      />
    ),
  };
}
