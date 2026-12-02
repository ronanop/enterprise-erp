"use client";

import { useCallback, useEffect, useState } from "react";
import { Laptop, RefreshCw, Search, DownloadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HrEmptyState } from "@/components/hr/hr-primitives";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  loadAssetDataAssets,
  loadAssetDataStatus,
  syncAssetData,
  type HrAssetDataItem,
  type HrAssetDataStatus,
} from "@/services/hr-superadmin-service";
import { toast } from "@/components/hr/setup/setup-toast";

const PAGE_SIZE = 50;

function statusTone(status: string): string {
  const s = status.toLowerCase();
  if (s === "ok") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (s === "not_configured" || s === "never_synced")
    return "border-amber-200 bg-amber-50 text-amber-900";
  if (s === "running") return "border-border bg-muted/40 text-muted-foreground";
  return "border-red-200 bg-red-50 text-red-800";
}

function statusDot(status: string): string {
  const s = status.toLowerCase();
  if (s === "ok") return "bg-emerald-500";
  if (s === "not_configured" || s === "never_synced") return "bg-amber-500";
  if (s === "running") return "bg-muted-foreground/40";
  return "bg-red-500";
}

function statusLabel(status: string): string {
  const s = status.toLowerCase();
  if (s === "not_configured") return "Not configured";
  if (s === "never_synced") return "Never synced";
  return s;
}

function formatWhen(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function AssetRow({ item }: { item: HrAssetDataItem }) {
  return (
    <tr className="border-b border-border/50 transition-colors duration-150 last:border-0 hover:bg-muted/30">
      <td className="px-3 py-2 font-mono text-[11px] font-medium whitespace-nowrap">
        {item.employee_code}
      </td>
      <td className="px-3 py-2 text-xs font-medium">{item.asset_name}</td>
      <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap">
        {item.serial_number || "—"}
      </td>
      <td className="px-3 py-2 text-[11px] text-muted-foreground">{item.configuration || "—"}</td>
      <td className="px-3 py-2 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
        {formatWhen(item.last_seen_at)}
      </td>
    </tr>
  );
}

export function AssetDataPanel() {
  const [status, setStatus] = useState<HrAssetDataStatus | null>(null);
  const [rows, setRows] = useState<HrAssetDataItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [employeeCode, setEmployeeCode] = useState("");
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState({ employee_code: "", search: "" });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const reloadStatus = useCallback(async () => {
    try {
      setStatus(await loadAssetDataStatus());
    } catch (err) {
      toast(formatApiError(err, "Couldn't load asset data status."), "error");
    }
  }, []);

  const reloadAssets = useCallback(
    async (p: number, filters: { employee_code: string; search: string }) => {
      setLoading(true);
      try {
        const data = await loadAssetDataAssets({
          employee_code: filters.employee_code || undefined,
          search: filters.search || undefined,
          page: p,
          page_size: PAGE_SIZE,
        });
        setRows(data.rows);
        setTotal(data.total);
        setPage(data.page);
      } catch (err) {
        toast(formatApiError(err, "Couldn't load assets."), "error");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void reloadStatus();
    void reloadAssets(1, { employee_code: "", search: "" });
  }, [reloadAssets, reloadStatus]);

  async function onSync() {
    setSyncing(true);
    try {
      const run = await syncAssetData();
      toast(
        `Sync complete: ${run.fetched_count} fetched · ${run.created_count} new · ${run.updated_count} updated · ${run.removed_count} removed`,
        "success",
      );
      await reloadStatus();
      await reloadAssets(1, applied);
    } catch (err) {
      toast(formatApiError(err, "Asset sync failed."), "error");
      await reloadStatus();
    } finally {
      setSyncing(false);
    }
  }

  function onApply() {
    const filters = { employee_code: employeeCode.trim(), search: search.trim() };
    setApplied(filters);
    void reloadAssets(1, filters);
  }

  function onClear() {
    setEmployeeCode("");
    setSearch("");
    const filters = { employee_code: "", search: "" };
    setApplied(filters);
    void reloadAssets(1, filters);
  }

  const lastRun = status?.last_run;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Laptop className="size-4 text-muted-foreground" aria-hidden />
            Asset Data
            {status ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium capitalize",
                  statusTone(status.status),
                )}
              >
                <span className={cn("size-1.5 rounded-full", statusDot(status.status))} aria-hidden />
                {statusLabel(status.status)}
              </span>
            ) : null}
          </h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Asset assignments fetched from the external Asset API and stored locally. Search by
            employee code to see what is issued to an employee.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            disabled={loading || syncing}
            onClick={() => {
              void reloadStatus();
              void reloadAssets(page, applied);
            }}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            disabled={loading || syncing || !status?.configured}
            title={
              status?.configured
                ? "Fetch the latest assets from the Asset API now"
                : "Set ASSET_API_BASE_URL / ASSET_API_KEY in .env first"
            }
            onClick={() => void onSync()}
          >
            <DownloadCloud className={cn("size-3.5", syncing && "animate-pulse")} />
            {syncing ? "Syncing…" : "Sync now"}
          </Button>
        </div>
      </div>

      <div className="mt-3 rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Source ·{" "}
            <span className="font-mono tabular-nums">{status?.source_host || "—"}</span>
            {status?.asset_path ? <span className="font-mono"> {status.asset_path}</span> : null}
          </span>
          <span>
            Assets · <span className="font-medium text-foreground tabular-nums">{status?.total_assets ?? 0}</span>
          </span>
          <span>
            Employees covered ·{" "}
            <span className="font-medium text-foreground tabular-nums">
              {status?.employees_covered ?? 0}
            </span>
          </span>
          <span>
            Last sync ·{" "}
            <span className="tabular-nums">
              {lastRun ? `${statusLabel(lastRun.status)} · ${formatWhen(lastRun.finished_at || lastRun.started_at)}` : "never"}
            </span>
          </span>
          {lastRun && lastRun.status === "success" ? (
            <span className="tabular-nums">
              Fetched {lastRun.fetched_count} · New {lastRun.created_count} · Updated{" "}
              {lastRun.updated_count} · Removed {lastRun.removed_count}
            </span>
          ) : null}
        </div>
        {status && !status.configured ? (
          <p className="mt-1 text-amber-800">
            Asset API not configured — set <span className="font-mono">ASSET_API_BASE_URL</span> and{" "}
            <span className="font-mono">ASSET_API_KEY</span> in the API .env and restart the API,
            then press Sync now.
          </p>
        ) : null}
        {lastRun?.error ? (
          <p className="mt-1 line-clamp-2 text-red-700" title={lastRun.error}>
            {lastRun.error}
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          value={employeeCode}
          onChange={(e) => setEmployeeCode(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onApply()}
          placeholder="Employee code (e.g. CDPL2014)"
          className="h-8 font-mono text-xs sm:w-56"
        />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onApply()}
          placeholder="Search asset / serial / config…"
          className="h-8 text-xs sm:flex-1"
        />
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            onClick={onApply}
          >
            <Search className="size-3.5" />
            Search
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            onClick={onClear}
          >
            Clear
          </Button>
        </div>
      </div>

      <div className="mt-3 overflow-hidden rounded-xl border border-border/70">
        {loading && rows.length === 0 ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-8 animate-pulse rounded-lg bg-muted/40" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="p-4">
            <HrEmptyState
              title={total === 0 && !applied.employee_code && !applied.search ? "No asset data yet" : "No assets found"}
              description={
                status?.configured
                  ? "Press Sync now to fetch assets, or change the search filters."
                  : "Configure the Asset API in .env, then press Sync now."
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-left">
                  <th className="px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Employee Code
                  </th>
                  <th className="px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Asset
                  </th>
                  <th className="px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Serial Number
                  </th>
                  <th className="px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Configuration
                  </th>
                  <th className="px-3 py-2 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    Last Seen
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => (
                  <AssetRow key={item.id} item={item} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {total > 0 ? (
        <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="tabular-nums">
            {total} asset(s) · Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 cursor-pointer transition-colors duration-200"
              disabled={page <= 1 || loading}
              onClick={() => void reloadAssets(page - 1, applied)}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 cursor-pointer transition-colors duration-200"
              disabled={page >= totalPages || loading}
              onClick={() => void reloadAssets(page + 1, applied)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
