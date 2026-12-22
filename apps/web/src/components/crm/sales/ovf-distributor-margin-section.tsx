"use client";

import { useEffect, useState } from "react";
import { Layers, Plus, Trash2 } from "lucide-react";

import { CRM_TABLE_HEAD_CELL, CRM_TABLE_HEAD_ROW, CrmSection } from "@/components/crm/crm-ui";
import { FinanceField } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatApiError } from "@/services/api-client";
import {
  updateOvf,
  type Ovf,
  type OvfDistributorMarginRow,
} from "@/services/sales-crm-service";

function emptyMarginRow(): OvfDistributorMarginRow {
  return { name: "", margin_pct: null, margin_amount: null, notes: "" };
}

function normalizeMargins(rows: OvfDistributorMarginRow[] | undefined): OvfDistributorMarginRow[] {
  const source = rows?.length ? rows : [emptyMarginRow()];
  return source.map((row) => ({
    name: row.name ?? "",
    margin_pct: row.margin_pct ?? null,
    margin_amount: row.margin_amount ?? null,
    notes: row.notes ?? "",
  }));
}

function serializeMargins(rows: OvfDistributorMarginRow[]): OvfDistributorMarginRow[] {
  return rows
    .map((row) => ({
      name: row.name.trim(),
      margin_pct: row.margin_pct != null ? Number(row.margin_pct) : null,
      margin_amount: row.margin_amount != null ? Number(row.margin_amount) : null,
      notes: row.notes?.trim() || null,
    }))
    .filter((row) => row.name);
}

type Props = {
  ovf: Ovf | null;
  onSaved?: (ovf: Ovf) => void;
  disabled?: boolean;
};

export function OvfDistributorMarginSection({ ovf, onSaved, disabled }: Props) {
  const [rows, setRows] = useState<OvfDistributorMarginRow[]>(() => normalizeMargins(ovf?.distributor_margins));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(normalizeMargins(ovf?.distributor_margins));
  }, [ovf?.id, ovf?.distributor_margins, ovf?.version]);

  const displayRows = rows.length > 0 ? rows : [emptyMarginRow()];
  const canSave = Boolean(ovf?.id) && !disabled && !saving;

  function updateRow(index: number, patch: Partial<OvfDistributorMarginRow>) {
    setRows(displayRows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function addRow() {
    setRows([...displayRows, emptyMarginRow()]);
  }

  function removeRow(index: number) {
    if (displayRows.length <= 1) {
      setRows([emptyMarginRow()]);
      return;
    }
    setRows(displayRows.filter((_, i) => i !== index));
  }

  async function onSave() {
    if (!ovf?.id) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateOvf(ovf.id, {
        distributor_margins: serializeMargins(displayRows),
        version: ovf.version,
      });
      setRows(normalizeMargins(updated.distributor_margins));
      onSaved?.(updated);
    } catch (err) {
      setError(formatApiError(err, "Failed to save distributor margins"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmSection
      title="Distributor Margins"
      icon={Layers}
      actions={
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="cursor-pointer"
          disabled={!canSave}
          onClick={() => void onSave()}
        >
          {saving ? "Saving…" : "Save margins"}
        </Button>
      }
    >
      {!ovf?.id ? (
        <p className="mb-3 text-xs text-muted-foreground">
          Save the OVF draft first to record distributor margins.
        </p>
      ) : null}
      {error ? <p className="mb-3 text-xs font-medium text-red-600">{error}</p> : null}
      <div className="erp-scroll overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <thead>
            <tr className={CRM_TABLE_HEAD_ROW}>
              <th className={CRM_TABLE_HEAD_CELL}>Distributor</th>
              <th className={CRM_TABLE_HEAD_CELL}>Margin %</th>
              <th className={CRM_TABLE_HEAD_CELL}>Margin (₹)</th>
              <th className={CRM_TABLE_HEAD_CELL}>Notes</th>
              <th className={`${CRM_TABLE_HEAD_CELL} w-12 text-center`}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {displayRows.map((row, index) => (
              <tr key={`margin-${index}`} className="border-b border-border/60">
                <td className="min-w-[180px] px-3 py-2 align-top">
                  <Input
                    value={row.name}
                    onChange={(e) => updateRow(index, { name: e.target.value })}
                    disabled={disabled || !ovf?.id}
                    className="h-9 text-[13px]"
                  />
                </td>
                <td className="min-w-[100px] px-3 py-2 align-top">
                  <Input
                    type="number"
                    step="0.01"
                    value={row.margin_pct ?? ""}
                    onChange={(e) =>
                      updateRow(index, {
                        margin_pct: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    disabled={disabled || !ovf?.id}
                    className="h-9 text-[13px]"
                  />
                </td>
                <td className="min-w-[120px] px-3 py-2 align-top">
                  <Input
                    type="number"
                    step="0.01"
                    value={row.margin_amount ?? ""}
                    onChange={(e) =>
                      updateRow(index, {
                        margin_amount: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    disabled={disabled || !ovf?.id}
                    className="h-9 text-[13px]"
                  />
                </td>
                <td className="min-w-[200px] px-3 py-2 align-top">
                  <Input
                    value={row.notes ?? ""}
                    onChange={(e) => updateRow(index, { notes: e.target.value })}
                    disabled={disabled || !ovf?.id}
                    className="h-9 text-[13px]"
                  />
                </td>
                <td className="px-3 py-2 align-top text-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8 cursor-pointer text-muted-foreground hover:text-destructive"
                    disabled={disabled || !ovf?.id}
                    onClick={() => removeRow(index)}
                    aria-label="Remove row"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="cursor-pointer"
          disabled={disabled || !ovf?.id}
          onClick={addRow}
        >
          <Plus className="size-3.5" />
          Add row
        </Button>
      </div>
    </CrmSection>
  );
}