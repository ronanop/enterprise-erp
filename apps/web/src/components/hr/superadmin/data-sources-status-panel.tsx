"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Cloud,
  Database,
  Fingerprint,
  HardDrive,
  RefreshCw,
  Server,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  loadDataSourcesStatus,
  pullBiometricBridgeNow,
  pullEssIntegrationNow,
  type HrDataSourceCard,
  type HrDataSourcesStatus,
} from "@/services/hr-superadmin-service";
import { toast } from "@/components/hr/setup/setup-toast";

const ICONS: Record<string, LucideIcon> = {
  api: Server,
  database: Database,
  redis: Activity,
  storage: HardDrive,
  queue: Workflow,
  ess: Cloud,
  biometric_bridge: Fingerprint,
};

function statusTone(status: string): string {
  const s = status.toLowerCase();
  if (s === "ok") return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (s === "disabled") return "border-border bg-muted/40 text-muted-foreground";
  if (s === "degraded") return "border-amber-200 bg-amber-50 text-amber-900";
  return "border-red-200 bg-red-50 text-red-800";
}

function statusDot(status: string): string {
  const s = status.toLowerCase();
  if (s === "ok") return "bg-emerald-500";
  if (s === "disabled") return "bg-muted-foreground/40";
  if (s === "degraded") return "bg-amber-500";
  return "bg-red-500";
}

function formatCheckedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "—";
  return d.toLocaleString();
}

function SourceCard({ card }: { card: HrDataSourceCard }) {
  const Icon = ICONS[card.id] || Server;
  return (
    <div className="flex min-h-[5.5rem] flex-col justify-between rounded-xl border border-border/70 bg-card p-3 shadow-sm transition-colors duration-200">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
            <Icon className="size-3.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold tracking-tight">{card.label}</p>
            <p className="truncate font-mono text-[10px] text-muted-foreground" title={card.target}>
              {card.target || "—"}
            </p>
          </div>
        </div>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium capitalize",
            statusTone(card.status),
          )}
        >
          <span className={cn("size-1.5 rounded-full", statusDot(card.status))} aria-hidden />
          {card.status}
        </span>
      </div>
      <p className="mt-2 line-clamp-2 text-[11px] leading-snug text-muted-foreground" title={card.detail}>
        {card.detail || "—"}
      </p>
    </div>
  );
}

export function DataSourcesStatusPanel() {
  const [data, setData] = useState<HrDataSourcesStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pullingEss, setPullingEss] = useState(false);
  const [pullingBridge, setPullingBridge] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await loadDataSourcesStatus());
    } catch (err) {
      toast(formatApiError(err, "Couldn't load data sources status."), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function onPullEss() {
    setPullingEss(true);
    try {
      const summary = await pullEssIntegrationNow(true);
      const status = String(summary.status ?? "ok");
      const errors = Array.isArray(summary.errors) ? summary.errors : [];
      if (errors.length) {
        toast(`ESS pull ${status}: ${errors.length} issue(s)`, "error");
      } else {
        toast(`ESS pull ${status}`, "success");
      }
      await reload();
    } catch (err) {
      toast(formatApiError(err, "ESS pull failed. Try again."), "error");
    } finally {
      setPullingEss(false);
    }
  }

  async function onPullBridge() {
    setPullingBridge(true);
    try {
      const summary = await pullBiometricBridgeNow(true);
      const status = String(summary.status ?? "ok");
      const created = Number(summary.created ?? 0);
      const existing = Number(summary.existing ?? 0);
      const unmatched = Number(summary.unmatched ?? 0);
      const errors = Array.isArray(summary.errors) ? summary.errors : [];
      if (status === "error" || errors.length) {
        toast(`Biometric bridge pull ${status}: ${errors.length || 1} issue(s)`, "error");
      } else {
        toast(
          `Biometric bridge ${status} · +${created} new · ${existing} known · ${unmatched} unmatched`,
          "success",
        );
      }
      await reload();
    } catch (err) {
      toast(formatApiError(err, "Biometric bridge pull failed. Try again."), "error");
    } finally {
      setPullingBridge(false);
    }
  }

  const ess = data?.ess;
  const bridge = data?.biometric_bridge;
  const essCursorLines = ess
    ? Object.entries(ess.cursors || {}).map(([k, v]) => `${k}: ${v || "—"}`)
    : [];
  const bridgeCursorLines = bridge
    ? Object.entries(bridge.cursors || {}).map(([k, v]) => `${k}: ${v || "—"}`)
    : [];
  const busy = loading || pullingEss || pullingBridge;

  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight">Data sources</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Live connectivity for API, database, cache, storage, queue, ESS, and biometric bridge.
            {data?.checked_at ? (
              <>
                {" "}
                Checked{" "}
                <span className="tabular-nums">{formatCheckedAt(data.checked_at)}</span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            disabled={busy}
            onClick={() => void reload()}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
            Refresh
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            disabled={busy || !ess?.can_pull}
            title={
              ess?.can_pull
                ? "Pull attendance and leave from remote ESS now"
                : "ESS integration disabled or not configured"
            }
            onClick={() => void onPullEss()}
          >
            <Cloud className={cn("size-3.5", pullingEss && "animate-pulse")} />
            {pullingEss ? "Pulling ESS…" : "Pull ESS now"}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-8 cursor-pointer transition-colors duration-200"
            disabled={busy || !bridge?.can_pull}
            title={
              bridge?.can_pull
                ? "Pull punches from biometric bridge into attendance"
                : "Biometric bridge disabled or not configured"
            }
            onClick={() => void onPullBridge()}
          >
            <Fingerprint className={cn("size-3.5", pullingBridge && "animate-pulse")} />
            {pullingBridge ? "Pulling punches…" : "Pull punches now"}
          </Button>
        </div>
      </div>

      {loading && !data ? (
        <div className="mt-3 grid grid-cols-2 gap-2.5 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className="h-[5.5rem] animate-pulse rounded-xl border border-border/60 bg-muted/40"
            />
          ))}
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2.5 xl:grid-cols-3 2xl:grid-cols-4">
          {(data?.sources ?? []).map((card) => (
            <SourceCard key={card.id} card={card} />
          ))}
        </div>
      )}

      {ess ? (
        <div className="mt-3 rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-foreground">ESS sync</span>
            <span>
              Host · <span className="font-mono tabular-nums">{ess.host || "—"}</span>
            </span>
            <span>
              Interval ·{" "}
              <span className="tabular-nums">
                {ess.interval_seconds != null ? `${ess.interval_seconds}s` : "—"}
              </span>
            </span>
            {ess.resources.length ? (
              <span>Resources · {ess.resources.join(", ")}</span>
            ) : null}
          </div>
          {essCursorLines.length ? (
            <p className="mt-1 font-mono text-[10px] tabular-nums">
              Cursors · {essCursorLines.join(" · ")}
            </p>
          ) : null}
          {ess.error ? (
            <p className="mt-1 line-clamp-2 text-red-700" title={ess.error}>
              {ess.error}
            </p>
          ) : null}
        </div>
      ) : null}

      {bridge ? (
        <div className="mt-2 rounded-xl border border-border/60 bg-muted/20 px-3 py-2.5 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-foreground">Biometric bridge</span>
            <span>
              Host · <span className="font-mono tabular-nums">{bridge.host || "—"}</span>
            </span>
            <span>
              Interval ·{" "}
              <span className="tabular-nums">
                {bridge.interval_seconds != null ? `${bridge.interval_seconds}s` : "—"}
              </span>
            </span>
            {bridge.live_path ? (
              <span className="font-mono text-[10px]">Path · {bridge.live_path}</span>
            ) : null}
            {bridge.live_items != null ? (
              <span>
                Live punches · <span className="tabular-nums">{bridge.live_items}</span>
              </span>
            ) : null}
          </div>
          {bridgeCursorLines.length ? (
            <p className="mt-1 font-mono text-[10px] tabular-nums">
              Cursors · {bridgeCursorLines.join(" · ")}
            </p>
          ) : null}
          {bridge.error ? (
            <p className="mt-1 line-clamp-2 text-red-700" title={bridge.error}>
              {bridge.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
