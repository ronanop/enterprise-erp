"use client";

import { useEffect, useMemo, useState } from "react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  connectPurchaseOrderToOvf,
  listScmQueue,
  type ProcOrder,
  type ScmQueueItem,
} from "@/services/procurement-service";

export function purchaseOrderNeedsOvfConnect(row: {
  ovf_no?: string | null;
  status?: string | null;
  source_document_type?: string | null;
  source_document_id?: string | null;
}): boolean {
  if ((row.ovf_no || "").trim()) return false;
  if ((row.status || "").toLowerCase() === "cancelled") return false;
  const doc = (row.source_document_type || "").toLowerCase();
  if (doc === "ovf" && row.source_document_id) return false;
  return true;
}

/** Issued POs only — not draft, not sitting in Accept PO / Management approval. */
export function purchaseOrderEligibleToConnectFromItemPlan(row: {
  ovf_no?: string | null;
  status?: string | null;
  source_document_type?: string | null;
  source_document_id?: string | null;
  scm_approval_stage?: string | null;
}): boolean {
  if (!purchaseOrderNeedsOvfConnect(row)) return false;
  const status = (row.status || "").trim().toLowerCase();
  const stage = (row.scm_approval_stage || "").trim().toLowerCase();
  if (stage === "accept_po" || stage === "management") return false;
  if (status === "draft" || status === "submitted") return false;
  if (status === "cancelled" || status === "canceled") return false;
  return true;
}

type Props = {
  open: boolean;
  order: ProcOrder | null;
  onClose: () => void;
  onConnected: (order: ProcOrder) => void;
};

export function ConnectPoOvfDialog({ open, order, onClose, onConnected }: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<ScmQueueItem[]>([]);
  const [selectedOvfId, setSelectedOvfId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedOvfId(null);
    setError(null);
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const queue = await listScmQueue({ force: true });
        if (cancelled) return;
        const sorted = [...queue].sort((a, b) =>
          (a.ovf_no || "").localeCompare(b.ovf_no || "", undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        );
        setRows(sorted);
      } catch (err) {
        if (!cancelled) {
          setRows([]);
          setError(formatApiError(err, "Could not load SCM queue OVFs"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, order?.id]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return rows;
    return rows.filter((row) => {
      const hay = [
        row.ovf_no,
        row.customer_name,
        row.account_name,
        row.quote_name,
        row.project_title,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return tokens.every((token) => hay.includes(token));
    });
  }, [query, rows]);

  const poLabel =
    order?.company_po_number?.trim() || order?.document_number?.trim() || "this PO";

  return (
    <ConfirmDialog
      open={open}
      title={`Connect ${poLabel} to an OVF`}
      description="Choose an OVF from the SCM queue. This existing PO will be treated as that OVF's purchase order."
      confirmLabel="Connect"
      cancelLabel="Cancel"
      busy={saving || loading}
      confirmDisabled={saving || loading || !selectedOvfId}
      contentClassName="max-w-lg"
      onCancel={() => {
        if (saving) return;
        onClose();
      }}
      onConfirm={() => {
        if (!order || !selectedOvfId || saving) return;
        setSaving(true);
        setError(null);
        void (async () => {
          try {
            const updated = await connectPurchaseOrderToOvf(order.id, selectedOvfId);
            onConnected(updated);
            onClose();
          } catch (err) {
            setError(formatApiError(err, "Could not connect this PO to the OVF"));
          } finally {
            setSaving(false);
          }
        })();
      }}
    >
      <div className="space-y-3">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search OVF number or customer…"
          className="h-9 cursor-text transition-colors duration-200"
          aria-label="Search SCM queue OVFs"
        />
        <div className="erp-scroll max-h-64 overflow-y-auto rounded-lg border border-border/80">
          {loading ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Loading SCM queue…
            </p>
          ) : filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              No OVFs in the SCM queue match this search.
            </p>
          ) : (
            <ul className="divide-y divide-border/70">
              {filtered.map((row) => {
                const selected = selectedOvfId === row.ovf_id;
                const customer =
                  row.customer_name?.trim() || row.account_name?.trim() || "—";
                return (
                  <li key={row.ovf_id}>
                    <button
                      type="button"
                      className={cn(
                        "flex w-full cursor-pointer items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors duration-200",
                        selected ? "bg-accent/70" : "hover:bg-muted/50",
                      )}
                      onClick={() => setSelectedOvfId(row.ovf_id)}
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold tabular-nums text-foreground">
                          {row.ovf_no || "OVF"}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {customer}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "mt-1 size-3.5 shrink-0 rounded-full border transition-colors duration-200",
                          selected
                            ? "border-primary bg-primary"
                            : "border-border bg-background",
                        )}
                        aria-hidden
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </ConfirmDialog>
  );
}
