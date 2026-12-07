"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileUp, Paperclip, X } from "lucide-react";

import { formatMoney } from "@/components/finance/obligations/obligations-format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { assertSafeUploadFile } from "@/lib/safe-attachment";
import { formatApiError } from "@/services/api-client";
import { recordSettlement, type ObligationRow } from "@/services/obligations-service";

type SettlementDialogProps = {
  /** The document being paid / received; the dialog is closed when null. */
  row: ObligationRow | null;
  onClose: () => void;
  onRecorded: (updated: ObligationRow) => void;
};

function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

const COPY = {
  payable: {
    title: "Mark as paid",
    party: "Vendor",
    date: "Payment date",
    amount: "Amount paid",
    reference: "Payment reference (UTR / cheque no.)",
    document: "Proof of payment",
    submit: "Mark as paid",
    partialSubmit: "Mark as partially paid",
    partialWord: "partially paid",
  },
  receivable: {
    title: "Mark as received",
    party: "Customer",
    date: "Date received",
    amount: "Amount received",
    reference: "Receipt reference (UTR / cheque no.)",
    document: "Proof of receipt",
    submit: "Mark as received",
    partialSubmit: "Mark as partially received",
    partialWord: "partially received",
  },
} as const;

export function SettlementDialog({ row, onClose, onRecorded }: SettlementDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mounted, setMounted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [settledOn, setSettledOn] = useState(todayIso());
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Reset the form whenever a different document is opened.
  useEffect(() => {
    if (!row) return;
    setAmount(row.outstanding_amount != null ? String(row.outstanding_amount) : "");
    setSettledOn(todayIso());
    setReference("");
    setRemarks("");
    setFile(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [row]);

  useEffect(() => {
    if (!row) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [row]);

  if (!row || !mounted) return null;
  const copy = COPY[row.kind];
  const outstanding = row.outstanding_amount;

  const typedAmount = Number(amount);
  // Less than the outstanding balance = an instalment, so the document stays open.
  const isPartial =
    outstanding != null &&
    amount.trim() !== "" &&
    Number.isFinite(typedAmount) &&
    typedAmount > 0 &&
    typedAmount < outstanding - 0.005;

  /** The amount can never go above what is still outstanding. */
  function onAmountChange(next: string) {
    setError(null);
    const value = Number(next);
    if (outstanding != null && next.trim() !== "" && Number.isFinite(value) && value > outstanding) {
      setAmount(String(outstanding));
      return;
    }
    setAmount(next);
  }

  function pickFile(next: File | null) {
    setError(null);
    if (!next) {
      setFile(null);
      return;
    }
    try {
      assertSafeUploadFile(next);
      setFile(next);
    } catch (err) {
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setError(err instanceof Error ? err.message : "This file type is not allowed");
    }
  }

  async function submit() {
    if (!row) return;
    const value = Number(amount);
    if (!amount.trim() || !Number.isFinite(value) || value <= 0) {
      setError("Enter an amount greater than zero.");
      return;
    }
    if (outstanding != null && value > outstanding + 0.01) {
      setError(`The amount cannot be more than the outstanding ${formatMoney(outstanding, row.currency_code)}.`);
      return;
    }
    if (!settledOn) {
      setError("Choose the date.");
      return;
    }
    if (!file) {
      setError(`Upload the ${copy.document.toLowerCase()} first.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await recordSettlement(row.kind, row.id, {
        settledOn,
        amount: value,
        reference,
        remarks,
        file,
      });
      onRecorded(updated);
      onClose();
    } catch (err) {
      setError(formatApiError(err, "Could not save. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const idPrefix = `settle-${row.kind}`;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-foreground/40 p-4"
      role="presentation"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="min-w-0">
            <h2 id={`${idPrefix}-title`} className="text-sm font-semibold tracking-tight text-foreground">
              {copy.title} · {row.po_number || row.document_number}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {copy.party}: {row.party_name} · {row.document_number}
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

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          {error ? (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}

          <dl className="grid grid-cols-3 gap-2 rounded-lg border border-border/60 bg-muted/30 p-3 text-xs">
            <div>
              <dt className="text-muted-foreground">Document value</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {formatMoney(row.amount, row.currency_code)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{row.kind === "payable" ? "Paid so far" : "Received so far"}</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {formatMoney(row.settled_amount, row.currency_code)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Outstanding</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {outstanding != null ? formatMoney(outstanding, row.currency_code) : "Not known"}
              </dd>
            </div>
          </dl>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-amount`}>
                {copy.amount} ({row.currency_code}) *
              </label>
              <Input
                id={`${idPrefix}-amount`}
                type="number"
                inputMode="decimal"
                min="0"
                max={outstanding ?? undefined}
                step="0.01"
                className="h-8 tabular-nums"
                disabled={saving}
                value={amount}
                onChange={(event) => onAmountChange(event.target.value)}
              />
              {outstanding != null && outstanding > 0 ? (
                <p
                  className={
                    isPartial
                      ? "text-[11px] font-medium text-amber-700"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {isPartial
                    ? `Part payment: this will be recorded as ${copy.partialWord}. ${formatMoney(outstanding - typedAmount, row.currency_code)} will stay outstanding.`
                    : `Full amount. Type a smaller amount if only part came in (maximum ${formatMoney(outstanding, row.currency_code)}).`}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-date`}>
                {copy.date} *
              </label>
              <Input
                id={`${idPrefix}-date`}
                type="date"
                max={todayIso()}
                className="h-8"
                disabled={saving}
                value={settledOn}
                onChange={(event) => setSettledOn(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-ref`}>
              {copy.reference}
            </label>
            <Input
              id={`${idPrefix}-ref`}
              className="h-8"
              maxLength={120}
              disabled={saving}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-remarks`}>
              Remarks
            </label>
            <Input
              id={`${idPrefix}-remarks`}
              className="h-8"
              maxLength={2000}
              disabled={saving}
              value={remarks}
              onChange={(event) => setRemarks(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-foreground">{copy.document} *</span>
            <input
              ref={fileInputRef}
              type="file"
              className="sr-only"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xls,.xlsx,.doc,.docx,application/pdf,image/*"
              disabled={saving}
              onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 cursor-pointer gap-1.5 transition-colors duration-150"
                disabled={saving}
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip className="size-3.5" aria-hidden />
                {file ? "Replace file" : "Upload document"}
              </Button>
              {file ? (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-xs text-foreground">
                  <FileUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate" title={file.name}>
                    {file.name}
                  </span>
                  <button
                    type="button"
                    className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Remove document"
                    disabled={saving}
                    onClick={() => pickFile(null)}
                  >
                    <X className="size-3.5" />
                  </button>
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">PDF, image or Office file</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-border/60 px-5 py-4">
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer transition-colors duration-150"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            className="cursor-pointer transition-colors duration-150"
            disabled={saving}
            onClick={() => void submit()}
          >
            {saving ? "Saving..." : isPartial ? copy.partialSubmit : copy.submit}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
