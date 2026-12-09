"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Target } from "lucide-react";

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
import { ApiClientError } from "@/services/api-client";
import { listCrmMemberOptions, type Option } from "@/services/sales-crm-service";
import {
  bulkUpsertSalesTargets,
  currentFiscalYear,
  listSalesTargetComparison,
  type SalesTargetComparison,
} from "@/services/crm-sales-targets-service";

const QUARTERS = ["Q1", "Q2", "Q3", "Q4"] as const;

function formatInr(value: string | number | null | undefined): string {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  if (!Number.isFinite(n)) return "-";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(n);
}

export function SalesTargetsPage() {
  const [fiscalYear, setFiscalYear] = useState(currentFiscalYear());
  const [quarter, setQuarter] = useState<string>("Q1");
  const [members, setMembers] = useState<Option[]>([]);
  const [rows, setRows] = useState<SalesTargetComparison[]>([]);
  const [draftAmounts, setDraftAmounts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importText, setImportText] = useState("");

  const yearOptions = useMemo(() => {
    const base = currentFiscalYear();
    return [base - 1, base, base + 1];
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [comparison, memberOptions] = await Promise.all([
        listSalesTargetComparison({ fiscal_year: fiscalYear, quarter }),
        listCrmMemberOptions().catch(() => [] as Option[]),
      ]);
      // Sales only — drop ISR-looking labels from the picker pool.
      const salesMembers = memberOptions.filter(
        (m) => !/\bisr\b/i.test(m.label) && !/\bisr\b/i.test(m.email || ""),
      );
      setMembers(salesMembers);
      setRows(comparison);

      const drafts: Record<string, string> = {};
      for (const row of comparison) {
        drafts[row.employee_id] = String(Number(row.target_amount || 0));
      }
      for (const m of salesMembers) {
        if (!(m.id in drafts)) drafts[m.id] = "0";
      }
      setDraftAmounts(drafts);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load sales targets");
    } finally {
      setLoading(false);
    }
  }, [fiscalYear, quarter]);

  useEffect(() => {
    void load();
  }, [load]);

  const displayRows = useMemo(() => {
    const byId = new Map(rows.map((r) => [r.employee_id, r]));
    const ids = new Set<string>([...byId.keys(), ...members.map((m) => m.id)]);
    return [...ids].map((id) => {
      const existing = byId.get(id);
      const member = members.find((m) => m.id === id);
      return {
        employee_id: id,
        employee_name: existing?.employee_name || member?.label || id,
        employee_code: existing?.employee_code || null,
        target_amount: draftAmounts[id] ?? String(existing?.target_amount ?? 0),
        achieved_amount: existing?.achieved_amount ?? 0,
        pipeline_amount: existing?.pipeline_amount ?? 0,
        committed_amount: existing?.committed_amount ?? 0,
      };
    });
  }, [rows, members, draftAmounts]);

  async function onSaveAll() {
    setSaving(true);
    setError(null);
    try {
      const items = displayRows
        .map((row) => ({
          employee_id: row.employee_id,
          fiscal_year: fiscalYear,
          quarter,
          target_amount: Number(row.target_amount || 0),
        }))
        .filter((item) => Number.isFinite(item.target_amount));
      await bulkUpsertSalesTargets(items);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to save targets");
    } finally {
      setSaving(false);
    }
  }

  async function onImportCsv() {
    const lines = importText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setError("Paste CSV rows: employee_id,amount");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const items = lines.map((line) => {
        const [employee_id, amount] = line.split(",").map((part) => part.trim());
        return {
          employee_id,
          fiscal_year: fiscalYear,
          quarter,
          target_amount: Number(amount || 0),
        };
      });
      await bulkUpsertSalesTargets(items);
      setImportText("");
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to import targets");
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmPage>
      <PageHeader
        title="Sales Targets"
        description="Admin-only quarterly quotas (Apr–Mar FY). Achieved = OVF shared to SCM (green)."
        actions={
          <Button
            type="button"
            size="sm"
            className="cursor-pointer"
            disabled={saving || loading}
            onClick={() => void onSaveAll()}
          >
            {saving ? "Saving…" : "Save targets"}
          </Button>
        }
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <FinanceField label="Fiscal year">
          <FinanceSelect
            value={String(fiscalYear)}
            onChange={(e) => setFiscalYear(Number(e.target.value))}
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                FY{y}
              </option>
            ))}
          </FinanceSelect>
        </FinanceField>
        <FinanceField label="Quarter">
          <FinanceSelect value={quarter} onChange={(e) => setQuarter(e.target.value)}>
            {QUARTERS.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
          </FinanceSelect>
        </FinanceField>
      </div>

      <CrmListPanel>
        <div className="flex items-center gap-2 border-b border-border/70 px-4 py-3">
          <Target className="size-4 text-primary" />
          <h2 className="text-sm font-semibold">Target vs Achieved / Pipeline / Committed</h2>
        </div>
        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <th className={CRM_TABLE_HEAD_CELL}>Sales person</th>
                <th className={CRM_TABLE_HEAD_CELL}>Target</th>
                <th className={CRM_TABLE_HEAD_CELL}>Achieved (green)</th>
                <th className={CRM_TABLE_HEAD_CELL}>Pipeline</th>
                <th className={CRM_TABLE_HEAD_CELL}>Committed</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                    Loading targets…
                  </td>
                </tr>
              ) : displayRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                    No sales members found.
                  </td>
                </tr>
              ) : (
                displayRows.map((row) => (
                  <tr
                    key={row.employee_id}
                    className="border-b border-border/50 transition-colors duration-200 last:border-0 hover:bg-accent/30"
                  >
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      {row.employee_name}
                      {row.employee_code ? (
                        <span className="ml-1 text-xs text-muted-foreground">
                          ({row.employee_code})
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2.5">
                      <Input
                        type="number"
                        min={0}
                        step="1"
                        className="h-8 w-36"
                        value={draftAmounts[row.employee_id] ?? "0"}
                        onChange={(e) =>
                          setDraftAmounts((prev) => ({
                            ...prev,
                            [row.employee_id]: e.target.value,
                          }))
                        }
                      />
                    </td>
                    <td className="px-4 py-2.5 text-emerald-800">
                      {formatInr(row.achieved_amount)}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {formatInr(row.pipeline_amount)}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {formatInr(row.committed_amount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CrmListPanel>

      <div className="mt-4 rounded-xl border border-border/80 bg-card p-4 shadow-sm">
        <h3 className="text-sm font-semibold">CSV import</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Paste rows as <code>employee_id,amount</code> for the selected FY / quarter.
        </p>
        <textarea
          className="mt-3 min-h-[100px] w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          placeholder={"uuid-1,500000\nuuid-2,750000"}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-3 cursor-pointer"
          disabled={saving || !importText.trim()}
          onClick={() => void onImportCsv()}
        >
          Import CSV
        </Button>
      </div>
    </CrmPage>
  );
}
