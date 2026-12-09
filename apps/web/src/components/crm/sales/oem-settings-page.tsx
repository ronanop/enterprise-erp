"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Package, Plus, Trash2 } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CrmSerialTd,
  CrmSerialTh,
  CRM_TABLE_HEAD_CELL,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LEAD_OEM_OPTIONS } from "@/lib/crm/lead-oem-options";
import { ApiClientError } from "@/services/api-client";
import {
  createOem,
  deleteOem,
  listOems,
  seedOemStock,
  updateOem,
  type Oem,
} from "@/services/sales-crm-service";

export function OemSettingsPage() {
  const [rows, setRows] = useState<Oem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listOems();
      setRows(data);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load OEMs");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (row) =>
        row.oem_name.toLowerCase().includes(q) ||
        row.oem_code.toLowerCase().includes(q) ||
        (row.status || "").toLowerCase().includes(q),
    );
  }, [rows, query]);

  async function onAdd() {
    const name = newName.trim();
    if (!name) {
      setError("OEM name is required");
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const created = await createOem({ oem_name: name, status: "active" });
      setNewName("");
      setQuery("");
      setRows((prev) => {
        if (prev.some((row) => row.id === created.id)) return prev;
        return [...prev, created].sort((a, b) =>
          a.oem_name.localeCompare(b.oem_name, undefined, { sensitivity: "base" }),
        );
      });
      setMessage(`Added "${created.oem_name}".`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to add OEM");
    } finally {
      setSaving(false);
    }
  }

  async function onToggleStatus(row: Oem) {
    const next = (row.status || "").toLowerCase() === "active" ? "inactive" : "active";
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await updateOem(row.id, { status: next });
      setMessage(`${row.oem_name} marked ${next}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update OEM");
    } finally {
      setSaving(false);
    }
  }

  async function onRemove(row: Oem) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await deleteOem(row.id);
      setMessage(`Removed "${row.oem_name}".`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to remove OEM");
    } finally {
      setSaving(false);
    }
  }

  async function onImportStock() {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const result = await seedOemStock(LEAD_OEM_OPTIONS);
      setMessage(
        `Imported stock list: ${result.created} added, ${result.skipped} already present.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to import stock OEMs");
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmPage>
      <PageHeader
        title="OEM Settings"
        description="Manage the OEM master list used on every new lead. Duplicates are blocked."
        icon={Package}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer"
            disabled={saving || loading}
            onClick={() => void onImportStock()}
          >
            Import stock list
          </Button>
        }
      />

      {error ? <CrmErrorBanner message={error} /> : null}
      {message ? (
        <p className="rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-sm text-foreground">
          {message}
        </p>
      ) : null}

      <CrmListPanel>
        <div className="flex flex-col gap-3 border-b border-border/70 p-3 sm:flex-row sm:items-end sm:justify-between sm:p-4">
          <div className="flex min-w-0 flex-1 flex-col gap-2 sm:max-w-md">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="oem-settings-search">
              Search
            </label>
            <Input
              id="oem-settings-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search OEM name or code…"
              className="cursor-text"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2 sm:max-w-lg sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1 space-y-2">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="oem-settings-new">
                Add OEM
              </label>
              <Input
                id="oem-settings-new"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="e.g. Cisco"
                disabled={saving}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void onAdd();
                  }
                }}
              />
            </div>
            <Button
              type="button"
              size="sm"
              className="cursor-pointer sm:mb-0.5"
              disabled={saving || !newName.trim()}
              onClick={() => void onAdd()}
            >
              <Plus className="size-3.5" aria-hidden />
              Add
            </Button>
          </div>
        </div>

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <CrmSerialTh />
                <th className={CRM_TABLE_HEAD_CELL}>OEM name</th>
                <th className={CRM_TABLE_HEAD_CELL}>Code</th>
                <th className={CRM_TABLE_HEAD_CELL}>Status</th>
                <th className={`${CRM_TABLE_HEAD_CELL} w-40 text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    No OEMs yet. Add names above or import the stock list so leads can pick from
                    this master list.
                  </td>
                </tr>
              ) : (
                filtered.map((row, index) => {
                  const active = (row.status || "").toLowerCase() === "active";
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-border/50 last:border-0 hover:bg-accent/30"
                    >
                      <CrmSerialTd index={index} />
                      <td className="px-4 py-2.5 font-medium text-foreground">{row.oem_name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                        {row.oem_code}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={
                            active
                              ? "text-xs font-medium text-emerald-700"
                              : "text-xs font-medium text-muted-foreground"
                          }
                        >
                          {active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="cursor-pointer"
                            disabled={saving}
                            onClick={() => void onToggleStatus(row)}
                          >
                            {active ? "Deactivate" : "Activate"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="cursor-pointer text-muted-foreground hover:text-destructive"
                            disabled={saving}
                            aria-label={`Remove ${row.oem_name}`}
                            onClick={() => void onRemove(row)}
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </CrmListPanel>
    </CrmPage>
  );
}
