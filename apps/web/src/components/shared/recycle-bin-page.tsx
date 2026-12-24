"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, RotateCcw, Trash2 } from "lucide-react";

import { ErrorBanner } from "@/components/shared/error-banner";
import { ListPanel, WorkspacePage } from "@/components/shared/workspace-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiClientError } from "@/services/api-client";
import {
  listRecycleBin,
  permanentDeleteRecycleBinItem,
  restoreRecycleBinItem,
  type RecycleBinItem,
} from "@/services/recycle-bin-service";

const CRM_TYPES = [
  { value: "", label: "All types" },
  { value: "lead", label: "Leads" },
  { value: "opportunity", label: "Opportunities" },
  { value: "quote", label: "Quotes" },
  { value: "ovf", label: "OVFs" },
  { value: "attachment", label: "Files" },
] as const;

const SCM_TYPES = [
  { value: "", label: "All types" },
  { value: "order", label: "Purchase orders" },
  { value: "attachment", label: "Files" },
] as const;

function entityLabel(type: string): string {
  const map: Record<string, string> = {
    lead: "Lead",
    opportunity: "Opportunity",
    quote: "Quote",
    ovf: "OVF",
    attachment: "File",
    order: "Purchase order",
  };
  return map[type] ?? type;
}

function formatDeletedAt(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

type Props = {
  module: "crm" | "procurement";
  title?: string;
};

export function RecycleBinPage({ module, title = "Recycle Bin" }: Props) {
  const router = useRouter();
  const typeOptions = module === "crm" ? CRM_TYPES : SCM_TYPES;
  const listHref = module === "crm" ? "/crm/recycle-bin" : "/procurement/recycle-bin";
  const [rows, setRows] = useState<RecycleBinItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [entityType, setEntityType] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listRecycleBin(module, {
        entityType: entityType || undefined,
        limit: 200,
      });
      setRows(data.items);
      setRetentionDays(data.retention_days || 30);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load recycle bin");
    } finally {
      setLoading(false);
    }
  }, [module, entityType]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      (row) =>
        row.display_name.toLowerCase().includes(needle) ||
        row.entity_type.toLowerCase().includes(needle),
    );
  }, [rows, query]);

  const emptyHint = useMemo(
    () =>
      module === "crm"
        ? `CRM users can delete records into this bin. Only CRM admins can restore. Items stay for ${retentionDays} days, then leave the bin automatically.`
        : `Deleted items stay here for ${retentionDays} days. Only procurement admins can restore. After that they leave the bin automatically.`,
    [module, retentionDays],
  );

  async function onRestore(row: RecycleBinItem) {
    if (busyId) return;
    setBusyId(row.id);
    setError(null);
    try {
      await restoreRecycleBinItem(module, row.entity_type, row.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Restore failed");
    } finally {
      setBusyId(null);
    }
  }

  function itemHref(row: RecycleBinItem): string {
    return `${listHref}/${encodeURIComponent(row.entity_type)}/${encodeURIComponent(row.id)}`;
  }

  function onOpen(row: RecycleBinItem) {
    if (busyId) return;
    router.push(itemHref(row));
  }

  async function onPermanentDelete(row: RecycleBinItem) {
    if (busyId) return;
    const ok = window.confirm(
      `Permanently remove "${row.display_name}" from the recycle bin? This cannot be undone.`,
    );
    if (!ok) return;
    setBusyId(row.id);
    setError(null);
    try {
      await permanentDeleteRecycleBinItem(module, row.entity_type, row.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Delete failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <WorkspacePage>
      <PageHeader
        title={title}
        description={emptyHint}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={`mr-1.5 size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        }
      />

      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <ListPanel>
        <div className="flex flex-wrap items-end gap-3 border-b border-border/70 px-3 py-3">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">Type</span>
            <select
              className="flex h-9 w-44 cursor-pointer rounded-md border border-input bg-background px-2 text-sm transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
            >
              {typeOptions.map((opt) => (
                <option key={opt.value || "all"} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-[12rem] flex-1 space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">Search</span>
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name or code"
              className="h-9"
            />
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-border/70 bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2.5 font-semibold">Name</th>
                <th className="px-3 py-2.5 font-semibold">Type</th>
                <th className="px-3 py-2.5 font-semibold">Deleted</th>
                <th className="px-3 py-2.5 font-semibold">Days left</th>
                <th className="px-3 py-2.5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                    Loading recycle bin…
                  </td>
                </tr>
              ) : null}
              {!loading && visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-10 text-center text-muted-foreground">
                    <Trash2 className="mx-auto mb-2 size-8 opacity-40" />
                    Recycle bin is empty
                  </td>
                </tr>
              ) : null}
              {visibleRows.map((row) => {
                const busy = busyId === row.id;
                return (
                  <tr
                    key={`${row.entity_type}-${row.id}`}
                    className="cursor-pointer border-b border-border/50 transition-colors duration-200 hover:bg-muted/30"
                    onClick={() => void onOpen(row)}
                  >
                    <td className="px-3 py-2.5 font-medium text-foreground">
                      <Link
                        href={itemHref(row)}
                        className="cursor-pointer font-medium text-primary transition-colors duration-200 hover:underline"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {row.display_name}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {entityLabel(row.entity_type)}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      {formatDeletedAt(row.deleted_at)}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      {row.days_remaining}
                    </td>
                    <td
                      className="px-3 py-2.5"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="cursor-pointer transition-colors duration-200"
                          disabled={busy || row.days_remaining <= 0}
                          onClick={() => void onRestore(row)}
                        >
                          <RotateCcw className="mr-1.5 size-3.5" />
                          Restore
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          className="cursor-pointer transition-colors duration-200"
                          disabled={busy}
                          onClick={() => void onPermanentDelete(row)}
                        >
                          <Trash2 className="mr-1.5 size-3.5" />
                          Delete
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </ListPanel>
    </WorkspacePage>
  );
}
