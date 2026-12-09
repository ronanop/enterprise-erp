"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, X } from "lucide-react";

import {
  formatMoney,
  formatObligationDate,
} from "@/components/finance/obligations/obligations-format";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  downloadSettlementDocument,
  listSettlements,
  type ObligationKind,
  type SettlementRow,
} from "@/services/obligations-service";

/** Payments / receipts with a download button for each proof document. */
export function SettlementTable({
  rows,
  showParty = false,
}: {
  rows: readonly SettlementRow[];
  showParty?: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(row: SettlementRow) {
    setBusyId(row.id);
    setError(null);
    try {
      await downloadSettlementDocument(row.kind, row);
    } catch (err) {
      setError(formatApiError(err, "Could not download the document"));
    } finally {
      setBusyId(null);
    }
  }

  if (rows.length === 0) {
    return <p className="px-1 py-4 text-sm text-muted-foreground">Nothing recorded yet.</p>;
  }

  return (
    <div className="space-y-2">
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-border/70">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-border/70 bg-muted/30 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">PO / document</th>
              {showParty ? <th className="px-3 py-2">Party</th> : null}
              <th className="px-3 py-2 text-right">Amount</th>
              <th className="px-3 py-2">Bank</th>
              <th className="px-3 py-2">Reference</th>
              <th className="px-3 py-2 text-right">Proof</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-border/50 last:border-0 transition-colors duration-150 hover:bg-muted/30"
              >
                <td className="px-3 py-2 whitespace-nowrap">{formatObligationDate(row.settled_on)}</td>
                <td className="px-3 py-2">
                  <span className="font-medium">{row.po_number || "-"}</span>
                  <span className="block text-[11px] text-muted-foreground">{row.document_number}</span>
                </td>
                {showParty ? <td className="px-3 py-2">{row.party_name}</td> : null}
                <td className="px-3 py-2 text-right tabular-nums">
                  {formatMoney(row.amount, row.currency_code)}
                  {row.currency_code !== "INR" ? (
                    <span className="block text-[11px] text-muted-foreground">
                      {formatMoney(row.amount_base, "INR")}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                  {row.bank_code?.trim() || "—"}
                </td>
                <td className="px-3 py-2">
                  {row.reference || "-"}
                  {row.remarks ? (
                    <span className="block max-w-[16rem] truncate text-[11px] text-muted-foreground" title={row.remarks}>
                      {row.remarks}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="flex flex-col items-end gap-1">
                    <span className="max-w-[12rem] truncate text-xs font-medium" title={row.document_name}>
                      {row.document_name || "Proof"}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 cursor-pointer gap-1 px-2 text-xs transition-colors duration-150"
                      disabled={busyId === row.id}
                      title={row.document_name}
                      aria-label={`Download ${row.document_name}`}
                      onClick={() => void download(row)}
                    >
                      <Download className="size-3.5" aria-hidden />
                      {busyId === row.id ? "Opening..." : "Download"}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Dialog listing every payment / receipt recorded against one document. */
export function SettlementHistoryDialog({
  kind,
  obligationId,
  title,
  onClose,
}: {
  kind: ObligationKind;
  /** The dialog is closed when null. */
  obligationId: string | null;
  title: string;
  onClose: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [rows, setRows] = useState<SettlementRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!obligationId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const all = await listSettlements(kind);
        if (!cancelled) setRows(all.filter((row) => row.obligation_id === obligationId));
      } catch (err) {
        if (!cancelled) setError(formatApiError(err, "Could not load the documents"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, obligationId]);

  if (!obligationId || !mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-foreground/40 p-4"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 cursor-pointer"
            aria-label="Close"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
        <div className="overflow-y-auto px-5 py-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : (
            <SettlementTable rows={rows} />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
