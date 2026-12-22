"use client";

import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CRM_LIST_FILTER_OPS,
  appliedFromDrafts,
  crmListFilterFields,
  crmListFilterTitle,
  draftsFromApplied,
  filterOpNeedsValue,
  type CrmListEntity,
  type CrmListFilter,
  type CrmListFilterDraft,
  type CrmListFilterOp,
} from "@/lib/crm/list-filters";
import { cn } from "@/lib/utils";
import type { CrmSettingsConfig } from "@/services/crm-settings-service";

type Props = {
  entity: CrmListEntity;
  applied: CrmListFilter[];
  onApply: (filters: CrmListFilter[]) => void;
  onClear: () => void;
  settings?: CrmSettingsConfig | null;
  className?: string;
};

export function CrmListFilterPanel({
  entity,
  applied,
  onApply,
  onClear,
  settings,
  className,
}: Props) {
  const fields = useMemo(() => crmListFilterFields(entity, settings), [entity, settings]);
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<CrmListFilterDraft[]>(() => draftsFromApplied(fields, applied));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDrafts(draftsFromApplied(fields, applied));
    setError(null);
  }, [fields, applied]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return drafts;
    return drafts.filter((draft) => {
      const label = fields.find((item) => item.key === draft.field)?.label ?? draft.field;
      return label.toLowerCase().includes(needle) || draft.field.toLowerCase().includes(needle);
    });
  }, [drafts, fields, query]);

  function updateDraft(field: string, patch: Partial<CrmListFilterDraft>) {
    setDrafts((prev) => prev.map((row) => (row.field === field ? { ...row, ...patch } : row)));
    setError(null);
  }

  function handleApply() {
    const next = appliedFromDrafts(drafts);
    if (next.error) {
      setError(next.error);
      return;
    }
    onApply(next.filters);
  }

  function handleClear() {
    setDrafts(draftsFromApplied(fields, []));
    setQuery("");
    setError(null);
    onClear();
  }

  return (
    <aside
      className={cn(
        "flex w-full flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm lg:sticky lg:top-4 lg:w-[280px] lg:shrink-0",
        className,
      )}
    >
      <div className="border-b border-border/70 px-3 py-3">
        <h2 className="text-sm font-semibold text-foreground">{crmListFilterTitle(entity)}</h2>
        <div className="relative mt-2">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
            aria-label="Search filter fields"
            className="h-8 rounded-lg bg-background pl-8 shadow-none"
          />
        </div>
      </div>

      <div className="erp-scroll max-h-[min(62vh,560px)] space-y-1 overflow-y-auto px-3 py-2">
        {visible.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">No matching fields</p>
        ) : (
          visible.map((draft) => {
            const label = fields.find((item) => item.key === draft.field)?.label ?? draft.field;
            return (
              <div key={draft.field} className="rounded-lg px-1 py-1.5">
                <label className="flex cursor-pointer items-start gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(event) =>
                      updateDraft(draft.field, {
                        enabled: event.target.checked,
                        op: draft.op || "eq",
                      })
                    }
                    className="mt-0.5 size-3.5 cursor-pointer rounded border-border accent-primary"
                  />
                  <span className="min-w-0 leading-5">{label}</span>
                </label>
                {draft.enabled ? (
                  <div className="mt-2 space-y-1.5 pl-5">
                    <div className="relative">
                      <select
                        value={draft.op}
                        onChange={(event) =>
                          updateDraft(draft.field, { op: event.target.value as CrmListFilterOp })
                        }
                        aria-label={`${label} operator`}
                        className="h-8 w-full cursor-pointer appearance-none rounded-md border border-border/80 bg-background px-2 pr-7 text-sm text-foreground outline-none transition-colors duration-200 focus-visible:border-primary/60 focus-visible:ring-3 focus-visible:ring-primary/15"
                      >
                        {CRM_LIST_FILTER_OPS.map((op) => (
                          <option key={op.value} value={op.value}>
                            {op.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {filterOpNeedsValue(draft.op) ? (
                      <Input
                        value={draft.value}
                        onChange={(event) => updateDraft(draft.field, { value: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            handleApply();
                          }
                        }}
                        placeholder="Type here"
                        aria-label={`${label} value`}
                        className="h-8 rounded-md shadow-none"
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {error ? <p className="px-3 pb-2 text-xs text-destructive">{error}</p> : null}

      <div className="flex items-center gap-3 border-t border-border/70 px-3 py-3">
        <Button type="button" size="sm" className="cursor-pointer" onClick={handleApply}>
          Apply Filter
        </Button>
        <button
          type="button"
          onClick={handleClear}
          className="cursor-pointer text-sm font-medium text-muted-foreground transition-colors duration-200 hover:text-foreground"
        >
          Clear
        </button>
      </div>
    </aside>
  );
}
