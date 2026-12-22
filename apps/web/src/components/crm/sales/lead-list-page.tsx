"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { UserPlus } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CrmSerialTd,
  CrmSerialTh,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { FinanceStatusBadge } from "@/components/finance/finance-status-badge";
import { CrmListFilterPanel } from "@/components/crm/sales/crm-list-filter-panel";
import { CrmListToolbar } from "@/components/crm/sales/crm-list-toolbar";
import {
  CrmSortableTh,
  sortRows,
  useTableSort,
  type SortValue,
} from "@/components/crm/sales/crm-table-sort";
import {
  leadColumnLabel,
  leadTableColumnDefs,
  LeadListColumnPicker,
  type LeadListColumnId,
  useLeadListVisibleColumns,
} from "@/components/crm/sales/lead-list-columns";
import { useCrmReturnNav } from "@/hooks/use-crm-return-nav";
import { useCrmSettingsEffective } from "@/hooks/use-crm-settings";
import { PageHeader } from "@/components/layout/page-header";
import { SalesStageBadge } from "@/components/crm/sales/sales-stage-badge";
import { resolveSalesStageLabel } from "@/lib/crm/sales-blueprint-stages";
import { Button } from "@/components/ui/button";
import { ApiClientError } from "@/services/api-client";
import { formatCrmCode } from "@/lib/crm/format-crm-code";
import { serializeListFilters, type CrmListFilter } from "@/lib/crm/list-filters";
import {
  formatInr,
  fullName,
  listSalesLeadsPaged,
  type SalesLead,
} from "@/services/sales-crm-service";

type SortKey = LeadListColumnId;

const PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 250;

function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

export function LeadListPage({
  companyAccountId,
  embedded,
}: {
  companyAccountId?: string;
  embedded?: boolean;
} = {}) {
  const { recordHref } = useCrmReturnNav();
  const [rows, setRows] = useState<SalesLead[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const [appliedFilters, setAppliedFilters] = useState<CrmListFilter[]>([]);
  const filtersQuery = serializeListFilters(appliedFilters);
  const { sortBy, sortDir, onSort } = useTableSort<SortKey>("lead");
  const { settings } = useCrmSettingsEffective();
  const [visibleColumns, setVisibleColumns, columnKeys] = useLeadListVisibleColumns();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listSalesLeadsPaged({
        companyAccountId,
        q: debouncedQuery,
        filters: filtersQuery,
        page: 1,
        pageSize: PAGE_SIZE,
      });
      setRows(result.rows);
      setHasMore(result.hasMore);
      setPage(1);
    } catch (err) {
      setRows([]);
      setHasMore(false);
      setError(err instanceof ApiClientError ? err.message : "Failed to load leads");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId, debouncedQuery, filtersQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = page + 1;
      const result = await listSalesLeadsPaged({
        companyAccountId,
        q: debouncedQuery,
        filters: filtersQuery,
        page: next,
        pageSize: PAGE_SIZE,
      });
      setRows((prev) => [...prev, ...result.rows]);
      setHasMore(result.hasMore);
      setPage(next);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load more leads");
    } finally {
      setLoadingMore(false);
    }
  }

  const orderedColumns = useMemo(() => {
    const defs = leadTableColumnDefs(settings).map((c) => c.key);
    const keys = defs.length ? defs : columnKeys;
    return keys.filter((id) => visibleColumns.has(id));
  }, [settings, columnKeys, visibleColumns]);

  const sorted = useMemo(() => {
    const accessors: Record<string, (r: SalesLead) => SortValue> = {
      lead: (r) => fullName(r),
      mobile: (r) => r.mobile,
      expected_amount: (r) => r.expected_amount,
      blueprint_state: (r) => r.blueprint_state,
      status: (r) => r.status,
    };
    for (const col of orderedColumns) {
      if (col.startsWith("cf_") && !accessors[col]) {
        accessors[col] = (r) =>
          String((r.custom_fields as Record<string, unknown> | undefined)?.[col] ?? "") as SortValue;
      }
    }
    return sortRows(rows, sortBy, sortDir, accessors);
  }, [rows, sortBy, sortDir, orderedColumns]);

  function renderCell(row: SalesLead, col: LeadListColumnId) {
    if (col.startsWith("cf_")) {
      const val = (row.custom_fields as Record<string, unknown> | undefined)?.[col];
      return val != null && String(val) !== "" ? String(val) : "-";
    }
    switch (col) {
      case "lead":
        return (
          <Link
            href={recordHref(`/crm/leads/${row.id}`, companyAccountId)}
            className="cursor-pointer hover:underline"
          >
            {fullName(row)} · {formatCrmCode(row.lead_code)}
          </Link>
        );
      case "mobile":
        return row.mobile;
      case "expected_amount":
        return row.expected_amount ? formatInr(row.expected_amount) : "-";
      case "blueprint_state":
        return (
          <SalesStageBadge
            label={resolveSalesStageLabel({
              entityType: "lead",
              blueprintState: row.blueprint_state,
              lead: row,
            })}
            state={row.blueprint_state}
            entityType="lead"
          />
        );
      case "status":
        return <FinanceStatusBadge status={row.status} />;
      default:
        return "-";
    }
  }

  return (
    <CrmPage>
      {!embedded ? <PageHeader title="Leads" /> : null}

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <CrmListFilterPanel
          entity="lead"
          applied={appliedFilters}
          settings={settings}
          onApply={setAppliedFilters}
          onClear={() => setAppliedFilters([])}
        />
        <div className="min-w-0 flex-1">
      <CrmListPanel>
        <CrmListToolbar
          title="Leads"
          icon={UserPlus}
          count={sorted.length}
          search={{
            value: query,
            onChange: setQuery,
            placeholder: "Search leads…",
          }}
          actions={
            <LeadListColumnPicker
              visible={visibleColumns}
              onChange={setVisibleColumns}
              columnKeys={columnKeys}
              settings={settings}
            />
          }
        />

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[800px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <CrmSerialTh />
                {orderedColumns.map((col) => (
                  <CrmSortableTh
                    key={col}
                    label={leadColumnLabel(settings, col)}
                    sortKey={col}
                    activeKey={sortBy}
                    dir={sortDir}
                    onSort={onSort}
                  />
                ))}
                <th className="px-4 py-2.5 font-medium tracking-wide uppercase">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td
                    colSpan={orderedColumns.length + 2}
                    className="px-4 py-10 text-center text-muted-foreground"
                  >
                    Loading leads…
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td
                    colSpan={orderedColumns.length + 2}
                    className="px-4 py-10 text-center text-muted-foreground"
                  >
                    No active leads. Converted leads appear under Opportunities only.
                  </td>
                </tr>
              ) : (
                sorted.map((row, index) => (
                  <tr key={row.id} className="border-b border-border/50 last:border-0 hover:bg-accent/30">
                    <CrmSerialTd index={index} />
                    {orderedColumns.map((col) => (
                      <td
                        key={col}
                        className={
                          col === "lead"
                            ? "px-4 py-2.5 font-medium text-foreground"
                            : "px-4 py-2.5 text-muted-foreground"
                        }
                      >
                        {renderCell(row, col)}
                      </td>
                    ))}
                    <td className="px-4 py-2.5">
                      <Link
                        href={recordHref(`/crm/leads/${row.id}`, companyAccountId)}
                        className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border/80 bg-background px-2.5 text-xs font-medium transition-colors duration-200 hover:bg-muted/50"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {hasMore && !loading ? (
          <div className="flex justify-center border-t border-border/60 px-4 py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-opacity duration-200 hover:opacity-90"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </CrmListPanel>
        </div>
      </div>
    </CrmPage>
  );
}
