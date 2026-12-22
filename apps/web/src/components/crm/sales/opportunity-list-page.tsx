"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Handshake } from "lucide-react";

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
import { CrmSortableTh, sortRows, useTableSort } from "@/components/crm/sales/crm-table-sort";
import { PageHeader } from "@/components/layout/page-header";
import { SalesStageBadge } from "@/components/crm/sales/sales-stage-badge";
import { resolveSalesStageLabel } from "@/lib/crm/sales-blueprint-stages";
import { useCrmSettingsEffective } from "@/hooks/use-crm-settings";
import { useCrmReturnNav } from "@/hooks/use-crm-return-nav";
import { setCrmSidebarFocus } from "@/lib/crm-sidebar-focus";
import { serializeListFilters, type CrmListFilter } from "@/lib/crm/list-filters";
import { formatCrmCode } from "@/lib/crm/format-crm-code";
import { Button } from "@/components/ui/button";
import { ApiClientError } from "@/services/api-client";
import {
  formatInr,
  listOpportunitiesPaged,
  type Opportunity,
} from "@/services/sales-crm-service";

type SortKey = "opportunity_name" | "current_stage" | "expected_revenue" | "created_at" | "status";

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

function formatCreatedDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function OpportunityListPage({
  companyAccountId,
  embedded,
}: {
  companyAccountId?: string;
  embedded?: boolean;
} = {}) {
  const { recordHref } = useCrmReturnNav();
  const [rows, setRows] = useState<Opportunity[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const [appliedFilters, setAppliedFilters] = useState<CrmListFilter[]>([]);
  const filtersQuery = serializeListFilters(appliedFilters);
  const { settings } = useCrmSettingsEffective();
  const { sortBy, sortDir, onSort } = useTableSort<SortKey>("created_at", "desc");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listOpportunitiesPaged({
        company_account_id: companyAccountId,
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
      setError(err instanceof ApiClientError ? err.message : "Failed to load opportunities");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId, debouncedQuery, filtersQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!embedded) setCrmSidebarFocus("opportunities");
  }, [embedded]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const next = page + 1;
      const result = await listOpportunitiesPaged({
        company_account_id: companyAccountId,
        q: debouncedQuery,
        filters: filtersQuery,
        page: next,
        pageSize: PAGE_SIZE,
      });
      setRows((prev) => [...prev, ...result.rows]);
      setHasMore(result.hasMore);
      setPage(next);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load more opportunities");
    } finally {
      setLoadingMore(false);
    }
  }

  const sorted = useMemo(
    () =>
      sortRows(rows, sortBy, sortDir, {
        opportunity_name: (r) => r.opportunity_name,
        current_stage: (r) => r.current_stage,
        expected_revenue: (r) => r.expected_revenue,
        created_at: (r) => r.created_at,
        status: (r) => r.status,
      }),
    [rows, sortBy, sortDir],
  );

  return (
    <CrmPage>
      {!embedded ? (
        <PageHeader
          title="Opportunities"
        />
      ) : null}

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <CrmListFilterPanel
          entity="opportunity"
          applied={appliedFilters}
          settings={settings}
          onApply={setAppliedFilters}
          onClear={() => setAppliedFilters([])}
        />
        <div className="min-w-0 flex-1">
      <CrmListPanel>
        <CrmListToolbar
          title="Opportunities"
          icon={Handshake}
          count={sorted.length}
          search={{
            value: query,
            onChange: setQuery,
            placeholder: "Search opportunities…",
          }}
        />

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[800px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <CrmSerialTh />
                <CrmSortableTh label="Opportunity" sortKey="opportunity_name" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Stage" sortKey="current_stage" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Expected Revenue" sortKey="expected_revenue" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Date Created" sortKey="created_at" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Status" sortKey="status" activeKey={sortBy} dir={sortDir} onSort={onSort} />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    Loading opportunities…
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-muted-foreground">
                    No opportunities yet. Convert a Lead to create one.
                  </td>
                </tr>
              ) : (
                sorted.map((row, index) => (
                  <tr key={row.id} className="border-b border-border/50 last:border-0 hover:bg-accent/30">
                    <CrmSerialTd index={index} />
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      <Link
                        href={recordHref(`/crm/opportunities/${row.id}`, companyAccountId)}
                        className="cursor-pointer hover:underline"
                      >
                        {row.opportunity_name}
                      </Link>
                      <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
                        {formatCrmCode(row.opportunity_code)}
                        {row.status === "won" && row.deal_won_amount != null
                          ? ` · Won ${formatInr(row.deal_won_amount)}`
                          : ""}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <SalesStageBadge
                        label={resolveSalesStageLabel({
                          entityType: "opportunity",
                          blueprintState: row.blueprint_state || row.current_stage,
                          opportunity: row,
                        })}
                        state={row.blueprint_state || row.current_stage}
                        entityType="opportunity"
                      />
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {row.status === "won" && row.deal_won_amount != null
                        ? formatInr(row.deal_won_amount)
                        : formatInr(row.expected_revenue)}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">{formatCreatedDate(row.created_at)}</td>
                    <td className="px-4 py-2.5">
                      <FinanceStatusBadge status={row.status} />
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
