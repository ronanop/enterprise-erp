"use client";

import { Plus, X } from "lucide-react";

import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  REPORT_FILTER_OPS,
  newReportFilterDraft,
  type ReportFilterDraft,
  type ReportFilterOp,
} from "@/lib/crm/report-runtime";
import type { CrmReportColumn } from "@/services/crm-reports-service";

type Props = {
  columns: CrmReportColumn[];
  drafts: ReportFilterDraft[];
  onChange: (next: ReportFilterDraft[]) => void;
  onApply: () => void;
  onClear?: () => void;
  title?: string;
  applyLabel?: string;
};

export function ReportFilterPanel({
  columns,
  drafts,
  onChange,
  onApply,
  onClear,
  title = "Filter",
  applyLabel = "Apply Filter",
}: Props) {
  function updateAt(index: number, patch: Partial<ReportFilterDraft>) {
    onChange(drafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  }

  function removeAt(index: number) {
    if (drafts.length <= 1) {
      onChange([newReportFilterDraft()]);
      return;
    }
    onChange(drafts.filter((_, i) => i !== index));
  }

  return (
    <div className="flex h-full flex-col rounded-xl border border-border/80 bg-card shadow-sm">
      <div className="border-b border-border/70 px-4 py-3">
        <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          Match all conditions (AND).
        </p>
      </div>

      <div className="erp-scroll flex-1 space-y-4 overflow-y-auto p-3">
        {drafts.map((draft, index) => {
          const needsValue =
            REPORT_FILTER_OPS.find((o) => o.value === draft.op)?.needsValue ?? true;
          return (
            <div
              key={draft.id}
              className="space-y-2 rounded-lg border border-border/60 bg-background/70 p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {index === 0 ? "Filter By" : `And field ${index + 1}`}
                </p>
                <button
                  type="button"
                  className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-200 hover:bg-muted hover:text-foreground"
                  aria-label="Remove filter"
                  onClick={() => removeAt(index)}
                >
                  <X className="size-3.5" />
                </button>
              </div>

              <FinanceField label="Field">
                <FinanceSelect
                  value={draft.field}
                  onChange={(e) => updateAt(index, { field: e.target.value })}
                >
                  <option value="">Select field</option>
                  {columns.map((col) => (
                    <option key={col.key} value={col.key}>
                      {col.label}
                    </option>
                  ))}
                </FinanceSelect>
              </FinanceField>

              <FinanceField label="Condition">
                <FinanceSelect
                  value={draft.op}
                  onChange={(e) =>
                    updateAt(index, { op: e.target.value as ReportFilterOp })
                  }
                >
                  {REPORT_FILTER_OPS.map((op) => (
                    <option key={op.value} value={op.value}>
                      {op.label}
                    </option>
                  ))}
                </FinanceSelect>
              </FinanceField>

              {needsValue ? (
                <FinanceField label="Value">
                  <Input
                    value={draft.value}
                    onChange={(e) => updateAt(index, { value: e.target.value })}
                    placeholder="Enter value"
                    className="h-8"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        onApply();
                      }
                    }}
                  />
                </FinanceField>
              ) : null}
            </div>
          );
        })}

        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-primary transition-colors duration-200 hover:underline"
          onClick={() => onChange([...drafts, newReportFilterDraft()])}
        >
          <Plus className="size-3.5" />
          Add Field
        </button>
      </div>

      <div className="flex items-center gap-2 border-t border-border/70 p-3">
        {onClear ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer"
            onClick={onClear}
          >
            Clear
          </Button>
        ) : null}
        <Button type="button" size="sm" className="ml-auto cursor-pointer" onClick={onApply}>
          {applyLabel}
        </Button>
      </div>
    </div>
  );
}
