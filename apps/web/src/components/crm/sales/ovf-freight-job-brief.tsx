"use client";

import { useEffect, useState } from "react";

import {
  getOvf,
  listOvfLines,
  type Ovf,
  type OvfCustomerPo,
  type OvfLine,
} from "@/services/sales-crm-service";

export type OvfFreightJobItem = {
  id: string;
  product_name: string;
  description?: string | null;
  qty: number;
};

export type OvfFreightJobContext = {
  customer: string;
  poLabel: string | null;
  contact: string | null;
  deliveryAddress: string;
  items: OvfFreightJobItem[];
  note: string | null;
};

function joinAddress(
  address: string | null | undefined,
  state: string | null | undefined,
  country: string | null | undefined,
): string {
  return [address, state, country]
    .map((part) => (part || "").trim())
    .filter(Boolean)
    .join(", ");
}

function shipSource(ovf: Ovf, po: OvfCustomerPo | null): {
  shipping_address: string | null;
  shipping_state: string | null;
  shipping_country: string | null;
  shipping_contact_person: string | null;
} {
  return po ?? ovf;
}

function scopeCustomerLines(
  lines: OvfLine[],
  poId: string | null | undefined,
  poCount: number,
): OvfLine[] {
  const customer = lines
    .filter((ln) => ln.side === "customer_po")
    .sort((a, b) => a.line_no - b.line_no);
  if (!poId) return customer;
  const scoped = customer.filter((ln) => (ln.customer_po_id || "") === poId);
  if (poCount <= 1 && scoped.length === 0) return customer;
  return scoped;
}

/** Build freight context from a loaded OVF (live data for My Jobs dialogs). */
export function buildOvfFreightJobContext(
  ovf: Ovf,
  lines: OvfLine[],
  customerPoId?: string | null,
): OvfFreightJobContext {
  const pos = ovf.customer_pos ?? [];
  const po =
    customerPoId != null
      ? pos.find((row) => row.id === customerPoId) ?? null
      : pos.length === 1
        ? pos[0]
        : null;
  const src = shipSource(ovf, po);
  const deliveryAddress = joinAddress(
    src.shipping_address,
    src.shipping_state,
    src.shipping_country,
  );
  const items = scopeCustomerLines(lines, po?.id ?? customerPoId, pos.length).map((ln) => ({
    id: ln.id,
    product_name: ln.product_name,
    description: ln.description,
    qty: Number(ln.qty) || 0,
  }));
  const customer = (ovf.customer_name || ovf.account_name || "").trim();
  const poLabel =
    po != null
      ? `${(po.po_number || "").trim() || "not captured"} (#${po.seq} of ${pos.length || 1})`
      : (ovf.po_number || "").trim() || null;
  const contact = (src.shipping_contact_person || "").trim() || null;
  return {
    customer,
    poLabel,
    contact,
    deliveryAddress: deliveryAddress || "Not captured on OVF",
    items,
    note: null,
  };
}

function briefNote(remarks: string | null | undefined): string | null {
  const brief = (remarks || "").trim();
  if (!brief) return null;
  const line = brief.split("\n").find((row) => row.toLowerCase().startsWith("note:"));
  const value = line ? line.slice(5).trim() : "";
  return value || null;
}

/** Parse legacy remarks brief when live OVF fetch is unavailable. */
export function parseFreightBriefRemarks(remarks: string | null | undefined): OvfFreightJobContext | null {
  const brief = (remarks || "").trim();
  if (!brief) return null;
  const field = (label: string) => {
    const line = brief.split("\n").find((row) => row.toLowerCase().startsWith(`${label.toLowerCase()}:`));
    return line ? line.slice(label.length + 1).trim() : "";
  };
  const customer = field("Customer");
  const poLabel = field("Customer PO") || null;
  const contact = field("Ship-to contact") || null;
  let deliveryAddress = field("Ship to") || field("Delivery address");
  // Multi-line "Delivery address:" block (new brief format).
  if (!deliveryAddress) {
    const lines = brief.split("\n");
    const start = lines.findIndex((row) => /^delivery address:/i.test(row.trim()));
    if (start >= 0) {
      const first = lines[start].replace(/^delivery address:\s*/i, "").trim();
      const rest: string[] = first ? [first] : [];
      for (let i = start + 1; i < lines.length; i += 1) {
        const row = lines[i];
        if (!row.trim() || /^[A-Za-z][\w\s-]+:/.test(row.trim())) break;
        rest.push(row.trim());
      }
      deliveryAddress = rest.join(", ");
    }
  }
  const itemsRaw = field("Items");
  let items: OvfFreightJobItem[] = [];
  if (itemsRaw && itemsRaw.toLowerCase() !== "no customer lines") {
    items = itemsRaw.split(",").map((chunk, index) => {
      const text = chunk.trim();
      const match = /^(.+?)\s*[x×]\s*([\d.]+)\s*$/i.exec(text);
      return {
        id: `brief-${index}`,
        product_name: match ? match[1].trim() : text,
        qty: match ? Number(match[2]) || 0 : 0,
      };
    }).filter((row) => row.product_name);
  } else {
    // Numbered "Items to deliver:" block
    const lines = brief.split("\n");
    const start = lines.findIndex((row) => /^items to deliver:/i.test(row.trim()));
    if (start >= 0) {
      for (let i = start + 1; i < lines.length; i += 1) {
        const row = lines[i].trim();
        if (!row || /^[A-Za-z][\w\s-]+:/.test(row)) break;
        const numbered = /^\d+\.\s*(.+?)\s*[x×]\s*([\d.]+)\s*$/i.exec(row);
        const plain = /^(.+?)\s*[x×]\s*([\d.]+)\s*$/i.exec(row);
        const match = numbered || plain;
        if (!match) continue;
        items.push({
          id: `brief-item-${i}`,
          product_name: match[1].trim(),
          qty: Number(match[2]) || 0,
        });
      }
    }
  }
  if (!customer && !deliveryAddress && items.length === 0) return null;
  return {
    customer,
    poLabel,
    contact,
    deliveryAddress: deliveryAddress || "Not captured on OVF",
    items,
    note: briefNote(remarks),
  };
}

type Props = {
  ovfId?: string | null;
  customerPoId?: string | null;
  remarks?: string | null;
  className?: string;
};

/**
 * Delivery address + OVF line items for SCM freight My Jobs.
 * Prefers live OVF data; falls back to the task remarks brief.
 */
export function OvfFreightJobBrief({ ovfId, customerPoId, remarks, className }: Props) {
  const [ctx, setCtx] = useState<OvfFreightJobContext | null>(() =>
    parseFreightBriefRemarks(remarks),
  );
  const [loading, setLoading] = useState(Boolean(ovfId));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ovfId) {
      setCtx(parseFreightBriefRemarks(remarks));
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const [ovf, lines] = await Promise.all([getOvf(ovfId), listOvfLines(ovfId)]);
        if (cancelled) return;
        const live = buildOvfFreightJobContext(ovf, lines, customerPoId);
        live.note = briefNote(remarks);
        setCtx(live);
      } catch (err) {
        if (cancelled) return;
        setCtx(parseFreightBriefRemarks(remarks));
        setError(err instanceof Error ? err.message : "Could not load OVF line items");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ovfId, customerPoId, remarks]);

  if (loading && !ctx) {
    return (
      <div
        className={`mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 ${className ?? ""}`}
      >
        Loading delivery details…
      </div>
    );
  }

  if (!ctx) return null;

  return (
    <div
      className={`mb-3 space-y-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${className ?? ""}`}
    >
      <div className="space-y-1">
        {ctx.customer ? (
          <p>
            <span className="font-medium text-slate-500 dark:text-slate-400">Customer</span>
            <span className="mt-0.5 block text-sm font-medium text-foreground">{ctx.customer}</span>
          </p>
        ) : null}
        {ctx.poLabel ? (
          <p>
            <span className="font-medium text-slate-500 dark:text-slate-400">Customer PO</span>
            <span className="mt-0.5 block text-sm text-foreground">{ctx.poLabel}</span>
          </p>
        ) : null}
      </div>

      <div>
        <p className="font-medium text-slate-500 dark:text-slate-400">Delivery address</p>
        <p className="mt-0.5 whitespace-pre-wrap text-sm leading-snug text-foreground">
          {ctx.deliveryAddress}
        </p>
        {ctx.contact ? (
          <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
            Contact: {ctx.contact}
          </p>
        ) : null}
      </div>

      <div>
        <p className="mb-1.5 font-medium text-slate-500 dark:text-slate-400">
          Line items to deliver
          {ctx.items.length > 0 ? ` (${ctx.items.length})` : ""}
        </p>
        {ctx.items.length === 0 ? (
          <p className="text-slate-500 italic">No customer PO line items on this OVF.</p>
        ) : (
          <div className="overflow-hidden rounded-md border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950">
            <table className="w-full table-fixed text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-100/80 text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400">
                  <th className="w-[10%] px-2.5 py-1.5">#</th>
                  <th className="w-[70%] px-2.5 py-1.5">Item</th>
                  <th className="w-[20%] px-2.5 py-1.5 text-right">Qty</th>
                </tr>
              </thead>
              <tbody>
                {ctx.items.map((item, index) => (
                  <tr
                    key={item.id}
                    className="border-b border-slate-100 last:border-0 dark:border-slate-800"
                  >
                    <td className="px-2.5 py-1.5 tabular-nums text-slate-500">{index + 1}</td>
                    <td className="min-w-0 px-2.5 py-1.5">
                      <span className="block truncate font-medium text-foreground" title={item.product_name}>
                        {item.product_name}
                      </span>
                      {item.description ? (
                        <span
                          className="mt-0.5 block truncate text-[11px] text-slate-500"
                          title={item.description}
                        >
                          {item.description}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-foreground">
                      {Number.isFinite(item.qty) ? item.qty : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {ctx.note ? (
        <p>
          <span className="font-medium text-slate-500 dark:text-slate-400">Sales note</span>
          <span className="mt-0.5 block whitespace-pre-wrap text-foreground">{ctx.note}</span>
        </p>
      ) : null}

      {error ? (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">
          Showing brief from the request note ({error}).
        </p>
      ) : loading ? (
        <p className="text-[11px] text-slate-500">Refreshing from OVF…</p>
      ) : null}
    </div>
  );
}
