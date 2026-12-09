"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, RefreshCw, X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { useUserPermissions } from "@/hooks/use-user-permissions";
import {
  ApiClientError,
  approveReopenRequest,
  listPendingReopenRequests,
  rejectReopenRequest,
  type PendingReopenQueueItem,
} from "@/services/service-request-ticket-service";

function formatWhen(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ServiceApprovalsPage() {
  const { profile, loading: profileLoading } = useUserPermissions();
  const canApprove = (profile?.permissions ?? []).includes("service.request:approve");

  const [rows, setRows] = useState<PendingReopenQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const load = useCallback(async () => {
    if (profileLoading) return;
    if (!canApprove) {
      setRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setRows(await listPendingReopenRequests());
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load approvals");
    } finally {
      setLoading(false);
    }
  }, [canApprove, profileLoading]);

  useEffect(() => {
    void load();
  }, [load]);

  const onApprove = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await approveReopenRequest(id);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to approve");
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async () => {
    if (!rejectId || !rejectReason.trim()) return;
    setBusyId(rejectId);
    setError(null);
    try {
      await rejectReopenRequest(rejectId, rejectReason.trim());
      setRejectId(null);
      setRejectReason("");
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to reject");
    } finally {
      setBusyId(null);
    }
  };

  if (!profileLoading && !canApprove) {
    return (
      <div className="space-y-4">
        <PageHeader title="Approvals" description="NOC TL reopen approvals" />
        <div className="rounded-lg border border-amber-200/80 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          You need NOC TL / manager approve permission to review reopen requests.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Approvals"
        actions={
          <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
        <div className="border-b border-border/60 bg-muted/25 px-4 py-3">
          <p className="text-sm font-semibold">
            Pending reopen requests
            <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium tabular-nums text-amber-800">
              {rows.length}
            </span>
          </p>
        </div>

        {loading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-lg bg-muted/60" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            No pending reopen approvals.
          </div>
        ) : (
          <ul className="divide-y divide-border/60">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                        Ticket number
                      </p>
                      <Link
                        href={`/service/service-request-tickets/${row.request_id}`}
                        className="font-mono text-xs font-semibold text-primary hover:underline"
                      >
                        {row.document_number ?? row.request_id.slice(0, 8)}
                      </Link>
                    </div>
                    <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                      Status: Reopen pending
                    </span>
                  </div>

                  <div>
                    <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      Ticket subject
                    </p>
                    <p className="truncate text-sm font-medium text-foreground">{row.subject ?? "—"}</p>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                        Requested by
                      </p>
                      <p className="text-xs text-foreground">{row.requested_by_name || "Engineer"}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                        Requested at
                      </p>
                      <p className="text-xs text-foreground">{formatWhen(row.requested_at)}</p>
                    </div>
                  </div>

                  <div>
                    <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                      Reopen reason
                    </p>
                    <p className="rounded-lg bg-muted/40 px-3 py-2 text-sm text-foreground/90">
                      {row.reason || "No reason provided."}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyId === row.id}
                    onClick={() => void onApprove(row.id)}
                  >
                    <Check className="size-3.5" />
                    Approve
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busyId === row.id}
                    onClick={() => {
                      setRejectId(row.id);
                      setRejectReason("");
                    }}
                  >
                    <X className="size-3.5" />
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {rejectId ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-approval-title"
            className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-lg"
          >
            <h2 id="reject-approval-title" className="text-base font-semibold">
              Reject reopen request
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Provide a reason. The ticket stays closed.
            </p>
            <textarea
              className="mt-3 min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Rejection reason"
              autoFocus
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRejectId(null);
                  setRejectReason("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!rejectReason.trim() || busyId === rejectId}
                onClick={() => void onReject()}
              >
                Reject
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
