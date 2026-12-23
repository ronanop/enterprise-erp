"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  downloadInvoiceJobSplitDoc,
  getInvoiceGenerationTask,
  type ProcGrnDocSplit,
  type ProcInvoiceGenerationTask,
} from "@/services/procurement-service";
import type { PendingGrnChallan } from "@/utils/grn-challan-pending";

function formatQty(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/\.?0+$/, "");
}

function splitDocNames(split: ProcGrnDocSplit, kind: "invoice" | "dc" | "billing"): string[] {
  if (kind === "billing") return (split.billing_file_names || []).filter(Boolean);
  const many = kind === "invoice" ? split.invoice_file_names : split.dc_file_names;
  if (many && many.length > 0) return many.filter(Boolean);
  const one = kind === "invoice" ? split.invoice_file_name : split.dc_file_name;
  return one ? [one] : [];
}

function isSplitFilled(split: ProcGrnDocSplit): boolean {
  return Boolean(
    (split.billing_invoice_number || "").trim() || (split.billing_file_names || []).length > 0,
  );
}

type Props = {
  open: boolean;
  row: PendingGrnChallan | null;
  taskId?: string;
  splits?: ProcGrnDocSplit[];
  onClose: () => void;
};

export function BillingInvoiceSplitsDialog({ open, row, taskId, splits, onClose }: Props) {
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [task, setTask] = useState<ProcInvoiceGenerationTask | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) {
      setTask(null);
      setError(null);
      setLoading(false);
      return;
    }
    const id = (taskId || "").trim();
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getInvoiceGenerationTask(id)
      .then((found) => {
        if (!cancelled) setTask(found);
      })
      .catch((err) => {
        if (!cancelled) setError(formatApiError(err, "Could not refresh invoice splits"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, taskId]);

  const rows = useMemo(() => {
    const live = task?.document_splits || [];
    if (live.length > 0) return live;
    return splits || [];
  }, [task, splits]);

  const filledQty = rows.filter(isSplitFilled).reduce((sum, split) => sum + Number(split.quantity || 0), 0);
  const totalQty = rows.reduce((sum, split) => sum + Number(split.quantity || 0), 0);
  const filledCount = rows.filter(isSplitFilled).length;
  const remainingCount = rows.length - filledCount;

  if (!open || !mounted || !row) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200 motion-reduce:animate-none"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="billing-splits-dialog-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="min-w-0">
            <h2
              id="billing-splits-dialog-title"
              className="text-sm font-semibold tracking-tight text-foreground"
            >
              Invoice by quantity
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {[
                row.customerName,
                row.purchaseOrderNumber,
                row.vendorName,
                row.grnNumber && row.grnNumber !== "-" ? row.grnNumber : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 cursor-pointer transition-colors duration-200"
            aria-label="Close"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="grid gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 sm:grid-cols-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Qty invoiced
              </p>
              <p className="text-sm font-medium tabular-nums text-foreground">
                {formatQty(filledQty)} / {formatQty(totalQty || Number(task?.suggested_quantity) || 0)}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Splits filled
              </p>
              <p className="text-sm font-medium tabular-nums text-foreground">
                {filledCount} / {rows.length || 0}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Still to fill
              </p>
              <p className="text-sm font-medium tabular-nums text-foreground">
                {remainingCount}
              </p>
            </div>
          </div>

          {loading && rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Loading quantity splits…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No GRN quantity splits on this billing row yet. After GRN splits and Accounts fill My
              Jobs, each quantity will show its invoice number and file here.
            </p>
          ) : (
            <ul className="space-y-2">
              {rows.map((split) => {
                const filled = isSplitFilled(split);
                const vendorFiles = splitDocNames(split, "invoice");
                const dcFiles = splitDocNames(split, "dc");
                const billingFiles = splitDocNames(split, "billing");
                const jobId = (task?.id || taskId || "").trim();
                return (
                  <li
                    key={split.id}
                    className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">
                          {split.product_name || "Item"}
                        </p>
                        <p className="text-xs tabular-nums text-muted-foreground">
                          Qty {formatQty(split.quantity)}
                        </p>
                      </div>
                      <span
                        className={
                          filled
                            ? "rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800"
                            : "rounded-md bg-amber-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800"
                        }
                      >
                        {filled ? "Invoice filled" : "Invoice pending"}
                      </span>
                    </div>
                    <dl className="grid gap-2 text-xs sm:grid-cols-2">
                      <div>
                        <dt className="font-medium uppercase tracking-wide text-muted-foreground">
                          Vendor invoice
                        </dt>
                        <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                          {split.invoice_number?.trim() || "—"}
                        </dd>
                        {split.dc_number ? (
                          <dd className="text-muted-foreground">DC {split.dc_number}</dd>
                        ) : null}
                      </div>
                      <div>
                        <dt className="font-medium uppercase tracking-wide text-muted-foreground">
                          Billing invoice
                        </dt>
                        <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                          {split.billing_invoice_number?.trim() || "—"}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                      {jobId
                        ? [
                            ...vendorFiles.map((name, index) => ({
                              kind: "invoice" as const,
                              name,
                              index,
                              label: vendorFiles.length > 1 ? `Vendor file ${index + 1}` : "Vendor file",
                            })),
                            ...dcFiles.map((name, index) => ({
                              kind: "dc" as const,
                              name,
                              index,
                              label: dcFiles.length > 1 ? `DC file ${index + 1}` : "DC file",
                            })),
                            ...billingFiles.map((name, index) => ({
                              kind: "billing" as const,
                              name,
                              index,
                              label:
                                billingFiles.length > 1
                                  ? `Billing file ${index + 1}`
                                  : "Billing file",
                            })),
                          ].map((file) => (
                            <button
                              key={`${split.id}-${file.kind}-${file.index}`}
                              type="button"
                              className="cursor-pointer text-[11px] text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                              title={file.name}
                              onClick={() =>
                                void downloadInvoiceJobSplitDoc(
                                  jobId,
                                  split.id,
                                  file.kind,
                                  file.name || file.kind,
                                  file.index,
                                )
                              }
                            >
                              {file.label}
                            </button>
                          ))
                        : null}
                      {vendorFiles.length + dcFiles.length + billingFiles.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">No files attached yet</p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
