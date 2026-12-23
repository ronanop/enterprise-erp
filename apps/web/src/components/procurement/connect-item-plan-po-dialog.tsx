"use client";

import { useEffect, useMemo, useState } from "react";

import { purchaseOrderEligibleToConnectFromItemPlan } from "@/components/procurement/connect-po-ovf-dialog";
import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { formatApiError } from "@/services/api-client";
import {
  connectPurchaseOrderToOvf,
  getPurchaseOrder,
  listPurchaseOrders,
  type ProcOrder,
  type VendorOption,
} from "@/services/procurement-service";
import { normalizeIndianState } from "@/utils/indian-states";
import { itemPlanRowOpenForConnect, type OvfItemPlanSplitRow } from "@/utils/ovf-stock";
import { matchVendorForPlanRow } from "@/utils/vendor-oem-match";

function poDisplayNumber(order: ProcOrder): string {
  return (
    (order.company_po_number || "").trim() ||
    (order.document_number || "").trim() ||
    order.id
  );
}

function poVendorState(order: ProcOrder): string {
  return normalizeIndianState(order.source_of_supply) || "—";
}

function poVendorName(
  order: ProcOrder,
  vendors: VendorOption[],
): string {
  const fromOrder = (order.vendor_name || "").trim();
  if (fromOrder) return fromOrder;
  const matched = matchVendorForPlanRow(vendors, {
    vendorId: order.vendor_id,
    name: order.vendor_name,
    state: order.source_of_supply,
  });
  return (matched?.label || "").trim() || "—";
}

function lineAvailableQty(row: OvfItemPlanSplitRow): number {
  const qty = Number(row.qty);
  return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

function defaultConnectQty(row: OvfItemPlanSplitRow): number {
  const available = lineAvailableQty(row);
  const preferred = Number(row.create_qty);
  if (Number.isFinite(preferred) && preferred > 0) {
    return Math.min(preferred, available);
  }
  return available;
}

function formatLineQty(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(Number(value.toFixed(4)));
}

function parseConnectQty(raw: string, max: number): number {
  const cleaned = raw.trim();
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(max, parsed);
}

export type ConnectItemPlanLineQty = {
  rowId: string;
  qty: number;
};

type Props = {
  open: boolean;
  ovfId: string;
  row: OvfItemPlanSplitRow | null;
  planRows: OvfItemPlanSplitRow[];
  vendors: VendorOption[];
  onHold: boolean;
  onClose: () => void;
  onConnected: (payload: {
    order: ProcOrder;
    lines: ConnectItemPlanLineQty[];
    vendorName: string;
    vendorId: string | null;
    vendorState: string | null;
  }) => void;
};

export function ConnectItemPlanPoDialog({
  open,
  ovfId,
  row,
  planRows,
  vendors,
  onHold: _onHold,
  onClose,
  onConnected,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orders, setOrders] = useState<ProcOrder[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<ProcOrder | null>(null);
  const [selectedQty, setSelectedQty] = useState<Record<string, number>>({});
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({});

  const openLines = useMemo(
    () => planRows.filter((current) => itemPlanRowOpenForConnect(current)),
    [planRows],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedId("");
    setDetail(null);
    setError(null);
    const initial: Record<string, number> = {};
    if (row && itemPlanRowOpenForConnect(row)) {
      initial[row.id] = defaultConnectQty(row);
    }
    setSelectedQty(initial);
    setQtyDraft({});
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const rows = await listPurchaseOrders({ force: true });
        if (cancelled) return;
        const eligible = rows
          .filter((item) => purchaseOrderEligibleToConnectFromItemPlan(item))
          .sort((a, b) =>
            poDisplayNumber(b).localeCompare(poDisplayNumber(a), undefined, {
              numeric: true,
              sensitivity: "base",
            }),
          );
        setOrders(eligible);
      } catch (err) {
        if (!cancelled) {
          setOrders([]);
          setError(formatApiError(err, "Could not load purchase orders"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, ovfId, row]);

  useEffect(() => {
    if (!open || !selectedId) {
      setDetail(null);
      return;
    }
    const cached = orders.find((item) => item.id === selectedId) || null;
    setDetail(cached);
    let cancelled = false;
    void (async () => {
      try {
        const full = await getPurchaseOrder(selectedId);
        if (!cancelled) setDetail(full);
      } catch {
        /* list row is enough for vendor/state preview */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, selectedId, orders]);

  const options = useMemo(
    () =>
      orders.map((item) => ({
        value: item.id,
        label: poDisplayNumber(item),
        description: [poVendorName(item, vendors), poVendorState(item)]
          .filter((part) => part && part !== "—")
          .join(" · "),
      })),
    [orders, vendors],
  );

  const selectedLines = useMemo(
    () =>
      openLines
        .filter((current) => selectedQty[current.id] != null)
        .map((current) => ({
          rowId: current.id,
          qty: parseConnectQty(
            qtyDraft[current.id] ?? String(selectedQty[current.id] ?? 0),
            lineAvailableQty(current),
          ),
        })),
    [openLines, selectedQty, qtyDraft],
  );

  const allOpenSelected =
    openLines.length > 0 && openLines.every((current) => selectedQty[current.id] != null);

  const confirmDisabled =
    saving ||
    loading ||
    !selectedId ||
    !detail ||
    !row ||
    selectedLines.length === 0 ||
    selectedLines.some((line) => line.qty <= 0);

  function toggleLine(line: OvfItemPlanSplitRow) {
    setSelectedQty((prev) => {
      const next = { ...prev };
      if (next[line.id] != null) {
        delete next[line.id];
      } else {
        next[line.id] = defaultConnectQty(line);
      }
      return next;
    });
    setQtyDraft((prev) => {
      if (!(line.id in prev)) return prev;
      const next = { ...prev };
      delete next[line.id];
      return next;
    });
  }

  function selectAllOpen() {
    const next: Record<string, number> = {};
    for (const line of openLines) {
      next[line.id] = defaultConnectQty(line);
    }
    setSelectedQty(next);
    setQtyDraft({});
  }

  function clearLineSelection() {
    setSelectedQty({});
    setQtyDraft({});
  }

  return (
    <ConfirmDialog
      open={open}
      title="Connect existing PO"
      description="Pick a purchase order that was created without an OVF and already passed Management approval. Draft and pending-approval POs are not listed."
      confirmLabel="Connect"
      cancelLabel="Don't connect"
      busy={saving || loading}
      confirmDisabled={confirmDisabled}
      contentClassName="max-w-xl"
      onCancel={() => {
        if (saving) return;
        onClose();
      }}
      onConfirm={() => {
        if (!row || !selectedId || !detail || saving) return;
        const lines = selectedLines.filter((line) => line.qty > 0);
        if (lines.length === 0) return;
        setSaving(true);
        setError(null);
        void (async () => {
          try {
            const updated = await connectPurchaseOrderToOvf(selectedId, ovfId);
            const vendor = matchVendorForPlanRow(vendors, {
              vendorId: updated.vendor_id,
              name: updated.vendor_name,
              state: updated.source_of_supply,
            });
            const vendorState =
              normalizeIndianState(updated.source_of_supply) || null;
            onConnected({
              order: updated,
              lines,
              vendorName: poVendorName(updated, vendors),
              vendorId: updated.vendor_id || vendor?.id || null,
              vendorState,
            });
            onClose();
          } catch (err) {
            setError(formatApiError(err, "Could not connect this PO to the OVF"));
          } finally {
            setSaving(false);
          }
        })();
      }}
    >
      <div className="space-y-4">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor="item-plan-connect-po" className="text-xs font-medium text-foreground">
            Purchase order
          </label>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading issued POs…</p>
          ) : options.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No issued purchase orders without an OVF are available to connect.
            </p>
          ) : (
            <SearchableSelect
              value={selectedId}
              onChange={setSelectedId}
              options={options}
              placeholder="Select PO number"
              searchPlaceholder="Search PO number…"
              allowCustomValue={false}
            />
          )}
        </div>

        {detail ? (
          <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border/80 bg-muted/40 px-3 py-2.5 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Vendor name
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">{poVendorName(detail, vendors)}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Distributor state
              </dt>
              <dd className="mt-0.5 font-medium text-foreground">{poVendorState(detail)}</dd>
            </div>
          </dl>
        ) : null}

        <fieldset className="space-y-2">
          <legend className="flex w-full flex-wrap items-center justify-between gap-2 text-xs font-medium text-foreground">
            <span>PR line items</span>
            {openLines.length > 0 ? (
              <span className="flex items-center gap-2 font-normal">
                <button
                  type="button"
                  className="cursor-pointer text-[11px] font-medium text-sky-800 underline-offset-2 transition-colors duration-200 hover:text-sky-950 hover:underline"
                  onClick={allOpenSelected ? clearLineSelection : selectAllOpen}
                >
                  {allOpenSelected ? "Clear selection" : "Select all open lines"}
                </button>
              </span>
            ) : null}
          </legend>
          {openLines.length === 0 ? (
            <p className="text-sm text-muted-foreground">No open line items need a purchase order.</p>
          ) : (
            <ul className="space-y-1.5">
              {openLines.map((line) => {
                const checked = selectedQty[line.id] != null;
                const available = lineAvailableQty(line);
                const qtyValue = qtyDraft[line.id] ?? String(selectedQty[line.id] ?? "");
                const parsed = parseConnectQty(qtyValue, available);
                const limited = checked && parsed > 0 && parsed < available;
                return (
                  <li key={line.id}>
                    <div
                      className={`rounded-md border px-3 py-2.5 transition-colors duration-200 ${
                        checked
                          ? "border-primary/40 bg-accent/50"
                          : "border-border hover:bg-muted/40"
                      }`}
                    >
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <input
                          type="checkbox"
                          className="mt-0.5 cursor-pointer accent-primary"
                          checked={checked}
                          onChange={() => toggleLine(line)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium leading-snug">
                            {line.product_name || "Line item"}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            Line qty {formatLineQty(available)}
                            {limited ? ` · connecting ${formatLineQty(parsed)}` : ""}
                          </span>
                        </span>
                      </label>
                      {checked ? (
                        <div className="mt-2 ml-6 flex flex-wrap items-center gap-2">
                          <label
                            htmlFor={`item-plan-connect-qty-${line.id}`}
                            className="text-[11px] font-medium text-muted-foreground"
                          >
                            Connect qty
                          </label>
                          <Input
                            id={`item-plan-connect-qty-${line.id}`}
                            type="text"
                            inputMode="decimal"
                            value={qtyValue}
                            onChange={(event) => {
                              const cleaned = event.target.value.replace(/[^\d.]/g, "");
                              setQtyDraft((prev) => ({ ...prev, [line.id]: cleaned }));
                              setSelectedQty((prev) => ({
                                ...prev,
                                [line.id]: parseConnectQty(cleaned, available),
                              }));
                            }}
                            className="h-8 w-24 text-xs"
                            aria-label={`Connect quantity for ${line.product_name}`}
                          />
                          <button
                            type="button"
                            className="cursor-pointer text-[11px] font-medium text-sky-800 underline-offset-2 transition-colors duration-200 hover:text-sky-950 hover:underline"
                            onClick={() => {
                              setSelectedQty((prev) => ({ ...prev, [line.id]: available }));
                              setQtyDraft((prev) => {
                                const next = { ...prev };
                                delete next[line.id];
                                return next;
                              });
                            }}
                          >
                            Use all qty
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Tick the PR lines this SPO should cover. Leave quantity at the line total for the full
            amount, or enter a limited quantity — leftover qty stays on the item plan.
          </p>
        </fieldset>

        {detail ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Connect {poDisplayNumber(detail)} to this OVF? Opening the line will show that
            purchase order.
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
