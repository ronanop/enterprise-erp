"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Building2, Plus } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CrmSerialTd,
  CrmSerialTh,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { PageHeader } from "@/components/layout/page-header";
import { CrmListFilterPanel } from "@/components/crm/sales/crm-list-filter-panel";
import { CrmListToolbar } from "@/components/crm/sales/crm-list-toolbar";
import {
  companyColumnLabel,
  companyTableColumnDefs,
  CompanyListColumnPicker,
  type CompanyListColumnId,
  useCompanyListVisibleColumns,
} from "@/components/crm/sales/company-list-columns";
import { useCrmSettingsEffective } from "@/hooks/use-crm-settings";
import { serializeListFilters, type CrmListFilter } from "@/lib/crm/list-filters";
import {
  CrmSortableTh,
  sortRows,
  useTableSort,
  type SortValue,
} from "@/components/crm/sales/crm-table-sort";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canManageModuleUsers, isErpAdmin } from "@/lib/module-access";
import { ApiClientError } from "@/services/api-client";
import { safeEntityHref } from "@/lib/html";
import {
  listCompaniesPaged,
  listCrmMemberOptions,
  requestCompanyAccess,
  type Company,
  type Option,
} from "@/services/sales-crm-service";

type SortKey = CompanyListColumnId;

const PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 250;

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

function formatSource(source: string | null | undefined): string {
  if (!source) return "-";
  return source.replaceAll("_", " ");
}

function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

function useCompanyTable(rows: Company[], ownerLabelById: Map<string, string>) {
  const { settings } = useCrmSettingsEffective();
  const [visibleColumns, setVisibleColumns, columnKeys] = useCompanyListVisibleColumns();
  const { sortBy, sortDir, onSort } = useTableSort<SortKey>("customer_name");

  const columnOrder = useMemo(() => {
    const defs = companyTableColumnDefs(settings).map((c) => c.key);
    const keys = defs.length ? defs : columnKeys;
    return keys.filter((id) => visibleColumns.has(id));
  }, [settings, columnKeys, visibleColumns]);

  const sorted = useMemo(() => {
    const accessors: Record<string, (r: Company) => SortValue> = {
      customer_name: (r) => r.customer_name,
      phone: (r) => r.phone,
      customer_email: (r) => r.customer_email,
      account_owner: (r) =>
        r.account_owner_id
          ? ownerLabelById.get(r.account_owner_id) ?? r.account_owner_name ?? ""
          : "",
      created_at: (r) => r.created_at,
      updated_at: (r) => r.updated_at,
      source: (r) => r.source,
    };
    for (const col of columnOrder) {
      if (col.startsWith("cf_") && !accessors[col]) {
        accessors[col] = (r) =>
          String((r.custom_fields as Record<string, unknown> | undefined)?.[col] ?? "") as SortValue;
      }
    }
    return sortRows(rows, sortBy, sortDir, accessors);
  }, [rows, sortBy, sortDir, ownerLabelById, columnOrder]);

  return {
    settings,
    visibleColumns,
    setVisibleColumns,
    columnKeys,
    columnOrder,
    sortBy,
    sortDir,
    onSort,
    sorted,
  };
}

function CompanyAccountsTable({
  title,
  rows,
  ownerLabelById,
  loading,
  emptyMessage,
  query,
  onQueryChange,
  hasMore,
  loadingMore,
  onLoadMore,
  showRequestAccess,
  requestingId,
  onRequestAccess,
  /** Non-admin discover directory: company name + Request Access only. */
  nameAndAccessOnly = false,
}: {
  title: string;
  rows: Company[];
  ownerLabelById: Map<string, string>;
  loading: boolean;
  emptyMessage: string;
  query: string;
  onQueryChange: (value: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  showRequestAccess?: boolean;
  requestingId?: string | null;
  onRequestAccess?: (row: Company) => void;
  nameAndAccessOnly?: boolean;
}) {
  const {
    settings,
    visibleColumns,
    setVisibleColumns,
    columnKeys,
    columnOrder: fullColumnOrder,
    sortBy,
    sortDir,
    onSort,
    sorted,
  } = useCompanyTable(rows, ownerLabelById);

  const columnOrder = nameAndAccessOnly
    ? (["customer_name"] as CompanyListColumnId[])
    : fullColumnOrder;

  function renderCell(row: Company, col: CompanyListColumnId) {
    if (col.startsWith("cf_")) {
      const val = (row.custom_fields as Record<string, unknown> | undefined)?.[col];
      return val != null && String(val) !== "" ? String(val) : "-";
    }
    switch (col) {
      case "customer_name":
        return row.has_access === false ? (
          <span className="font-medium text-foreground">{row.customer_name}</span>
        ) : (
          <Link
            href={safeEntityHref("/crm/companies", row.id)}
            className="cursor-pointer font-medium hover:underline"
          >
            {row.customer_name}
          </Link>
        );
      case "phone":
        return row.phone ?? "-";
      case "customer_email":
        return row.customer_email ?? "-";
      case "account_owner":
        return row.account_owner_id
          ? ownerLabelById.get(row.account_owner_id) ?? (row.account_owner_name || "-")
          : "-";
      case "created_at":
        return formatDateTime(row.created_at);
      case "updated_at":
        return formatDateTime(row.updated_at);
      case "source":
        return formatSource(row.source);
      default:
        return "-";
    }
  }

  const colSpan = Math.max(columnOrder.length, 1) + 1 + (showRequestAccess ? 1 : 0);

  return (
    <CrmListPanel>
      <CrmListToolbar
        title={title}
        icon={Building2}
        count={sorted.length}
        actions={
          nameAndAccessOnly ? undefined : (
            <CompanyListColumnPicker
              visible={visibleColumns}
              onChange={setVisibleColumns}
              columnKeys={columnKeys}
              settings={settings}
            />
          )
        }
        search={{
          value: query,
          onChange: onQueryChange,
          placeholder: "Search companies…",
        }}
      />

      <div className="erp-scroll overflow-x-auto">
        <table
          className={`w-full text-left text-sm ${nameAndAccessOnly ? "min-w-[360px]" : "min-w-[720px]"}`}
        >
          <thead>
            <tr className={CRM_TABLE_HEAD_ROW}>
              <CrmSerialTh />
              {columnOrder.map((col) => (
                <CrmSortableTh
                  key={col}
                  label={companyColumnLabel(settings, col)}
                  sortKey={col}
                  activeKey={sortBy}
                  dir={sortDir}
                  onSort={onSort}
                />
              ))}
              {showRequestAccess ? (
                <th className="px-4 py-2.5 text-right text-xs font-medium text-muted-foreground">
                  Access
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={colSpan} className="px-4 py-10 text-center text-muted-foreground">
                  Loading companies…
                </td>
              </tr>
            ) : sorted.length === 0 ? (
              <tr>
                <td colSpan={colSpan} className="px-4 py-10 text-center text-muted-foreground">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              sorted.map((row, index) => (
                <tr
                  key={row.id}
                  className="border-b border-border/50 transition-colors last:border-0 hover:bg-accent/30"
                >
                  <CrmSerialTd index={index} />
                  {columnOrder.map((col) => (
                    <td
                      key={col}
                      className={`px-4 py-2.5 text-muted-foreground ${col === "customer_name" ? "text-foreground" : ""}`}
                    >
                      {renderCell(row, col)}
                    </td>
                  ))}
                  {showRequestAccess ? (
                    <td className="px-4 py-2.5 text-right">
                      {row.access_request_status === "pending" ? (
                        <span className="text-xs text-amber-700">Request pending</span>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="cursor-pointer transition-opacity duration-200 hover:opacity-90"
                          disabled={requestingId === row.id}
                          onClick={() => onRequestAccess?.(row)}
                        >
                          {requestingId === row.id ? "Requesting…" : "Request Access"}
                        </Button>
                      )}
                    </td>
                  ) : null}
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
            onClick={onLoadMore}
          >
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </CrmListPanel>
  );
}

export function CompanyListPage() {
  const { user, adminModuleKeys, loading: authLoading } = useAuthUser();
  /** Full directory PII only for CRM module admin or ERP super/tenant admin. */
  const canSeeDirectoryDetails =
    isErpAdmin(user?.userType) ||
    canManageModuleUsers("crm", adminModuleKeys, user?.userType);

  const [myRows, setMyRows] = useState<Company[]>([]);
  const [allRows, setAllRows] = useState<Company[]>([]);
  const [myHasMore, setMyHasMore] = useState(false);
  const [allHasMore, setAllHasMore] = useState(false);
  const [myPage, setMyPage] = useState(1);
  const [allPage, setAllPage] = useState(1);
  const [employees, setEmployees] = useState<Option[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMoreMine, setLoadingMoreMine] = useState(false);
  const [loadingMoreAll, setLoadingMoreAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [requestingId, setRequestingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
  const [appliedFilters, setAppliedFilters] = useState<CrmListFilter[]>([]);
  const filtersQuery = serializeListFilters(appliedFilters);
  const { settings } = useCrmSettingsEffective();

  const ownerLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of employees) map.set(e.id, e.label);
    return map;
  }, [employees]);

  const discoverableRows = useMemo(
    () => allRows.filter((row) => row.has_access !== true),
    [allRows],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mine, all, employeeOptions] = await Promise.all([
        listCompaniesPaged({
          scope: "mine",
          q: debouncedQuery,
          filters: filtersQuery,
          page: 1,
          pageSize: PAGE_SIZE,
        }),
        listCompaniesPaged({
          scope: "all",
          q: debouncedQuery,
          filters: filtersQuery,
          page: 1,
          pageSize: PAGE_SIZE,
        }),
        listCrmMemberOptions().catch(() => [] as Option[]),
      ]);
      setMyRows(mine.rows);
      setAllRows(all.rows);
      setMyHasMore(mine.hasMore);
      setAllHasMore(all.hasMore);
      setMyPage(1);
      setAllPage(1);
      setEmployees(employeeOptions);
    } catch (err) {
      setMyRows([]);
      setAllRows([]);
      setMyHasMore(false);
      setAllHasMore(false);
      setError(err instanceof ApiClientError ? err.message : "Failed to load companies");
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, filtersQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMoreMine() {
    setLoadingMoreMine(true);
    try {
      const next = myPage + 1;
      const page = await listCompaniesPaged({
        scope: "mine",
        q: debouncedQuery,
        filters: filtersQuery,
        page: next,
        pageSize: PAGE_SIZE,
      });
      setMyRows((prev) => [...prev, ...page.rows]);
      setMyHasMore(page.hasMore);
      setMyPage(next);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load more companies");
    } finally {
      setLoadingMoreMine(false);
    }
  }

  async function loadMoreAll() {
    setLoadingMoreAll(true);
    try {
      const next = allPage + 1;
      const page = await listCompaniesPaged({
        scope: "all",
        q: debouncedQuery,
        filters: filtersQuery,
        page: next,
        pageSize: PAGE_SIZE,
      });
      setAllRows((prev) => [...prev, ...page.rows]);
      setAllHasMore(page.hasMore);
      setAllPage(next);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load more companies");
    } finally {
      setLoadingMoreAll(false);
    }
  }

  async function handleRequestAccess(row: Company) {
    setRequestingId(row.id);
    setActionError(null);
    try {
      await requestCompanyAccess(row.id);
      await load();
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : "Failed to request access");
    } finally {
      setRequestingId(null);
    }
  }

  return (
    <CrmPage>
      <PageHeader
        title="Company"
        actions={
          <Link
            href="/crm/companies/new"
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-[0.8rem] font-medium text-primary-foreground shadow-sm transition-opacity duration-200 hover:opacity-90"
          >
            <Plus className="size-3.5" />
            Create Company
          </Link>
        }
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}
      {actionError ? <CrmErrorBanner>{actionError}</CrmErrorBanner> : null}

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <CrmListFilterPanel
          entity="company"
          applied={appliedFilters}
          settings={settings}
          onApply={setAppliedFilters}
          onClear={() => setAppliedFilters([])}
        />
        <div className="min-w-0 flex-1 space-y-4">
          <CompanyAccountsTable
          title="My accounts"
          rows={myRows}
          ownerLabelById={ownerLabelById}
          loading={loading}
          emptyMessage="No accounts in your access list yet. Request access below or create a company."
          query={query}
          onQueryChange={setQuery}
          hasMore={myHasMore}
          loadingMore={loadingMoreMine}
          onLoadMore={() => void loadMoreMine()}
        />

        {!authLoading ? (
          canSeeDirectoryDetails ? (
            <CompanyAccountsTable
              title="All CRM accounts"
              rows={allRows}
              ownerLabelById={ownerLabelById}
              loading={loading}
              emptyMessage="No company accounts found."
              query={query}
              onQueryChange={setQuery}
              hasMore={allHasMore}
              loadingMore={loadingMoreAll}
              onLoadMore={() => void loadMoreAll()}
            />
          ) : (
            <CompanyAccountsTable
              title="All CRM accounts"
              rows={discoverableRows}
              ownerLabelById={ownerLabelById}
              loading={loading}
              emptyMessage="No other company accounts to request."
              query={query}
              onQueryChange={setQuery}
              hasMore={allHasMore}
              loadingMore={loadingMoreAll}
              onLoadMore={() => void loadMoreAll()}
              showRequestAccess
              nameAndAccessOnly
              requestingId={requestingId}
              onRequestAccess={(row) => void handleRequestAccess(row)}
            />
          )
        ) : null}
        </div>
      </div>
    </CrmPage>
  );
}
