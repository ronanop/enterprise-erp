"use client";

import { CRM_TABLE_HEAD_ROW } from "@/components/crm/crm-ui";
import { useMemo, useState, type ReactNode } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";

import { FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiClientError } from "@/services/api-client";
import {
  addQuoteLine,
  deleteQuoteLine,
  formatInrPrecise,
  quoteLineMarkupPct,
  updateQuoteLine,
  type QuoteLine,
} from "@/services/sales-crm-service";

const LINE_TYPES = ["hardware", "software", "services"];

/** Margin earned per unit (sell − cost). */
function lineMarginPerUnit(line: QuoteLine): number {
  return (Number(line.unit_sell) || 0) - (Number(line.unit_cost) || 0);
}

function lineMarginTotal(line: QuoteLine): number {
  return lineMarginPerUnit(line) * (Number(line.qty) || 0);
}

type Draft = {
  product_name: string;
  item_code: string;
  hsn_sac: string;
  line_type: string;
  qty: string;
  unit_cost: string;
  unit_sell: string;
  margin_pct: string;
  gst_pct: string;
};

const EMPTY_DRAFT: Draft = {
  product_name: "",
  item_code: "",
  hsn_sac: "",
  line_type: "hardware",
  qty: "1",
  unit_cost: "0",
  unit_sell: "0",
  margin_pct: "0",
  gst_pct: "18",
};

function ReverseMarginRow({
  draft,
  onChange,
}: {
  draft: Draft;
  onChange: (next: Draft) => void;
}) {
  function onSellChange(value: string) {
    onChange({ ...draft, unit_sell: value, unit_cost: value });
  }
  function onMarginChange(value: string) {
    onChange({ ...draft, margin_pct: value });
  }

  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <span className="text-[10px] text-muted-foreground uppercase">Unit Price (₹)</span>
        <Input type="number" step="0.01" value={draft.unit_sell} onChange={(e) => onSellChange(e.target.value)} />
      </div>
      <div>
        <span className="text-[10px] text-muted-foreground uppercase">Margin %</span>
        <Input type="number" step="0.01" value={draft.margin_pct} onChange={(e) => onMarginChange(e.target.value)} />
      </div>
    </div>
  );
}

export function QuoteLineTable({
  quoteId,
  lines,
  readOnly,
  initialDraft,
  onChanged,
  grandTotal,
  attachmentsPanel,
}: {
  quoteId: string;
  lines: QuoteLine[];
  readOnly?: boolean;
  initialDraft?: Partial<Pick<Draft, "product_name" | "line_type">>;
  onChanged: () => void;
  /** Prefer quote.grand_total; falls back to sum of line totals. */
  grandTotal?: number | null;
  /** Optional panel rendered beside Quote Lines (e.g. related attachments). */
  attachmentsPanel?: ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const linesTotal = useMemo(
    () => lines.reduce((sum, line) => sum + (Number(line.line_total) || 0), 0),
    [lines],
  );
  const marginTotal = useMemo(
    () => lines.reduce((sum, line) => sum + lineMarginTotal(line), 0),
    [lines],
  );
  const resolvedGrandTotal = useMemo(() => {
    const fromQuote =
      grandTotal != null && Number.isFinite(Number(grandTotal)) ? Number(grandTotal) : null;
    if (fromQuote != null && fromQuote > 0) return fromQuote;
    if (linesTotal > 0) return linesTotal;
    return fromQuote ?? 0;
  }, [grandTotal, linesTotal]);

  function toggleAdd() {
    if (!adding) {
      setDraft({ ...EMPTY_DRAFT, ...initialDraft });
    }
    setAdding((value) => !value);
  }

  async function submitAdd() {
    if (!draft.product_name.trim()) {
      setError("Product name is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await addQuoteLine(quoteId, {
        product_name: draft.product_name,
        item_code: draft.item_code.trim() || null,
        hsn_sac: draft.hsn_sac || null,
        line_type: draft.line_type,
        qty: Number(draft.qty) || 1,
        unit_cost: Number(draft.unit_sell) || 0,
        unit_sell:
          (Number(draft.unit_sell) || 0) * (1 + (Number(draft.margin_pct) || 0) / 100),
        gst_pct: Number(draft.gst_pct) || 0,
      });
      setDraft(EMPTY_DRAFT);
      setAdding(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to add line");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(line: QuoteLine) {
    setEditingId(line.id);
    const markup = quoteLineMarkupPct(line.unit_cost, line.unit_sell, line.margin_pct);
    setEditDraft({
      product_name: line.product_name,
      item_code: line.item_code ?? "",
      hsn_sac: line.hsn_sac ?? "",
      line_type: line.line_type,
      qty: String(Math.round(Number(line.qty))),
      unit_cost: String(line.unit_cost),
      unit_sell: String(line.unit_cost),
      margin_pct: String(markup),
      gst_pct: String(line.gst_pct),
    });
  }

  async function submitEdit() {
    if (!editingId) return;
    setBusy(true);
    setError(null);
    try {
      await updateQuoteLine(editingId, {
        product_name: editDraft.product_name,
        item_code: editDraft.item_code.trim() || null,
        hsn_sac: editDraft.hsn_sac || null,
        line_type: editDraft.line_type,
        qty: Number(editDraft.qty) || 1,
        unit_cost: Number(editDraft.unit_sell) || 0,
        unit_sell:
          (Number(editDraft.unit_sell) || 0) * (1 + (Number(editDraft.margin_pct) || 0) / 100),
        gst_pct: Number(editDraft.gst_pct) || 0,
      });
      setEditingId(null);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update line");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(lineId: string) {
    setBusy(true);
    setError(null);
    try {
      await deleteQuoteLine(lineId);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete line");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div>
          <h2 className="text-base font-extrabold tracking-tight">Quote Lines</h2>
        </div>
        {!readOnly ? (
          <Button type="button" variant="outline" size="sm" className="cursor-pointer" onClick={toggleAdd}>
            {adding ? <X className="size-3.5" /> : <Plus className="size-3.5" />}
            {adding ? "Cancel" : "Add line"}
          </Button>
        ) : null}
      </div>

      {error ? <p className="border-b border-border/70 px-4 py-2 text-xs text-destructive">{error}</p> : null}

      {adding ? (
        <div className="space-y-2 border-b border-border/70 bg-muted/20 px-4 py-3">
          <div className="grid gap-2 sm:grid-cols-4">
            <Input
              placeholder="Product name *"
              value={draft.product_name}
              onChange={(e) => setDraft((d) => ({ ...d, product_name: e.target.value }))}
            />
            <Input
              placeholder="Item code (optional)"
              className="font-mono text-xs"
              value={draft.item_code}
              onChange={(e) => setDraft((d) => ({ ...d, item_code: e.target.value }))}
            />
            <Input
              placeholder="HSN/SAC"
              value={draft.hsn_sac}
              onChange={(e) => setDraft((d) => ({ ...d, hsn_sac: e.target.value }))}
            />
            <FinanceSelect value={draft.line_type} onChange={(e) => setDraft((d) => ({ ...d, line_type: e.target.value }))}>
              {LINE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </FinanceSelect>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="text-[10px] text-muted-foreground uppercase">Qty</span>
              <Input type="number" min={1} value={draft.qty} onChange={(e) => setDraft((d) => ({ ...d, qty: e.target.value }))} />
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground uppercase">GST %</span>
              <Input type="number" step="0.01" value={draft.gst_pct} onChange={(e) => setDraft((d) => ({ ...d, gst_pct: e.target.value }))} />
            </div>
          </div>
          <ReverseMarginRow draft={draft} onChange={setDraft} />
          <div className="flex justify-end">
            <Button type="button" size="sm" className="cursor-pointer" disabled={busy} onClick={() => void submitAdd()}>
              {busy ? "Saving…" : "Add line"}
            </Button>
          </div>
        </div>
      ) : null}

      <div
        className={
          attachmentsPanel
            ? "grid gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_minmax(240px,300px)] xl:items-start"
            : "space-y-0"
        }
      >
        <div className="min-w-0">
          <div className="erp-scroll overflow-x-auto">
            <table className="w-full min-w-[1160px] text-left text-sm">
              <thead>
                <tr className={CRM_TABLE_HEAD_ROW}>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Item Code</th>
                  <th className="px-3 py-2">HSN</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Qty</th>
                  <th className="px-3 py-2">Unit Price</th>
                  <th className="px-3 py-2">Margin %</th>
                  <th className="px-3 py-2 text-right">Margin / Unit</th>
                  <th className="px-3 py-2 text-right">Total Margin</th>
                  <th className="px-3 py-2">GST %</th>
                  <th className="px-3 py-2">Line Total</th>
                  {!readOnly ? <th className="px-3 py-2" /> : null}
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="px-3 py-8 text-center text-muted-foreground">
                      No lines yet.
                    </td>
                  </tr>
                ) : (
                  lines.map((line) =>
                    editingId === line.id ? (
                      <tr key={line.id} className="border-b border-border/50 bg-muted/20 align-top">
                        <td className="px-3 py-2 font-mono text-xs">{line.line_no}</td>
                        <td className="px-3 py-2" colSpan={12}>
                          <div className="space-y-2">
                            <div className="grid gap-2 sm:grid-cols-4">
                              <Input
                                value={editDraft.product_name}
                                onChange={(e) => setEditDraft((d) => ({ ...d, product_name: e.target.value }))}
                              />
                              <Input
                                placeholder="Item code (optional)"
                                className="font-mono text-xs"
                                value={editDraft.item_code}
                                onChange={(e) => setEditDraft((d) => ({ ...d, item_code: e.target.value }))}
                              />
                              <Input
                                placeholder="HSN/SAC"
                                value={editDraft.hsn_sac}
                                onChange={(e) => setEditDraft((d) => ({ ...d, hsn_sac: e.target.value }))}
                              />
                              <FinanceSelect
                                value={editDraft.line_type}
                                onChange={(e) => setEditDraft((d) => ({ ...d, line_type: e.target.value }))}
                              >
                                {LINE_TYPES.map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </FinanceSelect>
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                              <Input
                                type="number"
                                min={1}
                                value={editDraft.qty}
                                onChange={(e) => setEditDraft((d) => ({ ...d, qty: e.target.value }))}
                              />
                              <Input
                                type="number"
                                step="0.01"
                                value={editDraft.gst_pct}
                                onChange={(e) => setEditDraft((d) => ({ ...d, gst_pct: e.target.value }))}
                              />
                            </div>
                            <ReverseMarginRow draft={editDraft} onChange={setEditDraft} />
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex gap-1">
                            <Button type="button" size="icon-sm" className="cursor-pointer" disabled={busy} onClick={() => void submitEdit()}>
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button type="button" variant="ghost" size="icon-sm" className="cursor-pointer" onClick={() => setEditingId(null)}>
                              <X className="size-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={line.id} className="border-b border-border/50 last:border-0 hover:bg-accent/30">
                        <td className="px-3 py-2 font-mono text-xs">{line.line_no}</td>
                        <td className="px-3 py-2">{line.product_name}</td>
                        <td className="px-3 py-2 font-mono text-xs text-muted-foreground">
                          {line.item_code?.trim() || "-"}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">{line.hsn_sac ?? "-"}</td>
                        <td className="px-3 py-2 capitalize text-muted-foreground">{line.line_type}</td>
                        <td className="px-3 py-2">{line.qty}</td>
                        <td className="px-3 py-2">{formatInrPrecise(line.unit_cost)}</td>
                        <td className="px-3 py-2">
                          {Number(
                            Number(quoteLineMarkupPct(line.unit_cost, line.unit_sell, line.margin_pct)).toFixed(2),
                          )}
                          %
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatInrPrecise(lineMarginPerUnit(line))}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {formatInrPrecise(lineMarginTotal(line))}
                        </td>
                        <td className="px-3 py-2">{line.gst_pct}%</td>
                        <td className="px-3 py-2 font-medium">{formatInrPrecise(line.line_total)}</td>
                        {!readOnly ? (
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex gap-1">
                              <Button type="button" variant="ghost" size="icon-sm" className="cursor-pointer" onClick={() => startEdit(line)}>
                                <Pencil className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="cursor-pointer"
                                disabled={busy}
                                onClick={() => void onDelete(line.id)}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    ),
                  )
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 px-4 py-3">
            <span className="text-[13px] font-medium text-foreground">Total Margin</span>
            <Input
              readOnly
              tabIndex={-1}
              value={formatInrPrecise(marginTotal)}
              className="mr-4 h-9 w-44 cursor-default rounded-[4px] border-border bg-muted/40 text-right text-[13px] font-semibold tabular-nums shadow-none"
            />
            <span className="text-[13px] font-medium text-foreground">Grand Total</span>
            <Input
              readOnly
              tabIndex={-1}
              value={formatInrPrecise(resolvedGrandTotal)}
              className="h-9 w-48 cursor-default rounded-[4px] border-border bg-muted/40 text-right text-[13px] font-semibold tabular-nums shadow-none"
            />
          </div>
        </div>

        {attachmentsPanel ? (
          <aside className="rounded-md border border-border/80 bg-muted/20 p-3 xl:sticky xl:top-3">
            <h3 className="mb-2 text-[15px] font-semibold text-foreground">Attachments</h3>
            {attachmentsPanel}
          </aside>
        ) : null}
      </div>
    </section>
  );
}
