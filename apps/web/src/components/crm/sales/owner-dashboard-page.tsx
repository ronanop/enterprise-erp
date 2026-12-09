"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { UsersRound } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CRM_TABLE_HEAD_CELL,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiClientError, apiClient } from "@/services/api-client";

type OwnerRow = {
  owner_employee_id: string | null;
  owner_name: string;
  owner_code: string | null;
  company_count: number;
  lead_count: number;
  opportunity_count: number;
};

type CompanyRow = {
  id: string;
  account_number: string;
  customer_name: string;
  account_owner_id: string | null;
  owner_name: string;
  status: string;
  created_at: string | null;
  industry: string | null;
};

type OwnerDashboardData = {
  owners: OwnerRow[];
  companies: CompanyRow[];
};

type ColumnKey = "account_number" | "customer_name" | "owner_name" | "status" | "created_at" | "industry";

const ALL_COLUMNS: { key: ColumnKey; label: string }[] = [
  { key: "account_number", label: "Account" },
  { key: "customer_name", label: "Name" },
  { key: "owner_name", label: "Owner" },
  { key: "status", label: "Status" },
  { key: "created_at", label: "Created" },
  { key: "industry", label: "Industry" },
];

function formatDate(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString();
}

export function OwnerDashboardPage() {
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [sortBy, setSortBy] = useState("owner_name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [selectedOwnerId, setSelectedOwnerId] = useState<string | null>(null);
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<ColumnKey[]>(
    ALL_COLUMNS.map((c) => c.key),
  );
  const [data, setData] = useState<OwnerDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient<OwnerDashboardData>("/crm/companies/owner-dashboard", {
        method: "GET",
        query: {
          created_from: createdFrom || undefined,
          created_to: createdTo || undefined,
          owner_employee_id: selectedOwnerId || undefined,
          unassigned_only: unassignedOnly || undefined,
          sort_by: sortBy,
          sort_dir: sortDir,
        },
      });
      setData(res.data ?? { owners: [], companies: [] });
    } catch (err) {
      setData(null);
      setError(err instanceof ApiClientError ? err.message : "Failed to load owner dashboard");
    } finally {
      setLoading(false);
    }
  }, [createdFrom, createdTo, selectedOwnerId, unassignedOnly, sortBy, sortDir]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleDefs = useMemo(
    () => ALL_COLUMNS.filter((c) => visibleColumns.includes(c.key)),
    [visibleColumns],
  );

  function toggleColumn(key: ColumnKey) {
    setVisibleColumns((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) return prev;
        return prev.filter((k) => k !== key);
      }
      return ALL_COLUMNS.map((c) => c.key).filter((k) => k === key || prev.includes(k));
    });
  }

  function moveColumn(from: ColumnKey, to: ColumnKey) {
    setVisibleColumns((prev) => {
      const next = [...prev];
      const i = next.indexOf(from);
      const j = next.indexOf(to);
      if (i < 0 || j < 0) return prev;
      next.splice(i, 1);
      next.splice(j, 0, from);
      return next;
    });
  }

  function selectOwner(ownerId: string | null) {
    setSortBy("customer_name");
    if (ownerId == null) {
      setSelectedOwnerId(null);
      setUnassignedOnly(true);
      return;
    }
    setUnassignedOnly(false);
    setSelectedOwnerId(ownerId);
  }

  function clearOwner() {
    setSelectedOwnerId(null);
    setUnassignedOnly(false);
    setSortBy("owner_name");
  }

  return (
    <CrmPage>
      <PageHeader
        title="Owner Dashboard"
        description="Admin view: owner-wise company counts with drilldown, column manage, and created-date filters."
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <FinanceField label="Account created from">
          <Input
            type="date"
            className="h-8"
            value={createdFrom}
            onChange={(e) => setCreatedFrom(e.target.value)}
          />
        </FinanceField>
        <FinanceField label="Account created to">
          <Input
            type="date"
            className="h-8"
            value={createdTo}
            onChange={(e) => setCreatedTo(e.target.value)}
          />
        </FinanceField>
        <FinanceField label={selectedOwnerId || unassignedOnly ? "Sort companies by" : "Sort owners by"}>
          <FinanceSelect value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            {selectedOwnerId || unassignedOnly ? (
              <>
                <option value="customer_name">Company name</option>
                <option value="account_number">Account</option>
                <option value="owner_name">Owner</option>
                <option value="created_at">Created date</option>
              </>
            ) : (
              <>
                <option value="owner_name">Owner name</option>
                <option value="company_count">Company count</option>
                <option value="lead_count">Lead count</option>
                <option value="opportunity_count">Opportunity count</option>
              </>
            )}
          </FinanceSelect>
        </FinanceField>
        <FinanceField label="Sort direction">
          <FinanceSelect
            value={sortDir}
            onChange={(e) => setSortDir(e.target.value as "asc" | "desc")}
          >
            <option value="asc">Ascending A–Z</option>
            <option value="desc">Descending Z–A</option>
          </FinanceSelect>
        </FinanceField>
      </div>

      <CrmListPanel>
        <div className="flex items-center gap-2 border-b border-border/70 px-4 py-3">
          <UsersRound className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">Owners</h2>
          {(selectedOwnerId || unassignedOnly) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto cursor-pointer"
              onClick={clearOwner}
            >
              Back to all owners
            </Button>
          )}
        </div>
        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <th className={CRM_TABLE_HEAD_CELL}>Owner</th>
                <th className={CRM_TABLE_HEAD_CELL}>Companies</th>
                <th className={CRM_TABLE_HEAD_CELL}>Leads</th>
                <th className={CRM_TABLE_HEAD_CELL}>Opportunities</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              ) : !data?.owners.length ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                    No owners found for these filters.
                  </td>
                </tr>
              ) : (
                data.owners.map((row) => (
                  <tr
                    key={row.owner_employee_id ?? "unassigned"}
                    className="border-b border-border/50 transition-colors duration-200 last:border-0 hover:bg-accent/30"
                  >
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        className="cursor-pointer font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                        onClick={() => selectOwner(row.owner_employee_id)}
                      >
                        {row.owner_name}
                        {row.owner_code ? (
                          <span className="ml-1 text-xs text-muted-foreground">
                            ({row.owner_code})
                          </span>
                        ) : null}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">{row.company_count}</td>
                    <td className="px-4 py-2.5 text-muted-foreground">{row.lead_count}</td>
                    <td className="px-4 py-2.5 text-muted-foreground">{row.opportunity_count}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CrmListPanel>

      {(selectedOwnerId || unassignedOnly) && (
        <div className="mt-4 space-y-3">
          <div className="rounded-xl border border-border/80 bg-card p-3 shadow-sm">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Manage columns
            </p>
            <div className="flex flex-wrap gap-2">
              {ALL_COLUMNS.map((col) => {
                const checked = visibleColumns.includes(col.key);
                return (
                  <label
                    key={col.key}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border/70 px-2 py-1 text-xs transition-colors duration-150 hover:bg-muted/50"
                    draggable={checked}
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", col.key)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const from = e.dataTransfer.getData("text/plain") as ColumnKey;
                      if (from) moveColumn(from, col.key);
                    }}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 cursor-pointer accent-primary"
                      checked={checked}
                      onChange={() => toggleColumn(col.key)}
                    />
                    {col.label}
                  </label>
                );
              })}
            </div>
          </div>

          <CrmListPanel>
            <div className="border-b border-border/70 px-4 py-3">
              <h2 className="text-sm font-semibold">Companies for selected owner</h2>
            </div>
            <div className="erp-scroll overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead>
                  <tr className={CRM_TABLE_HEAD_ROW}>
                    {visibleDefs.map((col) => (
                      <th key={col.key} className={CRM_TABLE_HEAD_CELL}>
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td
                        colSpan={visibleDefs.length}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        Loading companies…
                      </td>
                    </tr>
                  ) : !data?.companies.length ? (
                    <tr>
                      <td
                        colSpan={visibleDefs.length}
                        className="px-4 py-10 text-center text-muted-foreground"
                      >
                        No companies for this owner.
                      </td>
                    </tr>
                  ) : (
                    data.companies.map((row) => (
                      <tr
                        key={row.id}
                        className="border-b border-border/50 transition-colors duration-200 last:border-0 hover:bg-accent/30"
                      >
                        {visibleDefs.map((col) => {
                          let value: ReactNode = "-";
                          if (col.key === "account_number") value = row.account_number || "-";
                          if (col.key === "customer_name") {
                            value = (
                              <Link
                                href={`/crm/companies/${row.id}`}
                                className="cursor-pointer font-medium text-primary hover:underline"
                              >
                                {row.customer_name}
                              </Link>
                            );
                          }
                          if (col.key === "owner_name") value = row.owner_name;
                          if (col.key === "status") value = row.status || "-";
                          if (col.key === "created_at") value = formatDate(row.created_at);
                          if (col.key === "industry") value = row.industry || "-";
                          return (
                            <td key={col.key} className="px-4 py-2.5 text-muted-foreground">
                              {value}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CrmListPanel>
        </div>
      )}
    </CrmPage>
  );
}
