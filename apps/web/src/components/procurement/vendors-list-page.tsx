"use client";

import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { FinanceStatusBadge } from "@/components/finance/finance-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { procurementUi } from "@/components/procurement/procurement-ui";
import {
  buildVendorAddressEntriesFromForm,
  emptyVendorFormDraft,
  vendorFormFromOption,
  VendorFormFields,
  type VendorFormDraft,
} from "@/components/procurement/vendor-form-fields";
import { VendorImportDialog } from "@/components/procurement/vendor-import-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  createVendorOption,
  deleteVendorOptions,
  formatInr,
  invalidateProcurementListCache,
  listPurchaseOrders,
  listVendorOptions,
  peekPurchaseOrdersFromCache,
  peekVendorOptionsFromCache,
  resolveVendorOrgScope,
  updateVendorOption,
  type ProcOrder,
  type VendorOption,
} from "@/services/procurement-service";

type VendorPoSummary = {
  count: number;
  totalAmount: number;
  orders: ProcOrder[];
};

function cleanVendorAddress(value: string): string {
  const parts = value
    .split(",")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return parts.join(", ");
}

function groupOrdersByVendor(orders: ProcOrder[]): Record<string, VendorPoSummary> {
  const map: Record<string, VendorPoSummary> = {};
  for (const order of orders) {
    const key = order.vendor_id;
    if (!map[key]) {
      map[key] = { count: 0, totalAmount: 0, orders: [] };
    }
    map[key].count += 1;
    map[key].totalAmount += Number(order.total_amount) || 0;
    map[key].orders.push(order);
  }
  for (const summary of Object.values(map)) {
    summary.orders.sort((a, b) => String(b.document_date).localeCompare(String(a.document_date)));
  }
  return map;
}

export function VendorsListPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editVendorId = searchParams.get("edit")?.trim() || "";
  const cachedVendorsOnMount = peekVendorOptionsFromCache();
  const [rows, setRows] = useState<VendorOption[]>(() =>
    cachedVendorsOnMount
      ? [...cachedVendorsOnMount].sort((a, b) =>
          a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
        )
      : [],
  );
  const [orders, setOrders] = useState<ProcOrder[]>(() => peekPurchaseOrdersFromCache() ?? []);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(() => cachedVendorsOnMount === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [orgScope, setOrgScope] = useState<{ company_id: string; branch_id: string } | null>(null);
  const [expandedVendorId, setExpandedVendorId] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [editing, setEditing] = useState<VendorOption | null>(null);
  const [draft, setDraft] = useState<VendorFormDraft>(emptyVendorFormDraft());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[] | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const openedEditFromQueryRef = useRef<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    if (force) invalidateProcurementListCache();
    const hadInstant = !force && peekVendorOptionsFromCache() !== null;
    if (!hadInstant) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const [vendors, scope, purchaseOrders] = await Promise.all([
        listVendorOptions(),
        resolveVendorOrgScope().catch(() => null),
        listPurchaseOrders().catch(() => [] as ProcOrder[]),
      ]);
      setRows(
        [...vendors].sort((a, b) =>
          a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
        ),
      );
      setOrgScope(scope);
      setOrders(purchaseOrders);
    } catch (err) {
      if (!hadInstant) {
        setRows([]);
        setOrders([]);
      }
      setError(formatApiError(err, "Failed to load vendors"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const poByVendor = useMemo(() => groupOrdersByVendor(orders), [orders]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const contact = [row.contactFirstName, row.contactLastName]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return (
        row.label.toLowerCase().includes(q) ||
        contact.includes(q) ||
        (row.email || "").toLowerCase().includes(q)
      );
    });
  }, [rows, query]);

  const selectedVisibleCount = useMemo(
    () => filtered.filter((row) => selectedIds.has(row.id)).length,
    [filtered, selectedIds],
  );
  const allVisibleSelected = filtered.length > 0 && selectedVisibleCount === filtered.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  useEffect(() => {
    setSelectedIds((current) => {
      const valid = new Set(rows.map((row) => row.id));
      const next = new Set([...current].filter((id) => valid.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [rows]);

  function openAddDialog() {
    setEditing(null);
    setDialogError(null);
    setDraft(emptyVendorFormDraft());
    setDialogOpen(true);
  }

  function openEditDialog(row: VendorOption) {
    setEditing(row);
    setDialogError(null);
    setDraft(vendorFormFromOption(row));
    setDialogOpen(true);
  }

  useEffect(() => {
    if (!editVendorId || loading || rows.length === 0) return;
    if (openedEditFromQueryRef.current === editVendorId) return;
    const match = rows.find((row) => row.id === editVendorId);
    if (!match) return;
    openedEditFromQueryRef.current = editVendorId;
    openEditDialog(match);
    router.replace("/procurement/vendors", { scroll: false });
  }, [editVendorId, loading, rows, router]);

  function closeDialog() {
    setDialogOpen(false);
    setDialogBusy(false);
    setDialogError(null);
    setEditing(null);
  }

  function upsertRow(next: VendorOption) {
    setRows((current) =>
      [...current.filter((row) => row.id !== next.id), next].sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
      ),
    );
  }

  function toggleSelected(vendorId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(vendorId)) next.delete(vendorId);
      else next.add(vendorId);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) {
        for (const row of filtered) next.delete(row.id);
      } else {
        for (const row of filtered) next.add(row.id);
      }
      return next;
    });
  }

  function openDeleteDialog(ids: string[]) {
    if (ids.length === 0) return;
    setDeleteError(null);
    setPendingDeleteIds(ids);
  }

  async function confirmDelete() {
    if (!pendingDeleteIds || pendingDeleteIds.length === 0) return;
    const removing = pendingDeleteIds;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteVendorOptions(removing);
      const removed = new Set(removing);
      setRows((current) => current.filter((row) => !removed.has(row.id)));
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const id of removing) next.delete(id);
        return next;
      });
      setExpandedVendorId((current) => (current && removed.has(current) ? null : current));
      setPendingDeleteIds(null);
    } catch (err) {
      setDeleteError(formatApiError(err, "Failed to delete vendors"));
    } finally {
      setDeleteBusy(false);
    }
  }

  function toggleExpanded(vendorId: string) {
    setExpandedVendorId((current) => (current === vendorId ? null : vendorId));
  }

  async function ensureOrgScope() {
    let scope = orgScope;
    if (!scope) {
      scope = await resolveVendorOrgScope().catch(() => null);
      if (scope) setOrgScope(scope);
    }
    return scope;
  }

  async function saveVendor() {
    const name = draft.vendorName.trim();
    const addressEntries = buildVendorAddressEntriesFromForm(draft);

    setDialogBusy(true);
    setDialogError(null);
    try {
      if (editing) {
        if (editing.version == null) {
          setDialogError("Missing vendor version - refresh and try again.");
          return;
        }
        const updated = await updateVendorOption({
          vendor_id: editing.id,
          version: editing.version,
          vendor_name: name,
          vendor_type: draft.vendorType,
          tax_number: addressEntries[0]?.gstNumber || null,
          addressEntries,
          email: draft.email,
          mobile: draft.mobile,
          contactFirstName: draft.contactFirstName,
          contactLastName: draft.contactLastName,
          documents: draft.documents,
        });
        upsertRow({
          ...updated,
          vendorCode: updated.vendorCode || editing.vendorCode,
        });
      } else {
        const scope = await ensureOrgScope();
        if (!scope?.company_id || !scope?.branch_id) {
          setDialogError("Could not resolve company/branch to create a vendor.");
          return;
        }
        const created = await createVendorOption({
          vendor_name: name,
          company_id: scope.company_id,
          branch_id: scope.branch_id,
          addressEntries,
          vendor_type: draft.vendorType,
          email: draft.email,
          mobile: draft.mobile,
          contactFirstName: draft.contactFirstName,
          contactLastName: draft.contactLastName,
          documents: draft.documents,
        });
        upsertRow(created);
      }
      closeDialog();
    } catch (err) {
      setDialogError(
        formatApiError(
          err,
          editing ? "Failed to update vendor" : "Failed to create vendor",
        ),
      );
    } finally {
      setDialogBusy(false);
    }
  }

  return (
    <div className={procurementUi.page}>
      <PageHeader
        title="Vendors"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => setImportOpen(true)}
            >
              <Upload className="mr-1.5 size-3.5" />
              Import vendors
            </Button>
            <Button
              type="button"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={openAddDialog}
            >
              <Plus className="mr-1.5 size-3.5" />
              Add vendor
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => void load(true)}
              disabled={loading && rows.length === 0}
            >
              <RefreshCw
                className={cn(
                  "mr-1.5 size-3.5",
                  (loading || refreshing) && "animate-spin",
                )}
              />
              Refresh
            </Button>
          </div>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-muted-foreground">
              {filtered.length} vendors
              {selectedIds.size > 0 ? ` · ${selectedIds.size} selected` : ""}
            </p>
            {selectedIds.size > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="cursor-pointer transition-colors duration-200"
                onClick={() =>
                  openDeleteDialog(rows.map((row) => row.id).filter((id) => selectedIds.has(id)))
                }
              >
                <Trash2 className="mr-1.5 size-3.5" />
                Delete selected
              </Button>
            ) : null}
          </div>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by vendor or email…"
            aria-label="Search by vendor or email"
            className="h-8 max-w-xs shadow-none"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] text-left text-sm">
            <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2 font-medium">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    className="size-4 cursor-pointer accent-[#0369A1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0369A1]/40"
                    checked={allVisibleSelected}
                    disabled={filtered.length === 0}
                    aria-label="Select all vendors"
                    onChange={toggleAllVisible}
                  />
                </th>
                <th className="w-10 px-3 py-2 font-medium" />
                <th className="px-3 py-2 font-medium">S.No</th>
                <th className="px-3 py-2 font-medium">Vendor name</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Address</th>
                <th className="px-3 py-2 font-medium">POs</th>
                <th className="px-3 py-2 font-medium">Total PO amount</th>
                <th className="px-3 py-2 font-medium">Edit</th>
                <th className="px-3 py-2 font-medium">Delete</th>
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                    Loading vendors…
                  </td>
                </tr>
              ) : null}
              {!loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">
                    No vendors yet. Use Add vendor or Import vendors.
                  </td>
                </tr>
              ) : null}
              {filtered.map((row, index) => {
                const summary = poByVendor[row.id];
                const poCount = summary?.count ?? 0;
                const poTotal = summary?.totalAmount ?? 0;
                const expanded = expandedVendorId === row.id;
                const addresses = row.addresses
                  .map((address) => cleanVendorAddress(address))
                  .filter(Boolean);
                const primaryAddress = addresses[0] || cleanVendorAddress(row.address);
                const addressLabel =
                  addresses.length > 1
                    ? `${primaryAddress} (+${addresses.length - 1} more)`
                    : primaryAddress || "-";
                return (
                  <Fragment key={row.id}>
                    <tr
                      className={cn(
                        "border-b border-border/70 transition-colors duration-150 hover:bg-muted/30",
                        selectedIds.has(row.id) && "bg-sky-50/80",
                      )}
                    >
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          className="size-4 cursor-pointer accent-[#0369A1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0369A1]/40"
                          checked={selectedIds.has(row.id)}
                          aria-label={`Select ${row.label}`}
                          onChange={() => toggleSelected(row.id)}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <button
                          type="button"
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                          disabled={poCount === 0}
                          aria-expanded={expanded}
                          aria-label={
                            poCount === 0
                              ? "No purchase orders"
                              : expanded
                                ? "Hide purchase orders"
                                : "Show purchase orders"
                          }
                          onClick={() => toggleExpanded(row.id)}
                        >
                          {expanded ? (
                            <ChevronDown className="size-4" />
                          ) : (
                            <ChevronRight className="size-4" />
                          )}
                        </button>
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">{index + 1}</td>
                      <td className="px-3 py-2 font-medium">{row.label}</td>
                      <td className="px-3 py-2 capitalize">{row.vendorType || "-"}</td>
                      <td className="max-w-[280px] px-3 py-2">
                        <div
                          className="truncate"
                          title={addresses.join(" | ") || primaryAddress || undefined}
                        >
                          {addressLabel}
                        </div>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {poCount > 0 ? (
                          <button
                            type="button"
                            className="cursor-pointer font-medium text-[#0369A1] underline-offset-2 transition-colors duration-150 hover:underline"
                            onClick={() => toggleExpanded(row.id)}
                          >
                            {poCount}
                          </button>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {poCount > 0 ? formatInr(poTotal) : "-"}
                      </td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          className={cn(
                            buttonVariants({ size: "sm", variant: "outline" }),
                            "cursor-pointer gap-1.5 transition-colors duration-200",
                          )}
                          onClick={() => openEditDialog(row)}
                        >
                          <Pencil className="size-3.5" />
                          Edit
                        </button>
                      </td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          className={cn(
                            buttonVariants({ size: "sm", variant: "destructive" }),
                            "cursor-pointer gap-1.5 transition-colors duration-200",
                          )}
                          onClick={() => openDeleteDialog([row.id])}
                        >
                          <Trash2 className="size-3.5" />
                          Delete
                        </button>
                      </td>
                    </tr>
                    {expanded && summary ? (
                      <tr className="border-b border-border/70 bg-muted/20">
                        <td colSpan={10} className="px-3 py-3">
                          <div className="rounded-md border border-border bg-card">
                            <div className="border-b border-border px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                              Purchase orders with {row.label}
                            </div>
                            <div className="overflow-x-auto">
                              <table className="w-full min-w-[880px] text-left text-sm">
                                <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                                  <tr>
                                    <th className="px-3 py-2 font-medium">Company PO #</th>
                                    <th className="px-3 py-2 font-medium">Date</th>
                                    <th className="px-3 py-2 font-medium">Customer</th>
                                    <th className="px-3 py-2 font-medium">Amount</th>
                                    <th className="px-3 py-2 font-medium">PO status</th>
                                    <th className="px-3 py-2 font-medium">Lines</th>
                                    <th className="px-3 py-2 font-medium">Open</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {summary.orders.map((po) => (
                                    <tr key={po.id} className="border-b border-border/60 last:border-0">
                                      <td className="px-3 py-2 font-medium tabular-nums">
                                        {po.company_po_number || po.document_number}
                                      </td>
                                      <td className="px-3 py-2 tabular-nums">{po.document_date || "-"}</td>
                                      <td className="px-3 py-2">{po.customer_name || "-"}</td>
                                      <td className="px-3 py-2 tabular-nums">
                                        {formatInr(po.total_amount)}
                                      </td>
                                      <td className="px-3 py-2">
                                        <FinanceStatusBadge status={po.status} />
                                      </td>
                                      <td className="px-3 py-2 tabular-nums">
                                        {(po.lines || []).length}
                                      </td>
                                      <td className="px-3 py-2">
                                        <Link
                                          href={`/procurement/orders/${po.id}`}
                                          className={cn(
                                            buttonVariants({ size: "sm", variant: "outline" }),
                                            "cursor-pointer transition-colors duration-200",
                                          )}
                                        >
                                          Open
                                        </Link>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmDialog
        open={dialogOpen}
        title={editing ? "Edit vendor" : "Add vendor"}
        description={
          editing
            ? "Update contact, addresses, GST, documents, and supply details."
            : "Enter any contact, vendor, document, or address details. Nothing on this form is required."
        }
        confirmLabel={editing ? "Save changes" : "Save vendor"}
        busy={dialogBusy}
        contentClassName="max-w-2xl max-h-[85vh] overflow-y-auto p-6"
        onConfirm={() => void saveVendor()}
        onCancel={closeDialog}
      >
        <div className="mt-4 space-y-4">
          {!editing ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
              <p className="text-xs text-muted-foreground">
                Add many vendors from one Excel file.
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="cursor-pointer transition-colors duration-200"
                disabled={dialogBusy}
                onClick={() => {
                  closeDialog();
                  setImportOpen(true);
                }}
              >
                <Upload className="mr-1.5 size-3.5" />
                Import vendors
              </Button>
            </div>
          ) : null}
          {dialogError ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
              {dialogError}
            </p>
          ) : null}
          <VendorFormFields
            value={draft}
            onChange={setDraft}
            disabled={dialogBusy}
            markRequired={false}
          />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={pendingDeleteIds != null}
        title={(pendingDeleteIds?.length ?? 0) > 1 ? "Delete vendors" : "Delete vendor"}
        description={(() => {
          const ids = pendingDeleteIds ?? [];
          if (ids.length === 0) return undefined;
          if (ids.length === 1) {
            const name = rows.find((row) => row.id === ids[0])?.label ?? "this vendor";
            const poCount = poByVendor[ids[0]]?.count ?? 0;
            return poCount > 0
              ? `${name} has ${poCount} linked purchase orders. The vendor leaves this list. Those purchase orders stay on record.`
              : `Remove ${name} from the vendor list.`;
          }
          const withOrders = ids.filter((id) => (poByVendor[id]?.count ?? 0) > 0).length;
          return withOrders > 0
            ? `Remove ${ids.length} vendors from the list. ${withOrders} of them have purchase orders, and those orders stay on record.`
            : `Remove ${ids.length} vendors from the list.`;
        })()}
        confirmLabel={
          (pendingDeleteIds?.length ?? 0) > 1
            ? `Delete ${pendingDeleteIds?.length} vendors`
            : "Delete vendor"
        }
        tone="destructive"
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (deleteBusy) return;
          setPendingDeleteIds(null);
          setDeleteError(null);
        }}
      >
        {deleteError ? (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
            {deleteError}
          </p>
        ) : null}
      </ConfirmDialog>

      <VendorImportDialog
        open={importOpen}
        resolveScope={ensureOrgScope}
        onCancel={() => setImportOpen(false)}
        onImported={(created) => {
          for (const vendor of created) upsertRow(vendor);
        }}
      />
    </div>
  );
}
