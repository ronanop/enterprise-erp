"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useUserPermissions } from "@/hooks/use-user-permissions";
import { isAuthenticated } from "@/lib/auth";
import {
  approveReopenRequest,
  listPendingReopenRequests,
  rejectReopenRequest,
  type PendingReopenQueueItem,
} from "@/services/service-request-ticket-service";

const SEEN_KEY = "service.reopen_approval.seen_ids";
const POLL_MS = 25_000;

function readSeen(): Set<string> {
  try {
    const raw = sessionStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as string[];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function writeSeen(ids: Set<string>) {
  try {
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-80)));
  } catch {
    /* ignore quota */
  }
}

/**
 * NOC TL popup when a new closed-ticket reopen approval arrives.
 * Polls pending reopen queue; shows a modal for unseen requests.
 */
export function ServiceApprovalPopup() {
  const { profile, loading: profileLoading } = useUserPermissions();
  const canApprove = (profile?.permissions ?? []).includes("service.request:approve");

  const [queue, setQueue] = useState<PendingReopenQueueItem[]>([]);
  const [active, setActive] = useState<PendingReopenQueueItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [rejectMode, setRejectMode] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);

  useEffect(() => {
    seenRef.current = readSeen();
  }, []);

  const poll = useCallback(async () => {
    if (!isAuthenticated() || !canApprove || profileLoading) return;
    try {
      const rows = await listPendingReopenRequests();
      setQueue(rows);

      if (!primedRef.current) {
        // First load: mark current pending as seen so we don't spam old items.
        for (const row of rows) seenRef.current.add(row.id);
        writeSeen(seenRef.current);
        primedRef.current = true;
        return;
      }

      const fresh = rows.find((row) => !seenRef.current.has(row.id));
      if (fresh) {
        setActive((prev) => prev ?? fresh);
      }
    } catch {
      /* keep last known */
    }
  }, [canApprove, profileLoading]);

  useEffect(() => {
    if (!canApprove || profileLoading) return;
    void poll();
    const t = window.setInterval(() => void poll(), POLL_MS);
    return () => window.clearInterval(t);
  }, [canApprove, profileLoading, poll]);

  const dismiss = (id: string) => {
    seenRef.current.add(id);
    writeSeen(seenRef.current);
    setActive(null);
    setRejectMode(false);
    setRejectReason("");
    // Show next unseen if any
    const next = queue.find((row) => row.id !== id && !seenRef.current.has(row.id));
    if (next) setActive(next);
  };

  const onApprove = async () => {
    if (!active || busy) return;
    setBusy(true);
    try {
      await approveReopenRequest(active.id);
      dismiss(active.id);
      await poll();
    } finally {
      setBusy(false);
    }
  };

  const onReject = async () => {
    if (!active || busy || !rejectReason.trim()) return;
    setBusy(true);
    try {
      await rejectReopenRequest(active.id, rejectReason.trim());
      dismiss(active.id);
      await poll();
    } finally {
      setBusy(false);
    }
  };

  if (!canApprove || !active) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-4 sm:items-center">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="approval-popup-title"
        className="w-full max-w-md overflow-hidden rounded-xl border border-amber-200/80 bg-card shadow-xl"
      >
        <div className="border-b border-amber-200/60 bg-amber-50 px-4 py-3">
          <p className="text-[11px] font-semibold tracking-wide text-amber-900 uppercase">
            New approval needed
          </p>
          <h2 id="approval-popup-title" className="mt-0.5 text-base font-semibold text-foreground">
            Reopen request
          </h2>
        </div>

        <div className="space-y-3 px-4 py-4">
          <div>
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              Ticket number
            </p>
            <Link
              href={`/service/service-request-tickets/${active.request_id}`}
              className="font-mono text-xs font-semibold text-primary hover:underline"
            >
              {active.document_number ?? active.request_id.slice(0, 8)}
            </Link>
          </div>
          <div>
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              Ticket subject
            </p>
            <p className="text-sm font-medium">{active.subject ?? "Closed ticket"}</p>
          </div>
          <div>
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              Requested by
            </p>
            <p className="text-xs text-foreground">{active.requested_by_name || "Engineer"}</p>
          </div>
          <div>
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              Reopen reason
            </p>
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-foreground/90">
              {active.reason || "No reason provided."}
            </p>
          </div>

          {rejectMode ? (
            <textarea
              className="min-h-20 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
              placeholder="Rejection reason (required)"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              autoFocus
            />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-3">
          <Link
            href="/service/approvals"
            className="text-xs font-medium text-primary hover:underline"
            onClick={() => dismiss(active.id)}
          >
            Open Approvals
          </Link>
          <div className="flex gap-2">
            {!rejectMode ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => dismiss(active.id)}
                >
                  Later
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setRejectMode(true)}
                >
                  <X className="size-3.5" />
                  Reject
                </Button>
                <Button type="button" size="sm" disabled={busy} onClick={() => void onApprove()}>
                  <Check className="size-3.5" />
                  Approve
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setRejectMode(false);
                    setRejectReason("");
                  }}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !rejectReason.trim()}
                  onClick={() => void onReject()}
                >
                  Confirm reject
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
