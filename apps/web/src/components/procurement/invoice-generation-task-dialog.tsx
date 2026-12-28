"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileDown, FileUp, Paperclip, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { assertSafeUploadFile } from "@/lib/safe-attachment";
import { formatApiError } from "@/services/api-client";
import {
  downloadInvoiceJobSourceDoc,
  downloadInvoiceJobSplitDoc,
  getInvoiceGenerationTask,
  submitInvoiceGenerationTask,
  type ProcGrnDocSplit,
  type ProcInvoiceGenerationTask,
} from "@/services/procurement-service";
import { downloadOvfExportById } from "@/lib/crm/crm-record-actions";
import {
  downloadInvoiceJobGrnPdf,
  downloadInvoiceJobPoPdf,
} from "@/utils/invoice-job-pdf";

type InvoiceGenerationTaskDialogProps = {
  open: boolean;
  /** Prefer an explicit task; otherwise load by id from the assignee's pending list. */
  task?: ProcInvoiceGenerationTask | null;
  taskId?: string | null;
  onClose: () => void;
  onCompleted?: () => void;
};

function formatScmQuantity(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/\.?0+$/, "");
}

function splitDocNames(
  split: {
    invoice_file_name?: string | null;
    dc_file_name?: string | null;
    invoice_file_names?: string[];
    dc_file_names?: string[];
    billing_file_names?: string[];
  },
  kind: "invoice" | "dc" | "billing",
): string[] {
  if (kind === "billing") return (split.billing_file_names || []).filter(Boolean);
  const many = kind === "invoice" ? split.invoice_file_names : split.dc_file_names;
  if (many && many.length > 0) return many.filter(Boolean);
  const one = kind === "invoice" ? split.invoice_file_name : split.dc_file_name;
  return one ? [one] : [];
}

type BillingSplitDraft = { invoiceNumber: string; files: File[] };

function emptySplitDrafts(splits: ProcGrnDocSplit[]): Record<string, BillingSplitDraft> {
  const next: Record<string, BillingSplitDraft> = {};
  for (const split of splits) {
    next[split.id] = {
      invoiceNumber: (split.billing_invoice_number || "").trim(),
      files: [],
    };
  }
  return next;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function formatScmAmount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function sourceDocLabel(entityType: string, category?: string): string {
  const source =
    entityType === "purchase_order"
      ? "PO"
      : entityType === "ovf"
        ? "OVF"
        : entityType === "quote"
          ? "Quote"
          : entityType === "opportunity"
            ? "Opportunity"
            : entityType.replaceAll("_", " ");
  const labels: Record<string, string> = {
    customer_po: "Customer PO",
    vendor_quote: "Vendor Quote",
    vendor_invoice: "Vendor invoice",
    ovf_pdf: "OVF PDF",
    po_pdf: "PO PDF",
    other: "Document",
  };
  const cat = labels[(category || "other").toLowerCase()] || (category || "Document");
  return `${source} · ${cat}`;
}

function scmTotals(task: ProcInvoiceGenerationTask): { qty: number; amount: number } {
  const qty =
    Number(task.suggested_quantity) > 0
      ? Number(task.suggested_quantity)
      : Number(task.invoice_quantity) || 0;
  const amount =
    Number(task.suggested_amount) > 0
      ? Number(task.suggested_amount)
      : Number(task.invoice_amount) || 0;
  return { qty, amount };
}

export function InvoiceGenerationTaskDialog({
  open,
  task: taskProp,
  taskId,
  onClose,
  onCompleted,
}: InvoiceGenerationTaskDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mounted, setMounted] = useState(false);
  const [task, setTask] = useState<ProcInvoiceGenerationTask | null>(taskProp ?? null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [splitDrafts, setSplitDrafts] = useState<Record<string, BillingSplitDraft>>({});

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function applyTask(found: ProcInvoiceGenerationTask) {
      setTask(found);
      setInvoiceNumber(found.invoice_number || "");
      setInvoiceDate(found.invoice_date?.slice(0, 10) || "");
      setAttachment(null);
      setSplitDrafts(emptySplitDrafts(found.document_splits || []));
      if (fileInputRef.current) fileInputRef.current.value = "";
    }

    if (taskProp) {
      applyTask(taskProp);
      setError(null);
      setLoading(false);
      return;
    }

    const id = taskId?.trim();
    if (!id) {
      setTask(null);
      setError("Invoice job not found.");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const found = await getInvoiceGenerationTask(id);
        if (cancelled) return;
        applyTask(found);
      } catch (err) {
        if (!cancelled) {
          setTask(null);
          setError(formatApiError(err, "Failed to load invoice job"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, taskProp, taskId]);

  function onPickFile(file: File | null) {
    if (!file) {
      setAttachment(null);
      return;
    }
    try {
      assertSafeUploadFile(file);
      setAttachment(file);
      setError(null);
    } catch (err) {
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setError(err instanceof Error ? err.message : "File type is not allowed.");
    }
  }

  function patchSplitDraft(splitId: string, patch: Partial<BillingSplitDraft>) {
    setSplitDrafts((prev) => {
      const current = prev[splitId] || { invoiceNumber: "", files: [] };
      return { ...prev, [splitId]: { ...current, ...patch } };
    });
  }

  function onPickSplitFiles(splitId: string, list: FileList | null) {
    const picked = Array.from(list || []);
    if (picked.length === 0) return;
    try {
      picked.forEach((file) => assertSafeUploadFile(file));
      setError(null);
      setSplitDrafts((prev) => {
        const current = prev[splitId] || { invoiceNumber: "", files: [] };
        return {
          ...prev,
          [splitId]: {
            ...current,
            files: [...current.files, ...picked].slice(0, 10),
          },
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "File type is not allowed.");
    }
  }

  async function onSubmit() {
    if (!task) return;
    if (!invoiceDate.trim()) {
      setError("Invoice date is required.");
      return;
    }
    const splits = task.document_splits || [];
    const { qty, amount } = scmTotals(task);
    setSaving(true);
    setError(null);
    try {
      if (splits.length > 0) {
        const payload = [];
        for (const split of splits) {
          const draft = splitDrafts[split.id] || { invoiceNumber: "", files: [] };
          const number = draft.invoiceNumber.trim();
          if (!number) {
            setError(`Enter a billing invoice number for qty ${formatScmQuantity(split.quantity)}.`);
            setSaving(false);
            return;
          }
          if (draft.files.length === 0) {
            setError(
              `Attach a billing invoice document for qty ${formatScmQuantity(split.quantity)}.`,
            );
            setSaving(false);
            return;
          }
          const files = [];
          for (const file of draft.files) {
            assertSafeUploadFile(file);
            files.push({
              file_name: file.name,
              content_base64: await fileToBase64(file),
              content_type: file.type || null,
            });
          }
          payload.push({ split_id: split.id, invoice_number: number, files });
        }
        await submitInvoiceGenerationTask(task.id, {
          invoice_number: payload[0]?.invoice_number || "",
          invoice_date: invoiceDate.trim(),
          invoice_quantity: qty,
          invoice_amount: amount,
          splits: payload,
        });
      } else {
        if (!invoiceNumber.trim()) {
          setError("Invoice number is required.");
          setSaving(false);
          return;
        }
        if (!attachment) {
          setError("Attach the invoice document before completing.");
          setSaving(false);
          return;
        }
        assertSafeUploadFile(attachment);
        await submitInvoiceGenerationTask(task.id, {
          invoice_number: invoiceNumber.trim(),
          invoice_date: invoiceDate.trim(),
          invoice_quantity: qty,
          invoice_amount: amount,
          file: attachment,
        });
      }
      onCompleted?.();
      onClose();
    } catch (err) {
      setError(formatApiError(err, "Failed to submit invoice details"));
    } finally {
      setSaving(false);
    }
  }

  if (!open || !mounted) return null;

  const busy = saving || loading;
  const totals = task ? scmTotals(task) : { qty: 0, amount: 0 };

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-foreground/40 p-4"
      role="presentation"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="invoice-generation-dialog-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="min-w-0">
            <h2
              id="invoice-generation-dialog-title"
              className="text-sm font-semibold tracking-tight text-foreground"
            >
              {task?.purchase_order_number
                ? `Invoice generation · ${task.purchase_order_number}`
                : task?.title || "Invoice generation"}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {[
                task?.customer_name,
                task?.purchase_order_number,
                task?.grn_number,
                task?.vendor_name,
                task?.items_summary,
              ]
                .filter(Boolean)
                .join(" · ") || "Fill invoice number and date. Qty/amount come from the billed selection."}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 cursor-pointer"
            aria-label="Close"
            disabled={saving}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {error ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading job…</p>
          ) : task ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                {(task.document_splits || []).length === 0 ? (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground" htmlFor="inv-dialog-number">
                      Invoice number *
                    </label>
                    <Input
                      id="inv-dialog-number"
                      className="h-8"
                      disabled={saving}
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                    />
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="inv-dialog-date">
                    Invoice date *
                  </label>
                  <Input
                    id="inv-dialog-date"
                    type="date"
                    className="h-8"
                    disabled={saving}
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="inv-dialog-qty">
                    Quantity
                  </label>
                  <Input
                    id="inv-dialog-qty"
                    className="h-8 tabular-nums bg-muted/40"
                    disabled
                    readOnly
                    value={formatScmQuantity(totals.qty)}
                    title="From the billed selection / SCM Billing"
                    aria-describedby="inv-dialog-scm-hint"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="inv-dialog-amount">
                    Amount
                  </label>
                  <Input
                    id="inv-dialog-amount"
                    className="h-8 tabular-nums bg-muted/40"
                    disabled
                    readOnly
                    value={formatScmAmount(totals.amount)}
                    title="Auto-fetched from SCM Billing GRN × PO rates"
                    aria-describedby="inv-dialog-scm-hint"
                  />
                </div>
              </div>
              <p id="inv-dialog-scm-hint" className="text-[11px] text-muted-foreground">
                Quantity and amount come from the billed stock selection (or SCM Billing totals).
              </p>
              <div className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
                <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                  Vendor
                </p>
                <p className="mt-0.5 text-sm font-medium text-foreground">
                  {task.vendor_name || "—"}
                </p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  GSTIN {task.vendor_gstin?.trim() || "—"}
                </p>
              </div>
              {(task.source_documents || []).length > 0 ? (
                <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
                  <p className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                    OVF & PO documents
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Files from OVF connect and documents uploaded when the purchase order was created.
                  </p>
                  <ul className="space-y-1.5">
                    {(task.source_documents || []).map((doc) => (
                      <li key={doc.id} className="flex min-w-0 items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-xs text-foreground" title={doc.file_name}>
                          {sourceDocLabel(doc.entity_type, doc.category)} · {doc.file_name}
                        </span>
                        <button
                          type="button"
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                          disabled={saving}
                          onClick={() => {
                            const external = (doc.external_url || "").trim();
                            if (external) {
                              window.open(external, "_blank", "noopener,noreferrer");
                              return;
                            }
                            void downloadInvoiceJobSourceDoc(
                              task.id,
                              doc.id,
                              doc.file_name || "document",
                            );
                          }}
                        >
                          <FileDown className="size-3.5" aria-hidden />
                          Open
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {task.ovf_id ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
                    disabled={saving}
                    onClick={() => void downloadOvfExportById(task.ovf_id!)}
                  >
                    <FileDown className="size-3.5" aria-hidden />
                    OVF
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
                  disabled={saving}
                  onClick={() => void downloadInvoiceJobPoPdf(task.order_header_id)}
                >
                  <FileDown className="size-3.5" aria-hidden />
                  PO PDF
                </Button>
                {task.receipt_batch_id ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
                    disabled={saving}
                    onClick={() =>
                      void downloadInvoiceJobGrnPdf(
                        task.order_header_id,
                        task.receipt_batch_id,
                      )
                    }
                  >
                    <FileDown className="size-3.5" aria-hidden />
                    GRN PDF
                  </Button>
                ) : null}
              </div>
              {(task.document_splits || []).length > 0 ? (
                <div className="space-y-2">
                  <p className="text-[11px] text-muted-foreground">
                    Attach a separate billing invoice for each GRN quantity split. Do not reuse one
                    file across different quantities.
                  </p>
                  {(task.document_splits || []).map((split) => {
                    const draft = splitDrafts[split.id] || { invoiceNumber: "", files: [] };
                    return (
                      <div
                        key={split.id}
                        className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <p className="text-sm font-medium text-foreground">
                            {split.product_name || "Item"}
                          </p>
                          <p className="text-xs tabular-nums text-muted-foreground">
                            Qty {formatScmQuantity(split.quantity)}
                          </p>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Vendor invoice {split.invoice_number || "—"}
                          {split.dc_number ? ` · DC ${split.dc_number}` : ""}
                        </p>
                        <span className="inline-flex flex-wrap gap-1">
                          {splitDocNames(split, "invoice").map((name, index) => (
                            <button
                              key={`inv-${split.id}-${index}`}
                              type="button"
                              className="cursor-pointer text-[11px] text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                              onClick={() =>
                                void downloadInvoiceJobSplitDoc(
                                  task.id,
                                  split.id,
                                  "invoice",
                                  name || "invoice",
                                  index,
                                )
                              }
                            >
                              Vendor invoice {splitDocNames(split, "invoice").length > 1 ? index + 1 : ""}
                            </button>
                          ))}
                          {splitDocNames(split, "dc").map((name, index) => (
                            <button
                              key={`dc-${split.id}-${index}`}
                              type="button"
                              className="cursor-pointer text-[11px] text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                              onClick={() =>
                                void downloadInvoiceJobSplitDoc(
                                  task.id,
                                  split.id,
                                  "dc",
                                  name || "dc",
                                  index,
                                )
                              }
                            >
                              DC {splitDocNames(split, "dc").length > 1 ? index + 1 : ""}
                            </button>
                          ))}
                        </span>
                        <label className="block space-y-1.5">
                          <span className="text-[11px] font-medium text-muted-foreground uppercase">
                            Billing invoice number *
                          </span>
                          <Input
                            className="h-8"
                            disabled={saving}
                            value={draft.invoiceNumber}
                            onChange={(e) =>
                              patchSplitDraft(split.id, { invoiceNumber: e.target.value })
                            }
                          />
                        </label>
                        <div className="space-y-1.5">
                          <span className="text-[11px] font-medium text-muted-foreground uppercase">
                            Billing invoice document *
                          </span>
                          <p className="text-[11px] text-muted-foreground">
                            Multiple PDFs or images allowed
                          </p>
                          <input
                            type="file"
                            multiple
                            className="sr-only"
                            id={`billing-split-file-${split.id}`}
                            accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,application/pdf,image/*"
                            disabled={saving}
                            onChange={(e) => {
                              onPickSplitFiles(split.id, e.target.files);
                              e.currentTarget.value = "";
                            }}
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
                              disabled={saving}
                              onClick={() =>
                                document.getElementById(`billing-split-file-${split.id}`)?.click()
                              }
                            >
                              <Paperclip className="size-3.5" aria-hidden />
                              Attach
                            </Button>
                            {draft.files.map((file, index) => (
                              <span
                                key={`${file.name}-${index}`}
                                className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 py-1 text-xs text-foreground"
                              >
                                <FileUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                <span className="truncate" title={file.name}>
                                  {file.name}
                                </span>
                                <button
                                  type="button"
                                  className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                                  aria-label={`Remove ${file.name}`}
                                  disabled={saving}
                                  onClick={() =>
                                    patchSplitDraft(split.id, {
                                      files: draft.files.filter((_, i) => i !== index),
                                    })
                                  }
                                >
                                  <X className="size-3.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-foreground">Invoice document *</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="sr-only"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,application/pdf,image/*"
                    disabled={saving}
                    onChange={(e) => onPickFile(e.target.files?.[0] || null)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 cursor-pointer gap-1.5 transition-colors duration-200"
                      disabled={saving}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Paperclip className="size-3.5" aria-hidden />
                      {attachment ? "Replace file" : "Attach document"}
                    </Button>
                    {attachment ? (
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-xs text-foreground">
                        <FileUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="truncate" title={attachment.name}>
                          {attachment.name}
                        </span>
                        <button
                          type="button"
                          className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                          aria-label="Remove attachment"
                          disabled={saving}
                          onClick={() => {
                            setAttachment(null);
                            if (fileInputRef.current) fileInputRef.current.value = "";
                          }}
                        >
                          <X className="size-3.5" />
                        </button>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">PDF, image, or Office file</span>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t border-border/60 px-5 py-4">
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="cursor-pointer transition-colors duration-200"
            disabled={busy || !task}
            onClick={() => void onSubmit()}
          >
            {saving ? "Saving…" : "Complete"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
