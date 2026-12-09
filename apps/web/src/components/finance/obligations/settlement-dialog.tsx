"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileUp, Paperclip, X } from "lucide-react";

import { formatMoney } from "@/components/finance/obligations/obligations-format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { assertSafeUploadFile } from "@/lib/safe-attachment";
import { formatApiError } from "@/services/api-client";
import {
  recordSettlement,
  SETTLEMENT_BANK_OPTIONS,
  type ObligationRow,
} from "@/services/obligations-service";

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
    tds: "TDS deducted",
    bank: "Paid from bank",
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
    tds: "TDS deducted by customer",
    bank: "Received in bank",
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
  const [tdsAmount, setTdsAmount] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [settledOn, setSettledOn] = useState(todayIso());
  const [reference, setReference] = useState("");
  const [remarks, setRemarks] = useState("");
  const [files, setFiles] = useState<File[]>([]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!row) return;
    setAmount(row.outstanding_amount != null ? String(row.outstanding_amount) : "");
    setTdsAmount("");
    setBankCode("");
    setSettledOn(todayIso());
    setReference("");
    setRemarks("");
    setFiles([]);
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

  const typedAmount = Number(amount || 0);
  const typedTds = Number(tdsAmount || 0);
  const applied =
    (Number.isFinite(typedAmount) ? Math.max(typedAmount, 0) : 0) +
    (Number.isFinite(typedTds) ? Math.max(typedTds, 0) : 0);
  const isPartial =
    outstanding != null &&
    applied > 0 &&
    applied < outstanding - 0.005;

  function onAmountChange(next: string) {
    setError(null);
    const cash = Number(next);
    const tds = Number(tdsAmount || 0);
    if (
      outstanding != null &&
      next.trim() !== "" &&
      Number.isFinite(cash) &&
      Number.isFinite(tds) &&
      cash + Math.max(tds, 0) > outstanding
    ) {
      setAmount(String(Math.max(outstanding - Math.max(tds, 0), 0)));
      return;
    }
    setAmount(next);
  }

  function onTdsChange(next: string) {
    setError(null);
    const tds = Number(next);
    const cash = Number(amount || 0);
    if (
      outstanding != null &&
      next.trim() !== "" &&
      Number.isFinite(tds) &&
      tds >= 0 &&
      Number.isFinite(cash) &&
      cash + tds > outstanding
    ) {
      setTdsAmount(next);
      setAmount(String(Math.max(outstanding - tds, 0)));
      return;
    }
    setTdsAmount(next);
  }

  function addFiles(list: FileList | null) {
    setError(null);
    if (!list?.length) return;
    const next: File[] = [...files];
    for (const file of Array.from(list)) {
      try {
        assertSafeUploadFile(file);
        if (!next.some((existing) => existing.name === file.name && existing.size === file.size)) {
          next.push(file);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "This file type is not allowed");
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
    }
    setFiles(next);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function removeFile(index: number) {
    setFiles((current) => current.filter((_, i) => i !== index));
  }

  async function submit() {
    if (!row) return;
    const cash = Number(amount || 0);
    const tds = Number(tdsAmount || 0);
    if ((!amount.trim() && !tdsAmount.trim()) || (!Number.isFinite(cash) && !Number.isFinite(tds))) {
      setError("Enter a payment amount and/or TDS.");
      return;
    }
    if (cash < 0 || tds < 0) {
      setError("Amounts cannot be negative.");
      return;
    }
    if (cash <= 0 && tds <= 0) {
      setError("Enter a payment amount and/or TDS greater than zero.");
      return;
    }
    if (outstanding != null && cash + tds > outstanding + 0.01) {
      setError(
        `Cash + TDS cannot be more than the outstanding ${formatMoney(outstanding, row.currency_code)}.`,
      );
      return;
    }
    if (!settledOn) {
      setError("Choose the date.");
      return;
    }
    if (!bankCode.trim()) {
      setError("Select the bank.");
      return;
    }
    if (files.length === 0) {
      setError(`Upload the ${copy.document.toLowerCase()} first.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await recordSettlement(row.kind, row.id, {
        settledOn,
        amount: cash,
        tdsAmount: tds > 0 ? tds : 0,
        bankCode,
        reference,
        remarks,
        files,
      });
      onRecorded(updated);
      onClose();
    } catch (err) {
      const message = formatApiError(err, "Could not save. Try again.");
      setError(message);
      if (/not found|cleared by reset|refresh the page/i.test(message)) {
        // Stale row after Reset data — close so the list can be refreshed.
        window.setTimeout(() => onClose(), 1600);
      }
    } finally {
      setSaving(false);
    }
  }

  const idPrefix = `settle-${row.kind}`;
  const remainingAfter =
    outstanding != null && Number.isFinite(applied) ? Math.max(outstanding - applied, 0) : null;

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
              <dt className="text-muted-foreground">Invoice value</dt>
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
              <dt className="text-muted-foreground">Pending</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {outstanding != null ? formatMoney(outstanding, row.currency_code) : "Not known"}
              </dd>
            </div>
          </dl>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-amount`}>
                {copy.amount} ({row.currency_code})
              </label>
              <Input
                id={`${idPrefix}-amount`}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className="h-8 tabular-nums"
                disabled={saving}
                value={amount}
                onChange={(event) => onAmountChange(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-tds`}>
                {copy.tds} ({row.currency_code})
              </label>
              <Input
                id={`${idPrefix}-tds`}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                className="h-8 tabular-nums"
                disabled={saving}
                value={tdsAmount}
                onChange={(event) => onTdsChange(event.target.value)}
              />
            </div>
          </div>

          {outstanding != null && outstanding > 0 ? (
            <p
              className={
                isPartial
                  ? "text-[11px] font-medium text-amber-700"
                  : "text-[11px] text-muted-foreground"
              }
            >
              {isPartial
                ? `Part settlement: cash + TDS will leave ${formatMoney(remainingAfter, row.currency_code)} pending.`
                : `Cash + TDS together close the document (maximum ${formatMoney(outstanding, row.currency_code)}).`}
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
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
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-bank`}>
                {copy.bank} *
              </label>
              <select
                id={`${idPrefix}-bank`}
                className="flex h-8 w-full cursor-pointer rounded-md border border-input bg-background px-2 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                disabled={saving}
                value={bankCode}
                onChange={(event) => setBankCode(event.target.value)}
              >
                <option value="">Select bank</option>
                {SETTLEMENT_BANK_OPTIONS.map((bank) => (
                  <option key={bank} value={bank}>
                    {bank}
                  </option>
                ))}
              </select>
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
              multiple
              className="sr-only"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xls,.xlsx,.doc,.docx,application/pdf,image/*"
              disabled={saving}
              onChange={(event) => addFiles(event.target.files)}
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
                {files.length ? "Add more files" : "Upload documents"}
              </Button>
              {files.length === 0 ? (
                <span className="text-xs text-muted-foreground">PDF, image or Office — multiple allowed</span>
              ) : null}
            </div>
            {files.length > 0 ? (
              <ul className="space-y-1.5 pt-1">
                {files.map((file, index) => (
                  <li
                    key={`${file.name}-${file.size}-${index}`}
                    className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/30 px-2 py-1 text-xs text-foreground"
                  >
                    <FileUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate" title={file.name}>
                      {file.name}
                    </span>
                    <button
                      type="button"
                      className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Remove ${file.name}`}
                      disabled={saving}
                      onClick={() => removeFile(index)}
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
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
