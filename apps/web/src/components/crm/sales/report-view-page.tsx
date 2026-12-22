"use client";

import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Filter,
  GripVertical,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
} from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CRM_TABLE_HEAD_CELL,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { ReportFilterPanel } from "@/components/crm/sales/report-filter-panel";
import { ReportStageAwareCell } from "@/components/crm/sales/report-stage-cell";
import { FinanceField } from "@/components/finance/journals/finance-form-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RowActionsItem, RowActionsMenu } from "@/components/ui/row-actions-menu";
import { useAuthUser } from "@/hooks/use-auth-user";
import { formatReportCellValue } from "@/lib/crm/report-amount";
import {
  REPORT_PAGE_SIZES,
  applyReportFilters,
  applyReportSearch,
  draftsToFilters,
  filtersToDrafts,
  formatRelativeUpdated,
  mergePreservedOrder,
  moveListBlock,
  moveListItem,
  newReportFilterDraft,
  paginateReportRows,
  reportRecordHref,
  reportRowId,
  sortReportRows,
  type ReportFilterDraft,
} from "@/lib/crm/report-runtime";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  cloneSavedCrmReport,
  deleteSavedCrmReport,
  exportCrmReportCsv,
  exportCrmReportXlsx,
  getSavedCrmReport,
  runCrmReport,
  updateSavedCrmReport,
  type CrmReportRunResult,
  type CrmSavedReport,
} from "@/services/crm-reports-service";

export function ReportViewPage({ reportId }: { reportId: string }) {
  const router = useRouter();
  const { user } = useAuthUser();
  const [report, setReport] = useState<CrmSavedReport | null>(null);
  const [run, setRun] = useState<CrmReportRunResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState<"clone" | "export" | "csv" | "delete" | "settings" | null>(
    null,
  );
  const [lastFetchedAt, setLastFetchedAt] = useState<Date | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const [filterOpen, setFilterOpen] = useState(true);
  const [filterDrafts, setFilterDrafts] = useState<ReportFilterDraft[]>([
    newReportFilterDraft(),
  ]);
  const [appliedFilters, setAppliedFilters] = useState(() => draftsToFilters([]));
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<(typeof REPORT_PAGE_SIZES)[number]>(200);
  const [showDetails, setShowDetails] = useState(false);
  const [expandedRows, setExpandedRows] = useState<Set<number>>(() => new Set());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsName, setSettingsName] = useState("");
  const [settingsFolder, setSettingsFolder] = useState("");
  const [settingsDescription, setSettingsDescription] = useState("");
  const [columnKeys, setColumnKeys] = useState<string[]>([]);
  const [rowOrderIds, setRowOrderIds] = useState<string[]>([]);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(() => new Set());
  const [dragColKey, setDragColKey] = useState<string | null>(null);
  const [dragRowId, setDragRowId] = useState<string | null>(null);
  const [persistingColumns, setPersistingColumns] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const saved = await getSavedCrmReport(reportId);
      const columns = saved.definition_json?.columns ?? [];
      // Load unfiltered rows so view-side Clear / Add Field filters work fully.
      const result = await runCrmReport({
        primary_module: saved.primary_module,
        columns,
      });
      setReport(saved);
      setRun(result);
      setLastFetchedAt(new Date());
      const drafts = filtersToDrafts(saved.definition_json?.filters);
      setFilterDrafts(drafts);
      setAppliedFilters(draftsToFilters(drafts));
      setPage(1);
      setExpandedRows(new Set());
      setSelectedRowIds(new Set());
      setColumnKeys(result.columns.map((c) => c.key));
      setRowOrderIds([]);
    } catch (err) {
      setReport(null);
      setRun(null);
      setError(formatApiError(err, "Failed to load report"));
    } finally {
      setLoading(false);
    }
  }, [reportId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const columnMetaByKey = useMemo(() => {
    const map = new Map((run?.columns ?? []).map((c) => [c.key, c]));
    return map;
  }, [run]);

  const columns = useMemo(() => {
    const keys =
      columnKeys.length > 0
        ? columnKeys
        : (run?.columns ?? []).map((c) => c.key);
    return keys
      .map((key) => columnMetaByKey.get(key))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
  }, [columnKeys, columnMetaByKey]);

  const baseFilteredRows = useMemo(() => {
    if (!run) return [];
    const afterSavedAndAdhoc = applyReportFilters(run.rows, appliedFilters);
    const afterSearch = applyReportSearch(afterSavedAndAdhoc, columns, search);
    return sortReportRows(afterSearch, sortKey, sortDir);
  }, [run, appliedFilters, columns, search, sortKey, sortDir]);

  const baseFilteredRowIds = useMemo(
    () => baseFilteredRows.map((row, index) => reportRowId(row, index)),
    [baseFilteredRows],
  );

  useEffect(() => {
    setRowOrderIds((prev) => {
      const next = mergePreservedOrder(prev, baseFilteredRowIds);
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
      return next;
    });
    setSelectedRowIds((prev) => {
      if (prev.size === 0) return prev;
      const avail = new Set(baseFilteredRowIds);
      const next = new Set<string>();
      for (const id of prev) {
        if (avail.has(id)) next.add(id);
      }
      if (next.size === prev.size) return prev;
      return next;
    });
  }, [baseFilteredRowIds]);

  const filteredRows = useMemo(() => {
    if (sortKey || rowOrderIds.length === 0) return baseFilteredRows;
    const byId = new Map(
      baseFilteredRows.map((row, index) => [reportRowId(row, index), row] as const),
    );
    const ordered: Record<string, unknown>[] = [];
    for (const id of rowOrderIds) {
      const row = byId.get(id);
      if (row) {
        ordered.push(row);
        byId.delete(id);
      }
    }
    for (const row of byId.values()) ordered.push(row);
    return ordered;
  }, [baseFilteredRows, rowOrderIds, sortKey]);

  const filteredRowIds = useMemo(
    () => filteredRows.map((row, index) => reportRowId(row, index)),
    [filteredRows],
  );

  useEffect(() => {
    if (!run) return;
    const available = run.columns.map((c) => c.key);
    setColumnKeys((prev) =>
      prev.length === 0 ? available : mergePreservedOrder(prev, available),
    );
  }, [run]);

  const paged = useMemo(
    () => paginateReportRows(filteredRows, page, pageSize),
    [filteredRows, page, pageSize],
  );

  const pageRowIds = useMemo(
    () => paged.pageRows.map((row, idx) => reportRowId(row, (paged.page - 1) * pageSize + idx)),
    [paged.pageRows, paged.page, pageSize],
  );

  const allPageSelected =
    pageRowIds.length > 0 && pageRowIds.every((id) => selectedRowIds.has(id));
  const somePageSelected = pageRowIds.some((id) => selectedRowIds.has(id));

  useEffect(() => {
    if (page !== paged.page) setPage(paged.page);
  }, [page, paged.page]);

  function toggleSort(key: string) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
    setPage(1);
  }

  async function persistColumnOrder(nextKeys: string[]) {
    if (!report) {
      setColumnKeys(nextKeys);
      return;
    }
    setColumnKeys(nextKeys);
    setPersistingColumns(true);
    try {
      const updated = await updateSavedCrmReport(report.id, {
        columns: nextKeys,
        version: report.version,
      });
      setReport(updated);
      if (run) {
        const byKey = new Map(run.columns.map((c) => [c.key, c]));
        setRun({
          ...run,
          columns: nextKeys
            .map((key) => byKey.get(key))
            .filter((c): c is NonNullable<typeof c> => Boolean(c)),
        });
      }
    } catch (err) {
      setError(formatApiError(err, "Failed to save column order"));
    } finally {
      setPersistingColumns(false);
    }
  }

  function onDropColumn(targetKey: string) {
    if (!dragColKey || dragColKey === targetKey) {
      setDragColKey(null);
      return;
    }
    const keys = columns.map((c) => c.key);
    const from = keys.indexOf(dragColKey);
    const to = keys.indexOf(targetKey);
    setDragColKey(null);
    if (from < 0 || to < 0) return;
    void persistColumnOrder(moveListItem(keys, from, to));
  }

  function onDropRow(targetId: string) {
    if (!dragRowId) {
      setDragRowId(null);
      return;
    }
    const moving =
      selectedRowIds.has(dragRowId) && selectedRowIds.size > 1
        ? filteredRowIds.filter((id) => selectedRowIds.has(id))
        : [dragRowId];
    setRowOrderIds((prev) => {
      const base = mergePreservedOrder(prev, filteredRowIds);
      return moveListBlock(base, moving, targetId);
    });
    // Manual row order wins over sort until the user sorts again.
    setSortKey(null);
    setDragRowId(null);
  }

  function toggleRowSelected(id: string) {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllPage() {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const id of pageRowIds) next.delete(id);
      } else {
        for (const id of pageRowIds) next.add(id);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelectedRowIds(new Set());
  }

  const exportRows = useMemo(() => {
    if (selectedRowIds.size === 0) return filteredRows;
    const selected = filteredRows.filter((row, index) =>
      selectedRowIds.has(reportRowId(row, index)),
    );
    return selected.length > 0 ? selected : filteredRows;
  }, [filteredRows, selectedRowIds]);

  function applyFilters() {
    setAppliedFilters(draftsToFilters(filterDrafts));
    setPage(1);
    setExpandedRows(new Set());
  }

  function clearFilters() {
    const blank = [newReportFilterDraft()];
    setFilterDrafts(blank);
    setAppliedFilters([]);
    setPage(1);
  }

  function toggleRowDetails(index: number) {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function onClone() {
    setMenuOpen(false);
    setBusy("clone");
    setError(null);
    try {
      const cloned = await cloneSavedCrmReport(reportId);
      router.push(`/crm/reports/${cloned.id}`);
    } catch (err) {
      setError(formatApiError(err, "Failed to clone report"));
      setBusy(null);
    }
  }

  async function onExport() {
    if (!report || !run) return;
    setMenuOpen(false);
    setBusy("export");
    setError(null);
    try {
      const userName = user?.displayName?.trim() || user?.email?.trim() || "User";
      const exportRun: CrmReportRunResult = {
        ...run,
        columns,
        rows: exportRows,
        record_count: exportRows.length,
      };
      await exportCrmReportXlsx({
        reportName: report.report_name,
        userName,
        run: exportRun,
      });
    } catch (err) {
      setError(formatApiError(err, "Failed to export Excel"));
    } finally {
      setBusy(null);
    }
  }

  function onExportCsv() {
    if (!report || !run) return;
    setMenuOpen(false);
    setBusy("csv");
    setError(null);
    try {
      const userName = user?.displayName?.trim() || user?.email?.trim() || "User";
      exportCrmReportCsv({
        reportName: report.report_name,
        userName,
        run: {
          ...run,
          columns,
          rows: exportRows,
          record_count: exportRows.length,
        },
      });
    } catch (err) {
      setError(formatApiError(err, "Failed to export CSV"));
    } finally {
      setBusy(null);
    }
  }

  function openSettings() {
    if (!report) return;
    setSettingsName(report.report_name);
    setSettingsFolder(report.folder_name ?? "");
    setSettingsDescription(report.description ?? "");
    setSettingsOpen(true);
  }

  async function saveSettings() {
    if (!report) return;
    setBusy("settings");
    setError(null);
    try {
      const updated = await updateSavedCrmReport(report.id, {
        report_name: settingsName.trim() || report.report_name,
        folder_name: settingsFolder.trim() || null,
        description: settingsDescription.trim() || null,
        version: report.version,
      });
      setReport(updated);
      setSettingsOpen(false);
    } catch (err) {
      setError(formatApiError(err, "Failed to save settings"));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!report) return;
    const ok = window.confirm(`Delete report “${report.report_name}”? This cannot be undone.`);
    if (!ok) return;
    setBusy("delete");
    setError(null);
    try {
      await deleteSavedCrmReport(report.id);
      router.push("/crm/reports");
    } catch (err) {
      setError(formatApiError(err, "Failed to delete report"));
      setBusy(null);
    }
  }

  const relativeLabel = formatRelativeUpdated(
    lastFetchedAt ?? run?.generated_at ?? report?.updated_at,
    new Date(nowTick),
  );

  return (
    <CrmPage>
      <PageHeader
        title={report?.report_name ?? (loading ? "Report" : "Report")}
        description={
          loading
            ? undefined
            : `Total Records : ${filteredRows.length.toLocaleString("en-IN")}${
                run && filteredRows.length !== run.record_count
                  ? ` (of ${run.record_count.toLocaleString("en-IN")} loaded)`
                  : ""
              }`
        }
        backHref="/crm/reports"
        backLabel="Reports"
        actions={
          report ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="cursor-pointer"
                onClick={() => setFilterOpen((v) => !v)}
              >
                <Filter className="size-3.5" />
                {filterOpen ? "Hide filters" : "Filters"}
              </Button>
              <Link
                href={`/crm/reports/${report.id}/edit`}
                className={cn(buttonVariants({ size: "sm" }), "cursor-pointer")}
              >
                <Pencil className="size-3.5" />
                Edit
              </Link>
              <Link
                href="/crm/reports"
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}
                title="Create report"
              >
                <Plus className="size-3.5" />
              </Link>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="cursor-pointer"
                onClick={openSettings}
                aria-label="Report settings"
              >
                <Settings2 className="size-3.5" />
              </Button>
              <RowActionsMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <RowActionsItem
                  onClick={() => {
                    if (busy) return;
                    void onClone();
                  }}
                >
                  {busy === "clone" ? "Cloning…" : "Clone"}
                </RowActionsItem>
                <RowActionsItem
                  onClick={() => {
                    if (busy) return;
                    void onExport();
                  }}
                >
                  {busy === "export" ? "Exporting…" : "Export to Excel"}
                </RowActionsItem>
                <RowActionsItem
                  onClick={() => {
                    if (busy) return;
                    onExportCsv();
                  }}
                >
                  {busy === "csv" ? "Exporting…" : "Export to CSV"}
                </RowActionsItem>
                <RowActionsItem
                  onClick={() => {
                    if (busy) return;
                    void onDelete();
                  }}
                >
                  {busy === "delete" ? "Deleting…" : "Delete"}
                </RowActionsItem>
              </RowActionsMenu>
            </div>
          ) : null
        }
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{relativeLabel}</span>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 font-medium text-foreground transition-colors duration-200 hover:bg-muted"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </button>
          <button
            type="button"
            className="cursor-pointer rounded-md px-1.5 py-1 font-medium text-primary transition-colors duration-200 hover:underline"
            onClick={() => {
              setShowDetails((v) => !v);
              setExpandedRows(new Set());
            }}
          >
            {showDetails ? "Hide Details" : "Show Details"}
          </button>
        </div>
        <div className="flex w-full flex-col gap-2 sm:max-w-md">
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search records…"
            aria-label="Search records"
            className="h-8"
          />
          {selectedRowIds.size > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {selectedRowIds.size.toLocaleString("en-IN")} selected
              </span>
              <button
                type="button"
                className="cursor-pointer text-primary transition-colors duration-200 hover:underline"
                onClick={clearSelection}
              >
                Clear
              </button>
              <span className="text-muted-foreground/50" aria-hidden>
                ·
              </span>
              <span>Export uses selected rows</span>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Drag column headers or row handles to reorder
              {persistingColumns ? " · saving column order…" : ""}.
            </p>
          )}
        </div>
      </div>

      <div className={cn("flex flex-col gap-4", filterOpen && "lg:flex-row")}>
        {filterOpen ? (
          <aside className="w-full shrink-0 lg:w-[300px]">
            <ReportFilterPanel
              columns={columns}
              drafts={filterDrafts}
              onChange={setFilterDrafts}
              onApply={applyFilters}
              onClear={clearFilters}
            />
          </aside>
        ) : null}

        <div className="min-w-0 flex-1">
          <CrmListPanel>
            <div className="erp-scroll overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className={CRM_TABLE_HEAD_ROW}>
                    <th className={cn(CRM_TABLE_HEAD_CELL, "w-10 px-2")}>
                      <input
                        type="checkbox"
                        className="size-3.5 cursor-pointer accent-primary"
                        checked={allPageSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = somePageSelected && !allPageSelected;
                        }}
                        onChange={toggleSelectAllPage}
                        aria-label="Select all rows on this page"
                        disabled={pageRowIds.length === 0}
                      />
                    </th>
                    <th className={cn(CRM_TABLE_HEAD_CELL, "w-8 px-1")} aria-label="Reorder" />
                    {columns.length === 0 ? (
                      <th className={CRM_TABLE_HEAD_CELL}>Results</th>
                    ) : (
                      columns.map((col) => {
                        const active = sortKey === col.key;
                        return (
                          <th
                            key={col.key}
                            className={CRM_TABLE_HEAD_CELL}
                            draggable
                            onDragStart={() => setDragColKey(col.key)}
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={() => onDropColumn(col.key)}
                            onDragEnd={() => setDragColKey(null)}
                          >
                            <div className="flex items-center gap-1">
                              <GripVertical
                                className="size-3.5 shrink-0 cursor-grab text-muted-foreground/70 active:cursor-grabbing"
                                aria-hidden
                              />
                              <button
                                type="button"
                                className="inline-flex cursor-pointer items-center gap-1 transition-colors duration-200 hover:text-foreground"
                                onClick={() => toggleSort(col.key)}
                              >
                                <span>{col.label}</span>
                                {active ? (
                                  sortDir === "asc" ? (
                                    <ArrowUp className="size-3.5" />
                                  ) : (
                                    <ArrowDown className="size-3.5" />
                                  )
                                ) : (
                                  <ArrowUpDown className="size-3.5 opacity-40" />
                                )}
                              </button>
                            </div>
                          </th>
                        );
                      })
                    )}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td
                        colSpan={Math.max(columns.length, 1) + 2}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        Loading report…
                      </td>
                    </tr>
                  ) : !run || filteredRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(columns.length, 1) + 2}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        No records found.
                      </td>
                    </tr>
                  ) : (
                    paged.pageRows.map((row, idx) => {
                      const absoluteIndex = (paged.page - 1) * pageSize + idx;
                      const rowId = reportRowId(row, absoluteIndex);
                      const href = report
                        ? reportRecordHref(report.primary_module, row)
                        : null;
                      const detailsOpen = showDetails || expandedRows.has(absoluteIndex);
                      return (
                        <FragmentRow
                          key={rowId}
                          columns={columns}
                          row={row}
                          rowId={rowId}
                          selected={selectedRowIds.has(rowId)}
                          onToggleSelected={() => toggleRowSelected(rowId)}
                          draggable
                          onDragStart={() => setDragRowId(rowId)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => onDropRow(rowId)}
                          onDragEnd={() => setDragRowId(null)}
                          moduleKey={report?.primary_module}
                          detailsOpen={detailsOpen}
                          href={href}
                          onToggleDetails={() => toggleRowDetails(absoluteIndex)}
                          showDetailsMode={showDetails}
                        />
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {run && !loading ? (
              <div className="flex flex-col gap-2 border-t border-border/60 px-4 py-2 text-[11px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                <p>
                  Showing {paged.from.toLocaleString("en-IN")}
                  {paged.to ? ` - ${paged.to.toLocaleString("en-IN")}` : ""} of{" "}
                  {filteredRows.length.toLocaleString("en-IN")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5">
                    <span>Rows</span>
                    <select
                      className="h-7 cursor-pointer rounded-md border border-border bg-background px-2 text-[11px]"
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value) as (typeof REPORT_PAGE_SIZES)[number]);
                        setPage(1);
                      }}
                    >
                      {REPORT_PAGE_SIZES.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border transition-colors duration-200 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={paged.page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="size-3.5" />
                  </button>
                  <span>
                    Page {paged.page} / {paged.pageCount}
                  </span>
                  <button
                    type="button"
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border transition-colors duration-200 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={paged.page >= paged.pageCount}
                    onClick={() => setPage((p) => p + 1)}
                    aria-label="Next page"
                  >
                    <ChevronRight className="size-3.5" />
                  </button>
                </div>
              </div>
            ) : null}
          </CrmListPanel>
        </div>
      </div>

      {settingsOpen && report ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-settings-title"
            className="w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-lg"
          >
            <h2 id="report-settings-title" className="text-sm font-semibold text-foreground">
              Report settings
            </h2>
            <div className="mt-3 space-y-3">
              <FinanceField label="Report name">
                <Input
                  value={settingsName}
                  onChange={(e) => setSettingsName(e.target.value)}
                  className="h-8"
                />
              </FinanceField>
              <FinanceField label="Folder">
                <Input
                  value={settingsFolder}
                  onChange={(e) => setSettingsFolder(e.target.value)}
                  placeholder="Optional folder name"
                  className="h-8"
                />
              </FinanceField>
              <FinanceField label="Description">
                <Input
                  value={settingsDescription}
                  onChange={(e) => setSettingsDescription(e.target.value)}
                  placeholder="Optional description"
                  className="h-8"
                />
              </FinanceField>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="cursor-pointer"
                onClick={() => setSettingsOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="cursor-pointer"
                disabled={busy === "settings"}
                onClick={() => void saveSettings()}
              >
                {busy === "settings" ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </CrmPage>
  );
}

function FragmentRow({
  columns,
  row,
  rowId,
  selected,
  onToggleSelected,
  draggable,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  moduleKey,
  detailsOpen,
  href,
  onToggleDetails,
  showDetailsMode,
}: {
  columns: { key: string; label: string }[];
  row: Record<string, unknown>;
  rowId: string;
  selected: boolean;
  onToggleSelected: () => void;
  draggable?: boolean;
  onDragStart?: () => void;
  onDragOver?: (e: DragEvent) => void;
  onDrop?: () => void;
  onDragEnd?: () => void;
  moduleKey?: string;
  detailsOpen: boolean;
  href: string | null;
  onToggleDetails: () => void;
  showDetailsMode: boolean;
}) {
  return (
    <>
      <tr
        className={cn(
          "border-b border-border/50 transition-colors duration-200 last:border-0 hover:bg-accent/30",
          selected && "bg-sky-50/80",
        )}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
        data-row-id={rowId}
      >
        <td className="px-2 py-2.5">
          <input
            type="checkbox"
            className="size-3.5 cursor-pointer accent-primary"
            checked={selected}
            onChange={onToggleSelected}
            aria-label="Select row"
            onClick={(e) => e.stopPropagation()}
          />
        </td>
        <td className="px-1 py-2.5">
          <span
            className="inline-flex cursor-grab text-muted-foreground/70 active:cursor-grabbing"
            title="Drag to reorder row"
            aria-hidden
          >
            <GripVertical className="size-3.5" />
          </span>
        </td>
        {columns.map((col, colIdx) => (
          <td
            key={col.key}
            className="max-w-[280px] truncate px-4 py-2.5 text-muted-foreground"
          >
            <div className="flex items-center gap-1.5">
              {colIdx === 0 && !showDetailsMode ? (
                <button
                  type="button"
                  className="shrink-0 cursor-pointer text-[10px] font-medium text-primary hover:underline"
                  onClick={onToggleDetails}
                >
                  {detailsOpen ? "Hide" : "Details"}
                </button>
              ) : null}
              <ReportStageAwareCell
                columnKey={col.key}
                value={row[col.key]}
                moduleKey={moduleKey}
              />
              {colIdx === 0 && href ? (
                <Link
                  href={href}
                  className="inline-flex shrink-0 cursor-pointer text-primary transition-colors duration-200 hover:text-primary/80"
                  title="Open record"
                >
                  <ExternalLink className="size-3.5" />
                </Link>
              ) : null}
            </div>
          </td>
        ))}
      </tr>
      {detailsOpen ? (
        <tr className="border-b border-border/50 bg-muted/20">
          <td colSpan={Math.max(columns.length, 1) + 2} className="px-4 py-3">
            <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {columns.map((col) => (
                <div key={`d-${col.key}`} className="min-w-0">
                  <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {col.label}
                  </dt>
                  <dd className="truncate text-xs text-foreground">
                    {formatReportCellValue(col.key, row[col.key])}
                  </dd>
                </div>
              ))}
            </dl>
            {href ? (
              <Link
                href={href}
                className="mt-2 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
              >
                Open record
                <ExternalLink className="size-3" />
              </Link>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
