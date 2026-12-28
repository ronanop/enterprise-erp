"use client";

import { Plus, Trash2 } from "lucide-react";

import { FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { todayISODate } from "@/components/projects/projects-record-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { MATERIAL_TYPE_OTHERS } from "@/components/projects/projects-domain";
import type {
  IutTransferWave,
  MaterialLine,
} from "@/services/projects-portal-service";

/** One IUT transfer wave draft (strings for inputs). */
export type IutWaveDraft = {
  wave_no: number;
  quantity: string;
  dest_site_name: string;
  transfer_date: string;
  /** Server stamp — qty already moved; > 0 locks the wave. */
  transferred_quantity: string;
  dest_project_id: string;
};

function positiveInt(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function textOf(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function emptyIutWave(waveNo: number): IutWaveDraft {
  return {
    wave_no: waveNo,
    quantity: "",
    dest_site_name: "",
    transfer_date: todayISODate(),
    transferred_quantity: "",
    dest_project_id: "",
  };
}

export function isIutWaveLocked(wave: IutWaveDraft): boolean {
  return positiveInt(wave.transferred_quantity) > 0;
}

/** Waves from stored/draft rows; legacy single-transfer lines become wave 1. */
export function parseIutWaveDrafts(
  raw: unknown,
  legacy: {
    iut_done?: unknown;
    iut_quantity?: unknown;
    iut_new_site_name?: unknown;
    iut_transferred_quantity?: unknown;
    iut_transfer_dest_project_id?: unknown;
    iut_yes_at?: unknown;
  },
): IutWaveDraft[] {
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .filter((item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object",
      )
      .map((row, index) => ({
        wave_no: index + 1,
        quantity:
          typeof row.quantity === "string"
            ? row.quantity
            : positiveInt(row.quantity)
              ? String(positiveInt(row.quantity))
              : "",
        dest_site_name: textOf(row.dest_site_name),
        transfer_date: textOf(row.transfer_date).slice(0, 10),
        transferred_quantity: positiveInt(row.transferred_quantity)
          ? String(positiveInt(row.transferred_quantity))
          : "",
        dest_project_id: textOf(row.dest_project_id),
      }));
  }
  const yes = legacy.iut_done === true || legacy.iut_done === "true";
  const qty = positiveInt(legacy.iut_quantity);
  const transferred = positiveInt(legacy.iut_transferred_quantity);
  if (!yes || (qty <= 0 && transferred <= 0)) return [];
  return [
    {
      wave_no: 1,
      quantity: String(Math.max(qty, transferred)),
      dest_site_name: textOf(legacy.iut_new_site_name),
      transfer_date: textOf(legacy.iut_yes_at).slice(0, 10),
      transferred_quantity: transferred ? String(transferred) : "",
      dest_project_id: textOf(legacy.iut_transfer_dest_project_id),
    },
  ];
}

export function iutWavesTotals(waves: IutWaveDraft[]): {
  planned: number;
  transferred: number;
  sites: string;
} {
  const sites: string[] = [];
  let planned = 0;
  let transferred = 0;
  for (const wave of waves) {
    planned += positiveInt(wave.quantity);
    transferred += positiveInt(wave.transferred_quantity);
    const site = wave.dest_site_name.trim();
    if (site && !sites.includes(site)) sites.push(site);
  }
  return { planned, transferred, sites: sites.join(", ") };
}

/** Keep legacy iut_quantity / iut_new_site_name as wave totals. */
export function withIutWaveTotals<
  T extends { iut_waves: IutWaveDraft[]; iut_quantity: string; iut_new_site_name: string },
>(line: T): T {
  const totals = iutWavesTotals(line.iut_waves);
  return {
    ...line,
    iut_waves: line.iut_waves.map((wave, index) => ({ ...wave, wave_no: index + 1 })),
    iut_quantity: totals.planned > 0 ? String(totals.planned) : "",
    iut_new_site_name: totals.sites,
  };
}

export function iutWavesToStored(
  waves: IutWaveDraft[],
  opts?: { material?: boolean },
): IutTransferWave[] | null {
  const out = waves
    .map((wave) => {
      const transferred = positiveInt(wave.transferred_quantity);
      const quantity = Math.max(positiveInt(wave.quantity), transferred);
      const row: IutTransferWave = {
        wave_no: 1,
        quantity,
        dest_site_name: wave.dest_site_name.trim() || null,
        transfer_date: wave.transfer_date.trim() || null,
        transferred_quantity: transferred || null,
      };
      if (!opts?.material) row.dest_project_id = wave.dest_project_id.trim() || null;
      return row;
    })
    .filter((wave) => wave.quantity > 0)
    .map((wave, index) => ({ ...wave, wave_no: index + 1 }));
  return out.length > 0 ? out : null;
}

/** Yes needs ≥1 wave; every wave needs qty ≥ 1 + new site; total ≤ cap. */
export function iutWavesValid(waves: IutWaveDraft[], cap: number): boolean {
  const active = waves.filter(
    (wave) => positiveInt(wave.quantity) > 0 || wave.dest_site_name.trim(),
  );
  if (active.length === 0 || cap <= 0) return false;
  if (active.some((wave) => positiveInt(wave.quantity) < 1 || !wave.dest_site_name.trim())) {
    return false;
  }
  return iutWavesTotals(active).planned <= cap;
}

export type TypeQtyLineDraft = {
  type: string;
  /** Custom name when type is Others. */
  otherLabel: string;
  quantity: string;
  /** SCM delivery - "true" | "false" | "" (Yes shows date). */
  delivered: string;
  date: string;
  site_name: string;
  /** "" | "true" | "false" — Inter-Unit Transfer answer. */
  iut_done: string;
  iut_yes_at: string;
  iut_new_site_name: string;
  iut_original_site_name: string;
  iut_quantity: string;
  iut_transferred_quantity: string;
  iut_waves: IutWaveDraft[];
  /** Set on rows received from another project via IUT (type/qty locked). */
  iut_received_from_project_id: string;
  iut_received_from_site: string;
  iut_transfer_ref: string;
};

export function emptyTypeQtyLine(): TypeQtyLineDraft {
  return {
    type: "",
    otherLabel: "",
    quantity: "",
    delivered: "",
    date: "",
    site_name: "",
    iut_done: "",
    iut_yes_at: "",
    iut_new_site_name: "",
    iut_original_site_name: "",
    iut_quantity: "",
    iut_transferred_quantity: "",
    iut_waves: [],
    iut_received_from_project_id: "",
    iut_received_from_site: "",
    iut_transfer_ref: "",
  };
}

/** True when this material row arrived from another project via IUT. */
export function isMaterialReceivedViaIut(
  line: Pick<TypeQtyLineDraft, "iut_transfer_ref">,
): boolean {
  return Boolean(line.iut_transfer_ref.trim());
}

export function IutReceivedBadge({ title }: { title: string }) {
  return (
    <span
      className="shrink-0 rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800"
      title={title}
    >
      IUT
    </span>
  );
}

export function materialReceivedBadgeTitle(
  line: Pick<TypeQtyLineDraft, "iut_received_from_site">,
): string {
  const from = line.iut_received_from_site.trim();
  return from ? `Received via IUT from ${from}` : "Received via IUT";
}

function iutFromStored(value: boolean | null | undefined): string {
  if (value === true) return "true";
  if (value === false) return "false";
  return "";
}

export function isOthersMaterialType(type: string | null | undefined): boolean {
  return (type ?? "").trim() === MATERIAL_TYPE_OTHERS;
}

function knownOptionValues(
  options?: Array<{ value: string }> | null,
): Set<string> {
  return new Set(
    (options ?? [])
      .map((o) => o.value.trim())
      .filter((v) => v && v !== MATERIAL_TYPE_OTHERS),
  );
}

/** Resolved display/storage type for a draft row (Others → custom name). */
export function resolvedMaterialType(line: TypeQtyLineDraft): string {
  if (isOthersMaterialType(line.type)) return line.otherLabel.trim();
  return line.type.trim();
}

function deliveryAnswerFromDate(date: string | null | undefined): string {
  if (!date) return "";
  return date > todayISODate() ? "false" : "true";
}

export function linesFromMaterial(
  lines: MaterialLine[] | null | undefined,
  options?: Array<{ value: string }> | null,
): TypeQtyLineDraft[] {
  if (!Array.isArray(lines) || lines.length === 0) return [emptyTypeQtyLine()];
  const known = knownOptionValues(options);
  return lines.map((line) => {
    const rawType = (line.type ?? "").trim();
    const isKnown = Boolean(rawType) && known.has(rawType);
    const date = line.date ?? "";
    return {
      type: !rawType ? "" : isKnown ? rawType : MATERIAL_TYPE_OTHERS,
      otherLabel: !rawType || isKnown ? "" : rawType,
      quantity: line.quantity != null ? String(line.quantity) : "",
      delivered: deliveryAnswerFromDate(date),
      date,
      site_name: (line.site_name ?? "").trim(),
      iut_done: iutFromStored(line.iut_done),
      iut_yes_at: (line.iut_yes_at ?? "").trim(),
      iut_new_site_name: (line.iut_new_site_name ?? "").trim(),
      iut_original_site_name: (line.iut_original_site_name ?? "").trim(),
      iut_quantity:
        line.iut_quantity != null && line.iut_quantity !== undefined
          ? String(line.iut_quantity)
          : "",
      iut_transferred_quantity:
        line.iut_transferred_quantity != null &&
        line.iut_transferred_quantity !== undefined
          ? String(line.iut_transferred_quantity)
          : "",
      iut_waves: parseIutWaveDrafts(line.iut_waves, line),
      iut_received_from_project_id: (line.iut_received_from_project_id ?? "").trim(),
      iut_received_from_site: (line.iut_received_from_site ?? "").trim(),
      iut_transfer_ref: (line.iut_transfer_ref ?? "").trim(),
    };
  });
}

export function serializeTypeQtyLines(lines: TypeQtyLineDraft[]): string {
  return JSON.stringify(lines);
}

export function parseTypeQtyLines(raw: string | undefined): TypeQtyLineDraft[] {
  if (!raw?.trim()) return [emptyTypeQtyLine()];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return [emptyTypeQtyLine()];
    return parsed.map((item) => {
      if (!item || typeof item !== "object") return emptyTypeQtyLine();
      const row = item as Record<string, unknown>;
      return {
        type: typeof row.type === "string" ? row.type : "",
        otherLabel: typeof row.otherLabel === "string" ? row.otherLabel : "",
        quantity:
          row.quantity == null || row.quantity === ""
            ? ""
            : String(row.quantity),
        delivered: typeof row.delivered === "string" ? row.delivered : "",
        date: typeof row.date === "string" ? row.date : "",
        site_name: typeof row.site_name === "string" ? row.site_name : "",
        iut_done: typeof row.iut_done === "string" ? row.iut_done : "",
        iut_yes_at: typeof row.iut_yes_at === "string" ? row.iut_yes_at : "",
        iut_new_site_name:
          typeof row.iut_new_site_name === "string" ? row.iut_new_site_name : "",
        iut_original_site_name:
          typeof row.iut_original_site_name === "string"
            ? row.iut_original_site_name
            : "",
        iut_quantity:
          row.iut_quantity == null || row.iut_quantity === ""
            ? ""
            : String(row.iut_quantity),
        iut_transferred_quantity:
          row.iut_transferred_quantity == null ||
          row.iut_transferred_quantity === ""
            ? ""
            : String(row.iut_transferred_quantity),
        iut_waves: parseIutWaveDrafts(row.iut_waves, row),
        iut_received_from_project_id: textOf(row.iut_received_from_project_id),
        iut_received_from_site: textOf(row.iut_received_from_site),
        iut_transfer_ref: textOf(row.iut_transfer_ref),
      };
    });
  } catch {
    return [emptyTypeQtyLine()];
  }
}

export function typeQtyLinesToMaterial(lines: TypeQtyLineDraft[]): MaterialLine[] {
  const out: MaterialLine[] = [];
  for (const line of lines) {
    const type = resolvedMaterialType(line);
    if (!type || type === MATERIAL_TYPE_OTHERS) continue;
    const n = Number(line.quantity);
    const answered = line.delivered === "true" || line.delivered === "false";
    const date = answered || line.date.trim() ? line.date.trim() : "";
    if (!Number.isFinite(n) || n < 1) continue;
    const iutYes = line.iut_done === "true";
    const iutNo = line.iut_done === "false";
    const totals = iutWavesTotals(line.iut_waves);
    const iutQtyRaw = line.iut_waves.length > 0 ? totals.planned : Number(line.iut_quantity);
    const iutQty =
      iutYes && Number.isFinite(iutQtyRaw) && iutQtyRaw >= 0
        ? Math.trunc(iutQtyRaw)
        : null;
    const newSite = line.iut_waves.length > 0 ? totals.sites : line.iut_new_site_name.trim();
    out.push({
      type,
      quantity: Math.trunc(n),
      date: date || null,
      site_name: line.site_name.trim() || null,
      iut_done: iutYes ? true : iutNo ? false : null,
      iut_yes_at: iutYes ? line.iut_yes_at.trim() || null : null,
      iut_new_site_name: iutYes ? newSite || null : null,
      iut_waves: iutYes ? iutWavesToStored(line.iut_waves, { material: true }) : null,
      iut_original_site_name: iutYes
        ? line.iut_original_site_name.trim() || line.site_name.trim() || null
        : null,
      iut_quantity: iutYes ? iutQty : null,
      iut_transferred_quantity: (() => {
        const n = Number(line.iut_transferred_quantity);
        return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
      })(),
      iut_received_from_project_id: line.iut_received_from_project_id.trim() || null,
      iut_received_from_site: line.iut_received_from_site.trim() || null,
      iut_transfer_ref: line.iut_transfer_ref.trim() || null,
    });
  }
  return out;
}

/** Material IUT answered for every typed qty row (Yes needs site + qty ≤ SCM). */
export function materialLinesIutFullyAnswered(raw: string | undefined): boolean {
  const lines = parseTypeQtyLines(raw).filter((line) => {
    const type = resolvedMaterialType(line);
    const n = Number(line.quantity);
    return Boolean(type) && type !== MATERIAL_TYPE_OTHERS && Number.isFinite(n) && n >= 1;
  });
  if (lines.length === 0) return true;
  return lines.every((line) => {
    if (line.iut_done === "true") {
      const cap = line.date.trim() ? Math.max(0, Math.trunc(Number(line.quantity) || 0)) : 0;
      return iutWavesValid(line.iut_waves, cap);
    }
    return line.iut_done === "false";
  });
}

/** True when at least one row has type and quantity ≥ 1 (date optional). */
export function hasValidTypeQtyLines(
  raw: string | undefined,
  opts?: { requireDate?: boolean },
): boolean {
  const requireDate = opts?.requireDate ?? false;
  return parseTypeQtyLines(raw).some((line) => {
    const type = resolvedMaterialType(line);
    const n = Number(line.quantity);
    const answered = line.delivered === "true" || line.delivered === "false";
    // Yes (completed) or No (expected) both need a date when requireDate is on.
    const dateOk = !requireDate || (answered && Boolean(line.date.trim()));
    return (
      Boolean(type) &&
      type !== MATERIAL_TYPE_OTHERS &&
      Number.isFinite(n) &&
      n >= 1 &&
      dateOk
    );
  });
}

export function TypeQtyLinesEditor({
  value,
  onChange,
  options,
  disabled,
  addLabel = "Add type",
  showDate = true,
  datesOnly = false,
}: {
  value: string;
  onChange: (next: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
  addLabel?: string;
  /** When false, hide per-line date (Survey type/qty only). Default true for SCM delivery. */
  showDate?: boolean;
  /** SCM mode - type/qty locked from Survey; only delivery date is editable. */
  datesOnly?: boolean;
}) {
  const parsed = parseTypeQtyLines(value);
  const lines = datesOnly
    ? parsed.filter((line) => Boolean(resolvedMaterialType(line)))
    : parsed;
  const displayLines =
    datesOnly && lines.length === 0
      ? []
      : lines.length
        ? lines
        : [emptyTypeQtyLine()];

  function commit(next: TypeQtyLineDraft[]) {
    onChange(serializeTypeQtyLines(next.length ? next : [emptyTypeQtyLine()]));
  }

  function updateRow(index: number, patch: Partial<TypeQtyLineDraft>) {
    commit(
      displayLines.map((line, i) => {
        if (i !== index) return line;
        if (datesOnly) {
          const next = { ...line, ...patch };
          if (patch.delivered !== undefined) {
            if (patch.delivered === "true") {
              // Default to today; user can edit to any past/today date.
              next.date = todayISODate();
            } else {
              // No / unset → clear so Expected date can be picked.
              next.date = "";
            }
          }
          if (patch.date !== undefined) {
            const nextDate = patch.date.trim();
            if (
              next.delivered === "true" &&
              nextDate &&
              nextDate > todayISODate()
            ) {
              return line;
            }
            next.date = patch.date;
          }
          return next;
        }
        const next = { ...line, ...patch };
        if (patch.type !== undefined && patch.type !== line.type) {
          next.quantity = "";
          next.date = "";
          next.otherLabel = "";
        }
        return next;
      }),
    );
  }

  function removeRow(index: number) {
    if (datesOnly) return;
    if (displayLines[index] && isMaterialReceivedViaIut(displayLines[index])) return;
    const next = displayLines.filter((_, i) => i !== index);
    commit(next.length ? next : [emptyTypeQtyLine()]);
  }

  function addRow() {
    if (datesOnly) return;
    commit([...displayLines, emptyTypeQtyLine()]);
  }

  /** Preset types may be used once; Others can appear on multiple rows. */
  const usedPresetTypes = new Set(
    displayLines
      .filter((l) => !isMaterialReceivedViaIut(l))
      .map((l) => l.type.trim())
      .filter((t) => t && t !== MATERIAL_TYPE_OTHERS),
  );
  const typeLocked = datesOnly || Boolean(disabled);
  const hasOthersOption = options.some((o) => o.value === MATERIAL_TYPE_OTHERS);
  const presetCount = options.filter((o) => o.value !== MATERIAL_TYPE_OTHERS).length;
  const canAddMore =
    hasOthersOption || usedPresetTypes.size < presetCount;

  if (datesOnly && displayLines.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No materials recorded in Survey yet.
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {displayLines.map((line, index) => {
        const available = options.filter(
          (o) =>
            o.value === MATERIAL_TYPE_OTHERS ||
            o.value === line.type ||
            !usedPresetTypes.has(o.value),
        );
        const typeLabel =
          options.find((o) => o.value === line.type)?.label ?? line.type;
        const displayTypeLabel = isOthersMaterialType(line.type)
          ? line.otherLabel.trim() || "Others"
          : typeLabel;
        const showQty = Boolean(line.type.trim());
        const received = isMaterialReceivedViaIut(line);
        const showOtherLabel = isOthersMaterialType(line.type) && !received;
        const rowTypeLocked = typeLocked || received;
        const rowDateLocked = Boolean(disabled) || received;

        return (
          <div key={index} className="flex flex-wrap items-center gap-2">
            {received ? (
              <IutReceivedBadge title={materialReceivedBadgeTitle(line)} />
            ) : null}
            {datesOnly || received ? (
              <Input
                className="h-8 min-w-0 flex-1 basis-40"
                value={displayTypeLabel}
                disabled
                aria-readonly="true"
              />
            ) : (
              <FinanceSelect
                value={line.type}
                disabled={typeLocked}
                className="h-8 min-w-0 flex-1 basis-40"
                onChange={(e) => updateRow(index, { type: e.target.value })}
              >
                <option value="">Select type…</option>
                {available.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </FinanceSelect>
            )}
            {showOtherLabel && !datesOnly ? (
              <Input
                value={line.otherLabel}
                disabled={typeLocked}
                placeholder="Other item"
                className="h-8 min-w-0 flex-1 basis-36"
                onChange={(e) => updateRow(index, { otherLabel: e.target.value })}
              />
            ) : null}
            {showQty ? (
              <>
                <Input
                  type="number"
                  min={1}
                  value={line.quantity}
                  disabled={rowTypeLocked}
                  placeholder="Qty"
                  className="h-8 w-20 shrink-0"
                  onChange={(e) => updateRow(index, { quantity: e.target.value })}
                />
                {datesOnly && showDate ? (
                  <div
                    className={cn(
                      "flex flex-wrap items-center gap-3 text-sm text-foreground",
                      rowDateLocked && "pointer-events-none",
                    )}
                  >
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="size-4 cursor-pointer rounded border border-input accent-[var(--color-accent,#0369A1)]"
                        checked={line.delivered === "true"}
                        disabled={rowDateLocked}
                        onChange={() =>
                          updateRow(index, {
                            delivered: line.delivered === "true" ? "" : "true",
                          })
                        }
                      />
                      <span>Yes</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="size-4 cursor-pointer rounded border border-input accent-[var(--color-accent,#0369A1)]"
                        checked={line.delivered === "false"}
                        disabled={rowDateLocked}
                        onChange={() =>
                          updateRow(index, {
                            delivered: line.delivered === "false" ? "" : "false",
                          })
                        }
                      />
                      <span>No</span>
                    </label>
                  </div>
                ) : null}
                {showDate &&
                  (!datesOnly ||
                    line.delivered === "true" ||
                    line.delivered === "false") ? (
                  <Input
                    type="date"
                    value={line.date}
                    disabled={rowDateLocked}
                    max={
                      datesOnly && line.delivered === "true"
                        ? todayISODate()
                        : undefined
                    }
                    aria-label={
                      line.delivered === "false"
                        ? `Expected delivery date for ${displayTypeLabel}`
                        : `Delivery date for ${displayTypeLabel}`
                    }
                    placeholder={
                      line.delivered === "false" ? "Expected date" : undefined
                    }
                    className="h-8 shrink-0"
                    onChange={(e) => updateRow(index, { date: e.target.value })}
                  />
                ) : null}
              </>
            ) : null}
            {!datesOnly ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0 cursor-pointer text-muted-foreground transition-colors duration-200 hover:text-destructive"
                disabled={
                  disabled ||
                  received ||
                  (displayLines.length === 1 && !line.type.trim())
                }
                onClick={() => removeRow(index)}
                aria-label="Remove line"
              >
                <Trash2 className="size-3.5" />
              </Button>
            ) : null}
          </div>
        );
      })}
      {!datesOnly ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 cursor-pointer gap-1.5 px-2 text-xs transition-colors duration-200"
          disabled={disabled || !canAddMore}
          onClick={addRow}
        >
          <Plus className="size-3" />
          {addLabel}
        </Button>
      ) : null}
    </div>
  );
}
