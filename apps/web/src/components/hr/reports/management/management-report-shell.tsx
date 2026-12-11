"use client";

import type { ReactNode } from "react";
import { FileSpreadsheet, FileText, Loader2, RefreshCw } from "lucide-react";

import { HrAuthBanner, HrEmptyState, HrKpiGrid } from "@/components/hr/hr-primitives";
import {
  ReportWorkforceToggle,
  type ReportWorkforceFilter,
} from "@/components/hr/reports/report-list-controls";
import type { KpiItem } from "@/components/hr/reports/management/types";
import { SetupField, SetupInput } from "@/components/hr/setup/setup-drawer";
import { usePageChromeTitle } from "@/components/layout/page-chrome-title";
import { Button } from "@/components/ui/button";

type ExportHandlers = {
  onExcel?: () => void;
  onPdf?: () => void;
  exporting?: boolean;
  disableExports?: boolean;
};

type Props = {
  title: string;
  lastUpdated?: string | null;
  loading?: boolean;
  authError?: boolean;
  kpis: KpiItem[];
  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  workforce: ReportWorkforceFilter;
  onWorkforceChange: (value: ReportWorkforceFilter) => void;
  table: ReactNode;
  empty?: { title: string; description?: string } | null;
  onRefresh: () => void;
  exports?: ExportHandlers;
};

export function ManagementReportShell({
  title,
  lastUpdated,
  loading,
  authError,
  kpis,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  workforce,
  onWorkforceChange,
  table,
  empty,
  onRefresh,
  exports: exportHandlers,
}: Props) {
  usePageChromeTitle(title);
  const busy = Boolean(loading || exportHandlers?.exporting);
  const noExport = Boolean(exportHandlers?.disableExports);
  const topKpis = kpis.slice(0, 4);

  return (
    <div className="space-y-4">
      {authError ? <HrAuthBanner /> : null}

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-sm">
        <SetupField label="From">
          <SetupInput
            type="date"
            value={dateFrom}
            onChange={(e) => onDateFromChange(e.target.value)}
          />
        </SetupField>
        <SetupField label="To">
          <SetupInput type="date" value={dateTo} onChange={(e) => onDateToChange(e.target.value)} />
        </SetupField>
        <div className="pb-1">
          <ReportWorkforceToggle value={workforce} onChange={onWorkforceChange} />
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 pb-0.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy}
            onClick={onRefresh}
          >
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Refresh
          </Button>
          {exportHandlers?.onExcel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={busy || noExport}
              onClick={exportHandlers.onExcel}
            >
              {exportHandlers.exporting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="size-3.5" />
              )}
              Excel
            </Button>
          ) : null}
          {exportHandlers?.onPdf ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              disabled={busy || noExport}
              onClick={exportHandlers.onPdf}
            >
              <FileText className="size-3.5" />
              PDF
            </Button>
          ) : null}
        </div>
      </div>

      {lastUpdated ? (
        <p className="text-[11px] text-muted-foreground">
          Last updated{" "}
          <span className="font-medium tabular-nums text-foreground">{lastUpdated}</span>
        </p>
      ) : null}

      {loading && !topKpis.length ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-[88px] animate-pulse rounded-xl bg-muted/60" aria-hidden />
          ))}
        </div>
      ) : topKpis.length ? (
        <HrKpiGrid items={topKpis} />
      ) : null}

      {loading && empty === undefined ? (
        <p className="text-sm text-muted-foreground">Loading report…</p>
      ) : empty ? (
        <HrEmptyState title={empty.title} description={empty.description} />
      ) : (
        table
      )}
    </div>
  );
}
