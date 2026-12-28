"use client";

import { Fragment, useEffect, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";

import {
  emptyIutWave,
  emptyTypeQtyLine,
  isIutWaveLocked,
  isMaterialReceivedViaIut,
  IutReceivedBadge,
  iutWavesToStored,
  iutWavesTotals,
  iutWavesValid,
  materialReceivedBadgeTitle,
  parseIutWaveDrafts,
  parseTypeQtyLines,
  resolvedMaterialType,
  serializeTypeQtyLines,
  withIutWaveTotals,
  type IutWaveDraft,
  type TypeQtyLineDraft,
} from "@/components/projects/material-type-qty-lines";
import { MATERIAL_TYPE_OTHERS } from "@/components/projects/projects-domain";
import { Input } from "@/components/ui/input";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/ui/searchable-select";
import { cn } from "@/lib/utils";
import {
  listProjects,
  type CloudPoDeliveryWave,
  type CloudPoLine,
  type SiteInstallation,
} from "@/services/projects-portal-service";

export type IutMaterialBundle = {
  cable: string;
  socket: string;
  lug: string;
  defaultSite?: string;
};

type IutMaterialKind = "cable" | "socket" | "lug";

const IUT_MATERIAL_LABEL: Record<IutMaterialKind, string> = {
  cable: "Cable",
  socket: "Industrial Socket",
  lug: "Lugs",
};

/** Exclusive Yes/No toggle — active selection uses teal fill. */
function IutYesNoToggle({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  onChange: (next: "true" | "false" | "") => void;
}) {
  return (
    <div
      className="inline-flex rounded-md border border-border bg-muted/40 p-0.5"
      role="group"
      aria-label="IUT Yes or No"
    >
      <button
        type="button"
        disabled={disabled}
        aria-pressed={value === "true"}
        className={cn(
          "h-7 min-w-[2.75rem] cursor-pointer rounded px-2.5 text-xs font-semibold transition-colors duration-150",
          value === "true"
            ? "bg-[#00505B] text-white shadow-sm"
            : "bg-transparent text-muted-foreground hover:text-foreground",
          disabled && "cursor-default opacity-60",
        )}
        onClick={() => onChange(value === "true" ? "" : "true")}
      >
        Yes
      </button>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={value === "false"}
        className={cn(
          "h-7 min-w-[2.75rem] cursor-pointer rounded px-2.5 text-xs font-semibold transition-colors duration-150",
          value === "false"
            ? "bg-[#00505B] text-white shadow-sm"
            : "bg-transparent text-muted-foreground hover:text-foreground",
          disabled && "cursor-default opacity-60",
        )}
        onClick={() => onChange(value === "false" ? "" : "false")}
      >
        No
      </button>
    </div>
  );
}

type IutWaveEdit =
  | { kind: "add" }
  | { kind: "remove"; waveIndex: number }
  | { kind: "quantity"; waveIndex: number; value: string }
  | { kind: "site"; waveIndex: number; value: string };

/** Apply one edit; transferred waves are locked and the wave total stays ≤ cap. */
function editIutWaves(
  waves: IutWaveDraft[],
  edit: IutWaveEdit,
  cap: number,
): IutWaveDraft[] {
  if (edit.kind === "add") return [...waves, emptyIutWave(waves.length + 1)];
  const target = waves[edit.waveIndex];
  if (!target || isIutWaveLocked(target)) return waves;
  if (edit.kind === "remove") return waves.filter((_, i) => i !== edit.waveIndex);
  if (edit.kind === "site") {
    return waves.map((wave, i) =>
      i === edit.waveIndex ? { ...wave, dest_site_name: edit.value } : wave,
    );
  }
  const raw = edit.value.trim();
  let quantity = "";
  if (raw !== "") {
    let n = Number(raw);
    if (!Number.isFinite(n)) return waves;
    n = Math.max(0, Math.trunc(n));
    const others = waves.reduce(
      (sum, wave, i) => (i === edit.waveIndex ? sum : sum + qtyNumber(wave.quantity)),
      0,
    );
    n = cap > 0 ? Math.min(n, Math.max(0, cap - others)) : 0;
    quantity = String(n);
  }
  return waves.map((wave, i) => (i === edit.waveIndex ? { ...wave, quantity } : wave));
}

function IutWavesPanel({
  waves,
  cap,
  editable,
  oldSite,
  projectOptions,
  label,
  onEdit,
}: {
  waves: IutWaveDraft[];
  cap: number;
  editable: boolean;
  oldSite: string;
  projectOptions: SearchableSelectOption[];
  label: string;
  onEdit: (edit: IutWaveEdit) => void;
}) {
  const totals = iutWavesTotals(waves);
  const remaining = Math.max(0, cap - totals.planned);
  return (
    <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2">
      {waves.length > 0 ? (
        <table className="w-full text-left text-[12px]">
          <thead className="text-[10px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-2 py-1 font-semibold">Wave</th>
              <th className="px-2 py-1 font-semibold">IUT qty</th>
              <th className="px-2 py-1 font-semibold">New site</th>
              <th className="px-2 py-1 font-semibold">Date</th>
              <th className="px-2 py-1 font-semibold">Status</th>
              <th className="px-2 py-1" />
            </tr>
          </thead>
          <tbody>
            {waves.map((wave, waveIndex) => {
              const locked = isIutWaveLocked(wave);
              const canEdit = editable && !locked;
              const others = totals.planned - qtyNumber(wave.quantity);
              const maxQty = Math.max(0, cap - others);
              return (
                <tr key={`iut-wave-${wave.wave_no}`} className="border-t border-border/40">
                  <td className="whitespace-nowrap px-2 py-1.5 font-medium">
                    Wave {wave.wave_no}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">
                    {canEdit ? (
                      <Input
                        type="number"
                        min={1}
                        max={maxQty > 0 ? maxQty : undefined}
                        step={1}
                        className="h-8 w-20 cursor-pointer"
                        value={wave.quantity}
                        placeholder="Qty"
                        onChange={(e) =>
                          onEdit({ kind: "quantity", waveIndex, value: e.target.value })
                        }
                        aria-label={`IUT wave ${wave.wave_no} quantity for ${label}`}
                      />
                    ) : (
                      <span className="font-medium">{qtyNumber(wave.quantity) || "—"}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    {canEdit ? (
                      <SearchableSelect
                        className="w-52"
                        value={wave.dest_site_name}
                        options={projectOptions}
                        placeholder="Select project…"
                        searchPlaceholder="Search projects…"
                        allowCustomValue
                        onChange={(next) => onEdit({ kind: "site", waveIndex, value: next })}
                      />
                    ) : (
                      <span className="font-medium text-foreground">
                        {wave.dest_site_name || "—"}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-muted-foreground">
                    {wave.transfer_date || "—"}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    {locked ? (
                      <span className="text-emerald-700">Transferred</span>
                    ) : (
                      <span className="text-amber-700">Pending — moves on Save</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    {canEdit ? (
                      <button
                        type="button"
                        onClick={() => onEdit({ kind: "remove", waveIndex })}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Remove IUT wave ${wave.wave_no}`}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-xs text-muted-foreground">
          Remaining{" "}
          <span
            className={cn(
              "font-semibold tabular-nums",
              remaining > 0 ? "text-amber-700" : "text-emerald-700",
            )}
          >
            {remaining}
          </span>{" "}
          of {cap} SCM qty stays at {oldSite || "the original site"}
        </span>
        {editable && remaining > 0 ? (
          <button
            type="button"
            onClick={() => onEdit({ kind: "add" })}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors duration-200 hover:bg-muted"
          >
            <Plus className="size-3.5" />
            Add transfer wave
          </button>
        ) : null}
      </div>
    </div>
  );
}

function materialScmCap(line: TypeQtyLineDraft): number {
  if (!line.date.trim()) return 0;
  const n = Number(line.quantity);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function materialTotalQty(line: TypeQtyLineDraft): number {
  const n = Number(line.quantity);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function activeMaterialRows(
  raw: string | undefined,
): Array<{ line: TypeQtyLineDraft; index: number }> {
  return parseTypeQtyLines(raw)
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => {
      const type = resolvedMaterialType(line);
      const n = Number(line.quantity);
      return (
        Boolean(type) &&
        type !== MATERIAL_TYPE_OTHERS &&
        Number.isFinite(n) &&
        n >= 1
      );
    });
}

export type CloudPoDeliveryMode = "scm" | "iut" | "onsite" | "install";

export type CloudPoWaveDraft = {
  wave_no: number;
  scm_quantity: string;
  delivery_date: string;
  onsite_quantity: string;
  /** Delivered at IUT new site for this wave. */
  onsite_iut_quantity: string;
  onsite_delivery_date: string;
  installed_quantity: string;
  installed_iut_quantity: string;
  installed_date: string;
  /** "" | "true" | "false" — per-wave MO (synced across lines for the same wave_no). */
  mo_request: string;
  mo_request_date: string;
};

type WaveSiteLeg = "original" | "iut";

function waveOnsiteTotal(wave: CloudPoWaveDraft): number {
  return qtyNumber(wave.onsite_quantity) + qtyNumber(wave.onsite_iut_quantity);
}

function waveInstalledTotal(wave: CloudPoWaveDraft): number {
  return (
    qtyNumber(wave.installed_quantity) + qtyNumber(wave.installed_iut_quantity)
  );
}

/** Allocate line-level IUT qty across waves (earliest waves first). */
export function allocateWaveIutShares(
  line: CloudPoDeliveryDraft,
): Map<number, { oldShare: number; newShare: number }> {
  const split = iutSiteQtySplit(line);
  const map = new Map<number, { oldShare: number; newShare: number }>();
  let remNew = split.hasIut ? split.newQty : 0;
  const waves = [...(line.delivery_waves || [])]
    .filter((wave) => qtyNumber(wave.scm_quantity) > 0)
    .sort((a, b) => a.wave_no - b.wave_no);
  for (const wave of waves) {
    const scm = qtyNumber(wave.scm_quantity);
    if (!split.hasIut) {
      map.set(wave.wave_no, { oldShare: scm, newShare: 0 });
      continue;
    }
    const newShare = Math.min(scm, remNew);
    const oldShare = scm - newShare;
    remNew -= newShare;
    map.set(wave.wave_no, { oldShare, newShare });
  }
  return map;
}

export type CloudPoDeliveryDraft = {
  project_name: string;
  circle_name: string;
  site_name: string;
  line_type: string;
  quantity: string;
  delivered_quantity: string;
  onsite_delivered_quantity: string;
  installed_quantity: string;
  customer_po_number: string;
  document_date: string;
  delivery_date: string;
  onsite_delivery_date: string;
  installed_date: string;
  delivery_waves: CloudPoWaveDraft[];
  /** "" | "true" | "false" — Inter-Unit Transfer answer for this PO line. */
  iut_done: string;
  iut_yes_at: string;
  iut_new_site_name: string;
  iut_original_site_name: string;
  /** Qty transferred to the new site (string draft for inputs). */
  iut_quantity: string;
  /** Server stamps — preserved round-trip so transfers stay idempotent. */
  iut_transferred_quantity: string;
  iut_transfer_dest_project_id: string;
  /** Wave-wise transfers; iut_quantity / iut_new_site_name hold their totals. */
  iut_waves: IutWaveDraft[];
  /** Set on destination lines received via IUT from another project. */
  iut_received_from_project_id: string;
  iut_received_from_site: string;
};

/** True when this PO line was received on the destination via IUT transfer. */
export function isIutReceivedLine(
  line: Pick<
    CloudPoDeliveryDraft | CloudPoLine,
    "iut_received_from_project_id"
  >,
): boolean {
  const id =
    typeof line.iut_received_from_project_id === "string"
      ? line.iut_received_from_project_id.trim()
      : "";
  return Boolean(id);
}

/**
 * Checks whether a PO line came from another project via IUT.
 * Falls back to `iut_received_from_site` or a different `project_name` so
 * older transfers without `iut_received_from_project_id` still get tagged.
 */
export function isLineReceivedViaIut(
  line: Pick<
    CloudPoDeliveryDraft | CloudPoLine,
    "iut_received_from_project_id" | "iut_received_from_site" | "project_name"
  >,
  currentProjectName?: string | null,
  currentCloudName?: string | null,
): boolean {
  if (isIutReceivedLine(line)) return true;
  if (
    typeof line.iut_received_from_site === "string" &&
    line.iut_received_from_site.trim()
  ) {
    return true;
  }
  const rowProjectKey = (line.project_name || "").trim().toLowerCase();
  if (!rowProjectKey) return false;
  const projectKey = (currentProjectName || "").trim().toLowerCase();
  const cloudKey = (currentCloudName || "").trim().toLowerCase();
  if (projectKey && rowProjectKey === projectKey) return false;
  if (cloudKey && rowProjectKey === cloudKey) return false;
  return Boolean(projectKey || cloudKey);
}

export function iutReceivedBadgeTitle(
  line: Pick<
    CloudPoDeliveryDraft | CloudPoLine,
    "iut_received_from_site" | "project_name"
  >,
): string {
  const from =
    (typeof line.iut_received_from_site === "string"
      ? line.iut_received_from_site.trim()
      : "") ||
    (typeof line.project_name === "string" ? line.project_name.trim() : "");
  return from ? `Received via IUT from ${from}` : "Received via IUT";
}

export { IutReceivedBadge };

function qtyNumber(value: string | number | null | undefined): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function remainingQty(quantity: number, delivered: number): number {
  return Math.max(0, quantity - delivered);
}

function emptyWave(waveNo = 1): CloudPoWaveDraft {
  return {
    wave_no: waveNo,
    scm_quantity: "0",
    delivery_date: "",
    onsite_quantity: "0",
    onsite_iut_quantity: "0",
    onsite_delivery_date: "",
    installed_quantity: "0",
    installed_iut_quantity: "0",
    installed_date: "",
    mo_request: "",
    mo_request_date: "",
  };
}

function moFromStored(value: boolean | null | undefined): string {
  if (value === true) return "true";
  if (value === false) return "false";
  return "";
}

function renumberWaves(waves: CloudPoWaveDraft[]): CloudPoWaveDraft[] {
  return waves.map((wave, index) => ({ ...wave, wave_no: index + 1 }));
}

function waveHasProgress(wave: CloudPoWaveDraft): boolean {
  return waveOnsiteTotal(wave) > 0 || waveInstalledTotal(wave) > 0;
}

function stampWaveDate(
  wave: CloudPoWaveDraft,
  qty: number,
  threshold: number,
  dateKey: "delivery_date" | "onsite_delivery_date" | "installed_date",
  previousQty: number,
): CloudPoWaveDraft {
  if (threshold > 0 && qty >= threshold) {
    const newlyCompleted = previousQty < threshold;
    if (newlyCompleted || !wave[dateKey].trim()) {
      return { ...wave, [dateKey]: todayIsoDate() };
    }
    return wave;
  }
  if (qty > 0 && dateKey === "delivery_date") {
    if (!wave.delivery_date.trim() || previousQty <= 0) {
      return { ...wave, delivery_date: todayIsoDate() };
    }
    return wave;
  }
  return { ...wave, [dateKey]: "" };
}

/**
 * Keep waves aligned with cumulative SCM delivered qty.
 * Increases after a wave already has onsite/install progress become a new wave.
 */
function syncWavesToScmDelivered(
  waves: CloudPoWaveDraft[],
  newDelivered: number,
): CloudPoWaveDraft[] {
  let next = renumberWaves(
    waves.filter(
      (wave) =>
        qtyNumber(wave.scm_quantity) > 0 ||
        waveOnsiteTotal(wave) > 0 ||
        waveInstalledTotal(wave) > 0,
    ),
  );
  const currentSum = next.reduce((sum, wave) => sum + qtyNumber(wave.scm_quantity), 0);

  if (newDelivered <= 0) {
    // Keep waves that already have onsite/install progress; zero SCM-only drafts.
    return renumberWaves(
      next
        .map((wave) => {
          if (waveHasProgress(wave)) {
            const scm = Math.max(
              waveOnsiteTotal(wave),
              waveInstalledTotal(wave),
              qtyNumber(wave.scm_quantity),
            );
            return { ...wave, scm_quantity: String(scm) };
          }
          return { ...wave, scm_quantity: "0", delivery_date: "" };
        })
        .filter(
          (wave) =>
            qtyNumber(wave.scm_quantity) > 0 ||
            waveOnsiteTotal(wave) > 0 ||
            waveInstalledTotal(wave) > 0,
        ),
    );
  }

  if (next.length === 0) {
    const wave = stampWaveDate(
      { ...emptyWave(1), scm_quantity: String(newDelivered) },
      newDelivered,
      newDelivered,
      "delivery_date",
      0,
    );
    return [wave];
  }

  if (newDelivered > currentSum) {
    const delta = newDelivered - currentSum;
    const last = next[next.length - 1];
    if (!waveHasProgress(last)) {
      const previous = qtyNumber(last.scm_quantity);
      const scm = previous + delta;
      const updated = stampWaveDate(
        { ...last, scm_quantity: String(scm) },
        scm,
        scm,
        "delivery_date",
        previous,
      );
      return renumberWaves([...next.slice(0, -1), updated]);
    }
    const wave = stampWaveDate(
      { ...emptyWave(next.length + 1), scm_quantity: String(delta) },
      delta,
      delta,
      "delivery_date",
      0,
    );
    return renumberWaves([...next, wave]);
  }

  if (newDelivered < currentSum) {
    let need = currentSum - newDelivered;
    for (let i = next.length - 1; i >= 0 && need > 0; i -= 1) {
      const wave = next[i];
      const scm = qtyNumber(wave.scm_quantity);
      const floor = Math.max(waveOnsiteTotal(wave), waveInstalledTotal(wave));
      const reducible = Math.max(0, scm - floor);
      const take = Math.min(reducible, need);
      if (take <= 0) continue;
      const updatedScm = scm - take;
      need -= take;
      next[i] = stampWaveDate(
        { ...wave, scm_quantity: String(updatedScm) },
        updatedScm,
        updatedScm,
        "delivery_date",
        scm,
      );
    }
    next = renumberWaves(
      next.filter(
        (wave) =>
          qtyNumber(wave.scm_quantity) > 0 ||
          waveOnsiteTotal(wave) > 0 ||
          waveInstalledTotal(wave) > 0,
      ),
    );
  }

  return next;
}

function aggregatesFromWaves(waves: CloudPoWaveDraft[]): {
  delivered: number;
  onsite: number;
  installed: number;
  delivery_date: string;
  onsite_delivery_date: string;
  installed_date: string;
} {
  const delivered = waves.reduce((sum, w) => sum + qtyNumber(w.scm_quantity), 0);
  const onsite = waves.reduce((sum, w) => sum + waveOnsiteTotal(w), 0);
  const installed = waves.reduce((sum, w) => sum + waveInstalledTotal(w), 0);
  const delivery_date =
    [...waves].reverse().find((w) => w.delivery_date.trim())?.delivery_date || "";
  const onsite_delivery_date =
    [...waves].reverse().find((w) => w.onsite_delivery_date.trim())
      ?.onsite_delivery_date || "";
  const installed_date =
    [...waves].reverse().find((w) => w.installed_date.trim())?.installed_date ||
    "";
  return {
    delivered,
    onsite,
    installed,
    delivery_date,
    onsite_delivery_date,
    installed_date,
  };
}

function applyAggregates(line: CloudPoDeliveryDraft): CloudPoDeliveryDraft {
  const agg = aggregatesFromWaves(line.delivery_waves);
  return {
    ...line,
    delivered_quantity: String(agg.delivered),
    onsite_delivered_quantity: String(agg.onsite),
    installed_quantity: String(agg.installed),
    delivery_date: agg.delivery_date,
    onsite_delivery_date: agg.onsite_delivery_date,
    installed_date: agg.installed_date,
  };
}

function wavesFromStored(
  line: CloudPoLine,
  delivered: number,
  onsite: number,
  installed: number,
): CloudPoWaveDraft[] {
  const raw = Array.isArray(line.delivery_waves) ? line.delivery_waves : [];
  if (raw.length > 0) {
    return renumberWaves(
      raw.map((wave, index) => ({
        wave_no: wave.wave_no || index + 1,
        scm_quantity: String(qtyNumber(wave.scm_quantity)),
        delivery_date: wave.delivery_date
          ? String(wave.delivery_date).slice(0, 10)
          : "",
        onsite_quantity: String(qtyNumber(wave.onsite_quantity)),
        onsite_iut_quantity: String(qtyNumber(wave.onsite_iut_quantity)),
        onsite_delivery_date: wave.onsite_delivery_date
          ? String(wave.onsite_delivery_date).slice(0, 10)
          : "",
        installed_quantity: String(qtyNumber(wave.installed_quantity)),
        installed_iut_quantity: String(qtyNumber(wave.installed_iut_quantity)),
        installed_date: wave.installed_date
          ? String(wave.installed_date).slice(0, 10)
          : "",
        mo_request: moFromStored(wave.mo_request),
        mo_request_date: wave.mo_request_date
          ? String(wave.mo_request_date).slice(0, 10)
          : "",
      })),
    );
  }
  if (delivered > 0 || onsite > 0 || installed > 0) {
    const scm = Math.max(delivered, onsite, installed);
    return [
      {
        wave_no: 1,
        scm_quantity: String(scm),
        delivery_date: line.delivery_date
          ? String(line.delivery_date).slice(0, 10)
          : "",
        onsite_quantity: String(Math.min(Math.max(onsite, installed), scm)),
        onsite_iut_quantity: "0",
        onsite_delivery_date: line.onsite_delivery_date
          ? String(line.onsite_delivery_date).slice(0, 10)
          : "",
        installed_quantity: String(Math.min(installed, Math.max(onsite, installed))),
        installed_iut_quantity: "0",
        installed_date: line.installed_date
          ? String(line.installed_date).slice(0, 10)
          : "",
        mo_request: "",
        mo_request_date: "",
      },
    ];
  }
  return [];
}

export function cloudPoLinesFullyDelivered(lines: CloudPoDeliveryDraft[]): boolean {
  const meaningful = lines.filter((line) => qtyNumber(line.quantity) > 0);
  if (meaningful.length === 0) return true;
  return meaningful.every(
    (line) => qtyNumber(line.delivered_quantity) >= qtyNumber(line.quantity),
  );
}

/** Onsite complete only when every original PO qty has been received on site. */
export function cloudPoLinesFullyDeliveredOnsite(lines: CloudPoDeliveryDraft[]): boolean {
  const meaningful = lines.filter((line) => qtyNumber(line.quantity) > 0);
  if (meaningful.length === 0) return false;
  return meaningful.every(
    (line) => qtyNumber(line.onsite_delivered_quantity) >= qtyNumber(line.quantity),
  );
}

/** Installation complete only when every original PO qty has been installed. */
export function cloudPoLinesFullyInstalled(lines: CloudPoDeliveryDraft[]): boolean {
  const meaningful = lines.filter((line) => qtyNumber(line.quantity) > 0);
  if (meaningful.length === 0) return false;
  return meaningful.every(
    (line) => qtyNumber(line.installed_quantity) >= qtyNumber(line.quantity),
  );
}

function emptyDraft(): CloudPoDeliveryDraft {
  return {
    project_name: "",
    circle_name: "",
    site_name: "",
    line_type: "",
    quantity: "",
    delivered_quantity: "0",
    onsite_delivered_quantity: "0",
    installed_quantity: "0",
    customer_po_number: "",
    document_date: "",
    delivery_date: "",
    onsite_delivery_date: "",
    installed_date: "",
    delivery_waves: [],
    iut_done: "",
    iut_yes_at: "",
    iut_new_site_name: "",
    iut_original_site_name: "",
    iut_quantity: "",
    iut_transferred_quantity: "",
    iut_transfer_dest_project_id: "",
    iut_waves: [],
    iut_received_from_project_id: "",
    iut_received_from_site: "",
  };
}

function iutFromStored(value: boolean | null | undefined): string {
  if (value === true) return "true";
  if (value === false) return "false";
  return "";
}

function lineTotalQty(line: Pick<CloudPoDeliveryDraft, "quantity" | "delivered_quantity">): number {
  const qty = qtyNumber(line.quantity);
  if (qty > 0) return qty;
  return qtyNumber(line.delivered_quantity);
}

/** SCM-delivered qty — IUT transfer cannot exceed this. */
function lineScmDeliveredQty(
  line: Pick<CloudPoDeliveryDraft, "delivered_quantity" | "delivery_waves">,
): number {
  const delivered = qtyNumber(line.delivered_quantity);
  if (delivered > 0) return delivered;
  const waves = line.delivery_waves || [];
  return waves.reduce((sum, wave) => sum + qtyNumber(wave.scm_quantity), 0);
}

/** Cap for IUT qty input / validation (SCM delivered only). */
function lineIutCapQty(
  line: Pick<CloudPoDeliveryDraft, "delivered_quantity" | "delivery_waves">,
): number {
  return lineScmDeliveredQty(line);
}

/** Old/new site qty split after a partial (or full) IUT Yes. */
export function iutSiteQtySplit(line: CloudPoDeliveryDraft): {
  hasIut: boolean;
  oldSite: string;
  oldQty: number;
  newSite: string;
  newQty: number;
  total: number;
} {
  const total = lineIutCapQty(line);
  const newSite = line.iut_new_site_name.trim();
  const hasIut = line.iut_done === "true" && Boolean(newSite);
  const oldSite =
    (line.iut_original_site_name.trim() || line.site_name.trim() || "").trim();
  if (!hasIut) {
    return {
      hasIut: false,
      oldSite: line.site_name.trim() || oldSite,
      oldQty: total,
      newSite: "",
      newQty: 0,
      total,
    };
  }
  let newQty = qtyNumber(line.iut_quantity);
  if (total > 0) newQty = Math.min(newQty, total);
  const oldQty = Math.max(0, total - newQty);
  return { hasIut: true, oldSite, oldQty, newSite, newQty, total };
}

/** Every PO line must answer IUT Yes/No; Yes needs new site + transfer qty. */
export function cloudPoLinesIutFullyAnswered(lines: CloudPoDeliveryDraft[]): boolean {
  if (lines.length === 0) return true;
  return lines.every((line) => {
    if (line.iut_done === "true") {
      return iutWavesValid(line.iut_waves, lineIutCapQty(line));
    }
    return line.iut_done === "false";
  });
}

/** Lines that would still keep delivered qty at this site (cancel needs none). */
export function iutPendingRemainingLabels(
  drafts: CloudPoDeliveryDraft[],
  materials: Array<{ category: string; raw: string | undefined }>,
): string[] {
  const plannedFor = (iutDone: string, waves: IutWaveDraft[], cap: number) =>
    iutDone === "true"
      ? Math.min(
          cap,
          iutWavesTotals(waves.filter((wave) => wave.dest_site_name.trim())).planned,
        )
      : 0;
  const out: string[] = [];
  for (const line of drafts) {
    const cap = lineIutCapQty(line);
    if (cap <= 0) continue;
    const left = cap - plannedFor(line.iut_done, line.iut_waves, cap);
    if (left > 0) out.push(`${line.line_type || "PO line"} (${left} remaining)`);
  }
  for (const { category, raw } of materials) {
    for (const line of parseTypeQtyLines(raw)) {
      const cap = materialScmCap(line);
      if (cap <= 0) continue;
      const left = cap - plannedFor(line.iut_done, line.iut_waves, cap);
      if (left > 0) {
        out.push(`${category} · ${resolvedMaterialType(line)} (${left} remaining)`);
      }
    }
  }
  return out;
}

/** True when every line answered No (IUT skip). */
export function cloudPoLinesIutAllNo(lines: CloudPoDeliveryDraft[]): boolean {
  if (lines.length === 0) return true;
  return lines.every((line) => line.iut_done === "false");
}

/** Site-level MO derived from per-wave MO (all SCM waves must have MO Yes). */
export function aggregateSiteMoFromDrafts(lines: CloudPoDeliveryDraft[]): {
  mo_request: boolean;
  mo_request_date: string | null;
} {
  const waveMos = new Map<number, { mo: string; date: string }>();
  for (const line of lines) {
    for (const wave of line.delivery_waves || []) {
      if (qtyNumber(wave.scm_quantity) <= 0) continue;
      const prev = waveMos.get(wave.wave_no);
      if (!prev || (prev.mo === "" && wave.mo_request)) {
        waveMos.set(wave.wave_no, {
          mo: wave.mo_request,
          date: wave.mo_request_date,
        });
      }
    }
  }
  if (waveMos.size === 0) {
    return { mo_request: false, mo_request_date: null };
  }
  const entries = [...waveMos.values()];
  const allYes = entries.every((e) => e.mo === "true");
  const latestDate =
    [...entries]
      .reverse()
      .find((e) => e.mo === "true" && e.date.trim())
      ?.date.trim() || null;
  return { mo_request: allYes, mo_request_date: allYes ? latestDate : null };
}

/** True when every SCM wave has MO Request = Yes. */
export function cloudPoWavesMoComplete(lines: CloudPoDeliveryDraft[]): boolean {
  return aggregateSiteMoFromDrafts(lines).mo_request;
}

/** Build editable drafts from stored cloud PO lines (or synthesize from legacy qty). */
export function draftsFromCloudPoLines(
  site: Pick<
    SiteInstallation,
    | "cloud_po_lines"
    | "server_qty"
    | "rack_qty"
    | "application"
    | "site_name"
    | "circle"
    | "cloud_name"
    | "mo_request"
    | "mo_request_date"
  >,
): CloudPoDeliveryDraft[] {
  const legacyMo = moFromStored(site.mo_request);
  const legacyMoDate = site.mo_request_date
    ? String(site.mo_request_date).slice(0, 10)
    : "";
  const raw = Array.isArray(site.cloud_po_lines) ? site.cloud_po_lines : [];
  if (raw.length > 0) {
    return raw.map((line) => {
      const quantity = line.quantity != null ? String(line.quantity) : "";
      const delivered =
        line.delivered_quantity != null ? qtyNumber(line.delivered_quantity) : 0;
      const onsite =
        line.onsite_delivered_quantity != null
          ? qtyNumber(line.onsite_delivered_quantity)
          : 0;
      const installed =
        line.installed_quantity != null ? qtyNumber(line.installed_quantity) : 0;
      let waves = wavesFromStored(line, delivered, onsite, installed);
      // Seed Wave 1 MO from legacy site-level fields when wave MO is empty.
      if (legacyMo && waves[0] && !waves[0].mo_request) {
        waves = waves.map((wave, index) =>
          index === 0
            ? {
              ...wave,
              mo_request: legacyMo,
              mo_request_date: legacyMoDate || wave.mo_request_date,
            }
            : wave,
        );
      }
      return applyAggregates({
        project_name: line.project_name?.trim() || "",
        circle_name: line.circle_name?.trim() || "",
        site_name: line.site_name?.trim() || "",
        line_type: line.line_type?.trim() || "",
        quantity,
        delivered_quantity: String(delivered),
        onsite_delivered_quantity: String(onsite),
        installed_quantity: String(installed),
        customer_po_number: line.customer_po_number?.trim() || "",
        document_date: line.document_date
          ? String(line.document_date).slice(0, 10)
          : "",
        delivery_date: line.delivery_date
          ? String(line.delivery_date).slice(0, 10)
          : "",
        onsite_delivery_date: line.onsite_delivery_date
          ? String(line.onsite_delivery_date).slice(0, 10)
          : "",
        installed_date: line.installed_date
          ? String(line.installed_date).slice(0, 10)
          : "",
        delivery_waves: waves,
        iut_done: iutFromStored(line.iut_done),
        iut_yes_at: line.iut_yes_at ? String(line.iut_yes_at) : "",
        iut_new_site_name: line.iut_new_site_name?.trim() || "",
        iut_original_site_name: line.iut_original_site_name?.trim() || "",
        iut_quantity:
          line.iut_quantity != null && line.iut_quantity !== undefined
            ? String(qtyNumber(line.iut_quantity) || "")
            : "",
        iut_transferred_quantity:
          line.iut_transferred_quantity != null &&
          line.iut_transferred_quantity !== undefined
            ? String(qtyNumber(line.iut_transferred_quantity) || "")
            : "",
        iut_transfer_dest_project_id:
          line.iut_transfer_dest_project_id?.trim() || "",
        iut_waves: parseIutWaveDrafts(line.iut_waves, line),
        iut_received_from_project_id:
          line.iut_received_from_project_id?.trim() || "",
        iut_received_from_site: line.iut_received_from_site?.trim() || "",
      });
    });
  }

  const synthesized: CloudPoDeliveryDraft[] = [];
  if (site.server_qty != null && site.server_qty > 0) {
    synthesized.push({
      ...emptyDraft(),
      project_name: site.cloud_name?.trim() || "",
      circle_name: site.circle?.trim() || "",
      site_name: site.site_name?.trim() || "",
      line_type: site.application?.trim() || "Server",
      quantity: String(site.server_qty),
    });
  }
  if (site.rack_qty != null && site.rack_qty > 0) {
    synthesized.push({
      ...emptyDraft(),
      project_name: site.cloud_name?.trim() || "",
      circle_name: site.circle?.trim() || "",
      site_name: site.site_name?.trim() || "",
      line_type: "Rack",
      quantity: String(site.rack_qty),
    });
  }
  return synthesized;
}

export function serializeCloudPoDeliveryDrafts(lines: CloudPoDeliveryDraft[]): string {
  return JSON.stringify(lines);
}

function parseWaveDraft(item: unknown, index: number): CloudPoWaveDraft {
  if (!item || typeof item !== "object") return emptyWave(index + 1);
  const row = item as Record<string, unknown>;
  return {
    wave_no:
      typeof row.wave_no === "number" && Number.isFinite(row.wave_no)
        ? Math.max(1, Math.trunc(row.wave_no))
        : index + 1,
    scm_quantity:
      row.scm_quantity == null || row.scm_quantity === ""
        ? "0"
        : String(row.scm_quantity),
    delivery_date:
      typeof row.delivery_date === "string" ? row.delivery_date.slice(0, 10) : "",
    onsite_quantity:
      row.onsite_quantity == null || row.onsite_quantity === ""
        ? "0"
        : String(row.onsite_quantity),
    onsite_iut_quantity:
      row.onsite_iut_quantity == null || row.onsite_iut_quantity === ""
        ? "0"
        : String(row.onsite_iut_quantity),
    onsite_delivery_date:
      typeof row.onsite_delivery_date === "string"
        ? row.onsite_delivery_date.slice(0, 10)
        : "",
    installed_quantity:
      row.installed_quantity == null || row.installed_quantity === ""
        ? "0"
        : String(row.installed_quantity),
    installed_iut_quantity:
      row.installed_iut_quantity == null || row.installed_iut_quantity === ""
        ? "0"
        : String(row.installed_iut_quantity),
    installed_date:
      typeof row.installed_date === "string"
        ? row.installed_date.slice(0, 10)
        : "",
    mo_request:
      row.mo_request === true || row.mo_request === "true"
        ? "true"
        : row.mo_request === false || row.mo_request === "false"
          ? "false"
          : "",
    mo_request_date:
      typeof row.mo_request_date === "string"
        ? row.mo_request_date.slice(0, 10)
        : "",
  };
}

export function parseCloudPoDeliveryDrafts(raw: string | undefined): CloudPoDeliveryDraft[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      if (!item || typeof item !== "object") return emptyDraft();
      const row = item as Record<string, unknown>;
      const delivered =
        row.delivered_quantity == null || row.delivered_quantity === ""
          ? 0
          : qtyNumber(String(row.delivered_quantity));
      const onsite =
        row.onsite_delivered_quantity == null || row.onsite_delivered_quantity === ""
          ? 0
          : qtyNumber(String(row.onsite_delivered_quantity));
      const installed =
        row.installed_quantity == null || row.installed_quantity === ""
          ? 0
          : qtyNumber(String(row.installed_quantity));
      let waves = Array.isArray(row.delivery_waves)
        ? renumberWaves(row.delivery_waves.map(parseWaveDraft))
        : [];
      if (waves.length === 0 && (delivered > 0 || onsite > 0 || installed > 0)) {
        waves = syncWavesToScmDelivered([], Math.max(delivered, onsite, installed));
        if (waves[0]) {
          waves[0] = {
            ...waves[0],
            onsite_quantity: String(Math.min(Math.max(onsite, installed), qtyNumber(waves[0].scm_quantity))),
            onsite_delivery_date:
              typeof row.onsite_delivery_date === "string"
                ? row.onsite_delivery_date.slice(0, 10)
                : "",
            installed_quantity: String(
              Math.min(installed, Math.max(onsite, installed)),
            ),
            installed_date:
              typeof row.installed_date === "string"
                ? row.installed_date.slice(0, 10)
                : "",
            delivery_date:
              typeof row.delivery_date === "string"
                ? row.delivery_date.slice(0, 10)
                : waves[0].delivery_date,
          };
        }
      }
      return applyAggregates({
        project_name: typeof row.project_name === "string" ? row.project_name : "",
        circle_name: typeof row.circle_name === "string" ? row.circle_name : "",
        site_name: typeof row.site_name === "string" ? row.site_name : "",
        line_type: typeof row.line_type === "string" ? row.line_type : "",
        quantity:
          row.quantity == null || row.quantity === "" ? "" : String(row.quantity),
        delivered_quantity: String(delivered),
        onsite_delivered_quantity: String(onsite),
        installed_quantity: String(installed),
        customer_po_number:
          typeof row.customer_po_number === "string" ? row.customer_po_number : "",
        document_date:
          typeof row.document_date === "string" ? row.document_date.slice(0, 10) : "",
        delivery_date:
          typeof row.delivery_date === "string" ? row.delivery_date.slice(0, 10) : "",
        onsite_delivery_date:
          typeof row.onsite_delivery_date === "string"
            ? row.onsite_delivery_date.slice(0, 10)
            : "",
        installed_date:
          typeof row.installed_date === "string" ? row.installed_date.slice(0, 10) : "",
        delivery_waves: waves,
        iut_done:
          row.iut_done === true || row.iut_done === "true"
            ? "true"
            : row.iut_done === false || row.iut_done === "false"
              ? "false"
              : "",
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
            : String(qtyNumber(String(row.iut_quantity))),
        iut_transferred_quantity:
          row.iut_transferred_quantity == null ||
          row.iut_transferred_quantity === ""
            ? ""
            : String(qtyNumber(String(row.iut_transferred_quantity))),
        iut_transfer_dest_project_id:
          typeof row.iut_transfer_dest_project_id === "string"
            ? row.iut_transfer_dest_project_id
            : "",
        iut_waves: parseIutWaveDrafts(row.iut_waves, row),
        iut_received_from_project_id:
          typeof row.iut_received_from_project_id === "string"
            ? row.iut_received_from_project_id
            : "",
        iut_received_from_site:
          typeof row.iut_received_from_site === "string"
            ? row.iut_received_from_site
            : "",
      });
    });
  } catch {
    return [];
  }
}

export function draftsToCloudPoLines(lines: CloudPoDeliveryDraft[]): CloudPoLine[] {
  return lines.map((line) => {
    const quantity = qtyNumber(line.quantity);
    let waves = renumberWaves(
      (line.delivery_waves || []).filter(
        (wave) =>
          qtyNumber(wave.scm_quantity) > 0 ||
          waveOnsiteTotal(wave) > 0 ||
          waveInstalledTotal(wave) > 0,
      ),
    );

    // Prefer explicit waves; otherwise derive from cumulative delivered.
    if (waves.length === 0) {
      const delivered = Math.min(
        qtyNumber(line.delivered_quantity),
        quantity || qtyNumber(line.delivered_quantity),
      );
      waves = syncWavesToScmDelivered([], delivered);
    }

    if (quantity > 0) {
      const waveSum = waves.reduce((sum, wave) => sum + qtyNumber(wave.scm_quantity), 0);
      if (waveSum > quantity) {
        waves = syncWavesToScmDelivered(waves, quantity);
      }
    }

    waves = waves.map((wave) => {
      const scm = qtyNumber(wave.scm_quantity);
      let onsiteIut = Math.min(qtyNumber(wave.onsite_iut_quantity), scm);
      let onsiteOrig = Math.min(qtyNumber(wave.onsite_quantity), scm - onsiteIut);
      let installedIut = Math.min(qtyNumber(wave.installed_iut_quantity), onsiteIut);
      let installedOrig = Math.min(qtyNumber(wave.installed_quantity), onsiteOrig);
      const onsite = onsiteOrig + onsiteIut;
      const installed = installedOrig + installedIut;
      let next: CloudPoWaveDraft = {
        ...wave,
        scm_quantity: String(scm),
        onsite_quantity: String(onsiteOrig),
        onsite_iut_quantity: String(onsiteIut),
        installed_quantity: String(installedOrig),
        installed_iut_quantity: String(installedIut),
      };
      if (scm > 0 && !next.delivery_date.trim()) {
        next = { ...next, delivery_date: todayIsoDate() };
      }
      if (scm > 0 && onsite >= scm) {
        if (!next.onsite_delivery_date.trim()) {
          next = { ...next, onsite_delivery_date: todayIsoDate() };
        }
      } else if (onsite <= 0) {
        next = { ...next, onsite_delivery_date: "" };
      }
      if (onsite > 0 && installed >= onsite) {
        if (!next.installed_date.trim()) {
          next = { ...next, installed_date: todayIsoDate() };
        }
      } else if (installed <= 0) {
        next = { ...next, installed_date: "" };
      }
      return next;
    });

    const agg = aggregatesFromWaves(waves);
    const deliveryWaves: CloudPoDeliveryWave[] = waves.map((wave) => ({
      wave_no: wave.wave_no,
      scm_quantity: qtyNumber(wave.scm_quantity),
      delivery_date: wave.delivery_date.trim() || null,
      onsite_quantity: qtyNumber(wave.onsite_quantity),
      onsite_iut_quantity: qtyNumber(wave.onsite_iut_quantity),
      onsite_delivery_date: wave.onsite_delivery_date.trim() || null,
      installed_quantity: qtyNumber(wave.installed_quantity),
      installed_iut_quantity: qtyNumber(wave.installed_iut_quantity),
      installed_date: wave.installed_date.trim() || null,
      mo_request:
        wave.mo_request === "true"
          ? true
          : wave.mo_request === "false"
            ? false
            : null,
      mo_request_date: wave.mo_request_date.trim() || null,
    }));

    const iutYes = line.iut_done === "true";
    const iutNo = line.iut_done === "false";
    const originalSite =
      line.iut_original_site_name.trim() || line.site_name.trim() || null;
    const waveTotals = iutWavesTotals(line.iut_waves);
    const hasWaves = line.iut_waves.length > 0;
    const newSite =
      (hasWaves ? waveTotals.sites : line.iut_new_site_name.trim()) || null;
    const iutCap = agg.delivered > 0 ? agg.delivered : 0;
    let iutQty = hasWaves ? waveTotals.planned : qtyNumber(line.iut_quantity);
    if (iutYes && iutCap > 0) iutQty = Math.min(Math.max(iutQty, 0), iutCap);
    else if (iutYes) iutQty = 0;

    return {
      project_name: line.project_name.trim() || null,
      circle_name: line.circle_name.trim() || null,
      // Keep line site on the original; IUT new site is tracked separately.
      site_name: iutYes ? originalSite : line.site_name.trim() || null,
      line_type: line.line_type.trim() || null,
      quantity: quantity > 0 ? quantity : null,
      delivered_quantity: agg.delivered,
      onsite_delivered_quantity: agg.onsite,
      installed_quantity: agg.installed,
      customer_po_number: line.customer_po_number.trim() || null,
      document_date: line.document_date.trim() || null,
      delivery_date: agg.delivery_date.trim() || null,
      onsite_delivery_date: agg.onsite_delivery_date.trim() || null,
      installed_date: agg.installed_date.trim() || null,
      delivery_waves: deliveryWaves.length > 0 ? deliveryWaves : null,
      iut_done: iutYes ? true : iutNo ? false : null,
      iut_yes_at: iutYes
        ? line.iut_yes_at.trim() || new Date().toISOString()
        : null,
      iut_new_site_name: iutYes ? newSite : null,
      iut_original_site_name: iutYes ? originalSite : null,
      iut_quantity: iutYes && iutQty > 0 ? iutQty : null,
      iut_transferred_quantity: (() => {
        const n = qtyNumber(line.iut_transferred_quantity);
        return n > 0 ? n : null;
      })(),
      iut_transfer_dest_project_id:
        line.iut_transfer_dest_project_id.trim() || null,
      iut_waves: iutYes ? iutWavesToStored(line.iut_waves) : null,
      iut_received_from_project_id:
        line.iut_received_from_project_id.trim() || null,
      iut_received_from_site: line.iut_received_from_site.trim() || null,
    };
  });
}

type WaveRow = {
  lineIndex: number;
  waveIndex: number;
  line: CloudPoDeliveryDraft;
  wave: CloudPoWaveDraft;
};

type WavePanelGroup = {
  waveNo: number;
  rows: WaveRow[];
  totalPoQty: number;
  prevScm: number;
  prevOnsite: number;
  prevInstalled: number;
  thisScm: number;
  thisOnsite: number;
  thisInstalled: number;
  remainingPoAfterPrev: number;
  mo_request: string;
  mo_request_date: string;
};

function buildWavePanelGroups(lines: CloudPoDeliveryDraft[]): WavePanelGroup[] {
  // Wave panels follow SCM arrivals (scm_quantity > 0).
  // Install qty input stays capped/disabled until that wave has onsite qty.
  const allWaveNos = new Set<number>();
  for (const line of lines) {
    for (const wave of line.delivery_waves || []) {
      if (qtyNumber(wave.scm_quantity) > 0) allWaveNos.add(wave.wave_no);
    }
  }
  const sorted = [...allWaveNos].sort((a, b) => a - b);
  const totalPoQty = lines.reduce((sum, line) => sum + qtyNumber(line.quantity), 0);

  return sorted.map((waveNo) => {
    const rows: WaveRow[] = [];
    let thisScm = 0;
    let thisOnsite = 0;
    let thisInstalled = 0;
    let prevScm = 0;
    let prevOnsite = 0;
    let prevInstalled = 0;

    let mo_request = "";
    let mo_request_date = "";

    lines.forEach((line, lineIndex) => {
      (line.delivery_waves || []).forEach((wave, waveIndex) => {
        const scm = qtyNumber(wave.scm_quantity);
        const onsite = waveOnsiteTotal(wave);
        const installed = waveInstalledTotal(wave);
        if (wave.wave_no < waveNo) {
          prevScm += scm;
          prevOnsite += onsite;
          prevInstalled += installed;
          return;
        }
        if (wave.wave_no !== waveNo) return;
        if (scm <= 0) return;
        rows.push({ lineIndex, waveIndex, line, wave });
        thisScm += scm;
        thisOnsite += onsite;
        thisInstalled += installed;
        if (!mo_request && wave.mo_request) {
          mo_request = wave.mo_request;
          mo_request_date = wave.mo_request_date;
        }
      });
    });

    return {
      waveNo,
      rows,
      totalPoQty,
      prevScm,
      prevOnsite,
      prevInstalled,
      thisScm,
      thisOnsite,
      thisInstalled,
      remainingPoAfterPrev: Math.max(0, totalPoQty - prevScm),
      mo_request,
      mo_request_date,
    };
  });
}

function WaveSummaryChip({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
      <span className="font-medium uppercase tracking-wide text-[10px] text-muted-foreground/80">
        {label}
      </span>
      <span className="font-semibold text-foreground">{value}</span>
    </span>
  );
}

export function CloudPoDeliveryLinesEditor({
  value,
  onChange,
  disabled,
  readOnlyDelivered = false,
  mode = "scm",
  materials,
  onMaterialsChange,
  currentProjectName,
  currentCloudName,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Project detail / overview: show delivered as text, not inputs. */
  readOnlyDelivered?: boolean;
  /** SCM edits warehouse delivery; onsite edits site receipt; install edits installed qty. */
  mode?: CloudPoDeliveryMode;
  /** IUT mode: Cable / Socket / Lugs rows in the same table. */
  materials?: IutMaterialBundle;
  onMaterialsChange?: (next: IutMaterialBundle) => void;
  /** Used to detect older IUT-received lines when project_name differs. */
  currentProjectName?: string;
  currentCloudName?: string;
}) {
  const lines = parseCloudPoDeliveryDrafts(value);
  const isIut = mode === "iut";
  const isOnsite = mode === "onsite";
  const isInstall = mode === "install";

  const [iutProjectOptions, setIutProjectOptions] = useState<
    SearchableSelectOption[]
  >([]);

  useEffect(() => {
    if (!isIut) return;
    let cancelled = false;
    void listProjects()
      .then((rows) => {
        if (cancelled) return;
        const seen = new Set<string>();
        const opts: SearchableSelectOption[] = [];
        for (const project of rows) {
          const name = (project.project_name || "").trim();
          if (!name) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          opts.push({ value: name, label: name });
        }
        opts.sort((a, b) =>
          a.label.localeCompare(b.label, undefined, { sensitivity: "base" }),
        );
        setIutProjectOptions(opts);
      })
      .catch(() => {
        if (!cancelled) setIutProjectOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isIut]);

  const scmRows = lines.map((line, index) => ({ line, index }));
  const defaultMaterialSite = (materials?.defaultSite || "").trim();
  const materialGroups: Array<{
    kind: IutMaterialKind;
    category: string;
    rows: Array<{ line: TypeQtyLineDraft; index: number }>;
  }> = isIut
      ? [
        {
          kind: "cable",
          category: IUT_MATERIAL_LABEL.cable,
          rows: activeMaterialRows(materials?.cable),
        },
        {
          kind: "socket",
          category: IUT_MATERIAL_LABEL.socket,
          rows: activeMaterialRows(materials?.socket),
        },
        {
          kind: "lug",
          category: IUT_MATERIAL_LABEL.lug,
          rows: activeMaterialRows(materials?.lug),
        },
      ]
      : [];
  const materialRowCount = materialGroups.reduce(
    (sum, group) => sum + group.rows.length,
    0,
  );

  const waveGroups =
    isOnsite || isInstall ? buildWavePanelGroups(lines) : [];

  const latestWaveNo =
    waveGroups.length > 0 ? waveGroups[waveGroups.length - 1].waveNo : null;

  const [openWaves, setOpenWaves] = useState<Record<number, boolean>>({});

  useEffect(() => {
    if (latestWaveNo == null) return;
    setOpenWaves((prev) => {
      if (prev[latestWaveNo]) return prev;
      return { ...prev, [latestWaveNo]: true };
    });
  }, [latestWaveNo]);

  function toggleWave(waveNo: number) {
    setOpenWaves((prev) => ({
      ...prev,
      [waveNo]: !(prev[waveNo] ?? waveNo === latestWaveNo),
    }));
  }

  function isWaveOpen(waveNo: number): boolean {
    return openWaves[waveNo] ?? waveNo === latestWaveNo;
  }

  function commit(next: CloudPoDeliveryDraft[]) {
    onChange(serializeCloudPoDeliveryDrafts(next.map(applyAggregates)));
  }

  function updateScmQty(sourceIndex: number, nextValue: string) {
    if (disabled || readOnlyDelivered) return;
    const next = lines.map((line, i) => {
      if (i !== sourceIndex) return line;
      const qty = qtyNumber(line.quantity);
      const raw = nextValue.trim();
      let n = raw === "" ? 0 : Number(raw);
      if (raw !== "" && !Number.isFinite(n)) return line;
      n = Math.max(0, Math.trunc(n));
      if (qty > 0) n = Math.min(n, qty);
      const waves = syncWavesToScmDelivered(line.delivery_waves || [], n);
      // Cap onsite/install per wave after SCM shrink.
      const cappedWaves = waves.map((wave) => {
        const scm = qtyNumber(wave.scm_quantity);
        let onsiteIut = Math.min(qtyNumber(wave.onsite_iut_quantity), scm);
        let onsiteOrig = Math.min(qtyNumber(wave.onsite_quantity), scm - onsiteIut);
        let installedIut = Math.min(qtyNumber(wave.installed_iut_quantity), onsiteIut);
        let installedOrig = Math.min(qtyNumber(wave.installed_quantity), onsiteOrig);
        return {
          ...wave,
          scm_quantity: String(scm),
          onsite_quantity: String(onsiteOrig),
          onsite_iut_quantity: String(onsiteIut),
          installed_quantity: String(installedOrig),
          installed_iut_quantity: String(installedIut),
        };
      });
      return applyAggregates({
        ...line,
        delivered_quantity: String(n),
        delivery_waves: cappedWaves,
      });
    });
    commit(next);
  }

  function updateWaveQty(
    lineIndex: number,
    waveIndex: number,
    nextValue: string,
    field: "onsite" | "install",
    siteLeg: WaveSiteLeg = "original",
  ) {
    if (disabled || readOnlyDelivered) return;
    const next = lines.map((line, i) => {
      if (i !== lineIndex) return line;
      const waves = [...(line.delivery_waves || [])];
      const wave = waves[waveIndex];
      if (!wave) return line;
      const shares = allocateWaveIutShares(line).get(wave.wave_no) || {
        oldShare: qtyNumber(wave.scm_quantity),
        newShare: 0,
      };
      const siteCap =
        siteLeg === "iut"
          ? shares.newShare
          : shares.oldShare ||
          (shares.newShare === 0 ? qtyNumber(wave.scm_quantity) : 0);
      const raw = nextValue.trim();
      const onsiteKey = siteLeg === "iut" ? "onsite_iut_quantity" : "onsite_quantity";
      const installedKey =
        siteLeg === "iut" ? "installed_iut_quantity" : "installed_quantity";

      if (field === "onsite") {
        const previous = qtyNumber(wave[onsiteKey]);
        if (raw === "") {
          waves[waveIndex] = stampWaveDate(
            {
              ...wave,
              [onsiteKey]: "",
              [installedKey]: "0",
            },
            0,
            siteCap,
            "onsite_delivery_date",
            previous,
          );
        } else {
          let n = Number(raw);
          if (!Number.isFinite(n)) return line;
          n = Math.max(0, Math.trunc(n));
          n = Math.min(n, siteCap);
          const installed = Math.min(qtyNumber(wave[installedKey]), n);
          waves[waveIndex] = stampWaveDate(
            {
              ...wave,
              [onsiteKey]: String(n),
              [installedKey]: String(installed),
            },
            n,
            siteCap,
            "onsite_delivery_date",
            previous,
          );
        }
      } else {
        const onsite = qtyNumber(wave[onsiteKey]);
        const inputMax = onsite > 0 ? onsite : 0;
        const previous = qtyNumber(wave[installedKey]);
        if (raw === "") {
          waves[waveIndex] = stampWaveDate(
            { ...wave, [installedKey]: "" },
            0,
            inputMax,
            "installed_date",
            previous,
          );
        } else {
          let n = Number(raw);
          if (!Number.isFinite(n)) return line;
          n = Math.max(0, Math.trunc(n));
          n = Math.min(n, inputMax);
          waves[waveIndex] = stampWaveDate(
            { ...wave, [installedKey]: String(n) },
            n,
            inputMax,
            "installed_date",
            previous,
          );
        }
      }

      return applyAggregates({ ...line, delivery_waves: renumberWaves(waves) });
    });
    commit(next);
  }

  function updateWaveMo(
    waveNo: number,
    nextMo: string,
    nextDate?: string,
  ) {
    if (disabled || readOnlyDelivered || !isOnsite) return;
    const stampedDate =
      nextMo === "true"
        ? (nextDate?.trim() || todayIsoDate())
        : nextMo === "false"
          ? (nextDate?.trim() || todayIsoDate())
          : "";
    const next = lines.map((line) => {
      const waves = (line.delivery_waves || []).map((wave) => {
        if (wave.wave_no !== waveNo || qtyNumber(wave.scm_quantity) <= 0) {
          return wave;
        }
        return {
          ...wave,
          mo_request: nextMo,
          mo_request_date: stampedDate,
        };
      });
      return applyAggregates({ ...line, delivery_waves: waves });
    });
    commit(next);
  }

  function updateIutAnswer(lineIndex: number, nextDone: string) {
    if (disabled || readOnlyDelivered || !isIut) return;
    const next = lines.map((line, i) => {
      if (i !== lineIndex) return line;
      if (nextDone === "true") {
        const original =
          line.iut_original_site_name.trim() || line.site_name.trim();
        return withIutWaveTotals({
          ...line,
          iut_done: "true",
          iut_yes_at: line.iut_yes_at.trim() || new Date().toISOString(),
          iut_original_site_name: original,
          site_name: original || line.site_name,
          iut_waves: line.iut_waves.length > 0 ? line.iut_waves : [emptyIutWave(1)],
        });
      }
      if (nextDone === "false") {
        if (iutWavesTotals(line.iut_waves).transferred > 0) return line;
        return {
          ...line,
          iut_done: "false",
          iut_yes_at: "",
          iut_new_site_name: "",
          iut_quantity: "",
          iut_waves: [],
          site_name: line.iut_original_site_name.trim() || line.site_name,
          iut_original_site_name: "",
        };
      }
      return { ...line, iut_done: "" };
    });
    commit(next);
  }

  function editPoIutWaves(lineIndex: number, edit: IutWaveEdit) {
    if (disabled || readOnlyDelivered || !isIut) return;
    const next = lines.map((line, i) =>
      i === lineIndex
        ? withIutWaveTotals({
            ...line,
            iut_waves: editIutWaves(line.iut_waves, edit, lineIutCapQty(line)),
          })
        : line,
    );
    commit(next);
  }

  function commitMaterials(
    kind: IutMaterialKind,
    updater: (drafts: TypeQtyLineDraft[]) => TypeQtyLineDraft[],
  ) {
    if (!materials || !onMaterialsChange) return;
    const key = kind === "cable" ? "cable" : kind === "socket" ? "socket" : "lug";
    const current = parseTypeQtyLines(materials[key]);
    const nextDrafts = updater(current);
    onMaterialsChange({
      ...materials,
      [key]: serializeTypeQtyLines(
        nextDrafts.length > 0 ? nextDrafts : [emptyTypeQtyLine()],
      ),
    });
  }

  function updateMaterialIutAnswer(
    kind: IutMaterialKind,
    lineIndex: number,
    nextDone: "true" | "false" | "",
  ) {
    if (disabled || readOnlyDelivered || !isIut) return;
    commitMaterials(kind, (drafts) =>
      drafts.map((line, i) => {
        if (i !== lineIndex) return line;
        const original =
          line.iut_original_site_name.trim() ||
          line.site_name.trim() ||
          defaultMaterialSite;
        if (nextDone === "true") {
          return withIutWaveTotals({
            ...line,
            iut_done: "true",
            iut_yes_at: line.iut_yes_at.trim() || new Date().toISOString(),
            iut_original_site_name: original,
            site_name: original || line.site_name,
            iut_waves: line.iut_waves.length > 0 ? line.iut_waves : [emptyIutWave(1)],
          });
        }
        if (nextDone === "false") {
          if (iutWavesTotals(line.iut_waves).transferred > 0) return line;
          return {
            ...line,
            iut_done: "false",
            iut_yes_at: "",
            iut_new_site_name: "",
            iut_quantity: "",
            iut_waves: [],
            site_name: line.iut_original_site_name.trim() || line.site_name || defaultMaterialSite,
            iut_original_site_name: "",
          };
        }
        return { ...line, iut_done: "" };
      }),
    );
  }

  function editMaterialIutWaves(
    kind: IutMaterialKind,
    lineIndex: number,
    edit: IutWaveEdit,
  ) {
    if (disabled || readOnlyDelivered || !isIut) return;
    commitMaterials(kind, (drafts) =>
      drafts.map((line, i) =>
        i === lineIndex
          ? withIutWaveTotals({
              ...line,
              iut_waves: editIutWaves(line.iut_waves, edit, materialScmCap(line)),
            })
          : line,
      ),
    );
  }

  function markAllIutNo() {
    if (disabled || readOnlyDelivered || !isIut) return;
    const next = lines.map((line) =>
      iutWavesTotals(line.iut_waves).transferred > 0
        ? line
        : {
            ...line,
            iut_done: "false",
            iut_yes_at: "",
            iut_new_site_name: "",
            iut_quantity: "",
            iut_waves: [],
            site_name: line.iut_original_site_name.trim() || line.site_name,
            iut_original_site_name: "",
          },
    );
    commit(next);
    if (materials && onMaterialsChange) {
      const clearMaterial = (raw: string) =>
        serializeTypeQtyLines(
          parseTypeQtyLines(raw).map((line) =>
            iutWavesTotals(line.iut_waves).transferred > 0
              ? line
              : {
                  ...line,
                  iut_done: "false",
                  iut_yes_at: "",
                  iut_new_site_name: "",
                  iut_quantity: "",
                  iut_waves: [],
                  site_name:
                    line.iut_original_site_name.trim() ||
                    line.site_name.trim() ||
                    defaultMaterialSite,
                  iut_original_site_name: "",
                },
          ),
        );
      onMaterialsChange({
        ...materials,
        cable: clearMaterial(materials.cable),
        socket: clearMaterial(materials.socket),
        lug: clearMaterial(materials.lug),
      });
    }
  }

  if (isIut) {
    if (scmRows.length === 0 && materialRowCount === 0) {
      return (
        <p className="text-sm text-muted-foreground">
          No type / quantity lines for IUT yet.
        </p>
      );
    }
    return (
      <div className="space-y-3">
        {!disabled && !readOnlyDelivered ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={markAllIutNo}
              className="inline-flex h-8 cursor-pointer items-center rounded-md border border-border/80 bg-card px-3 text-xs font-medium text-foreground transition-colors duration-200 hover:bg-muted"
            >
              Mark all No (skip IUT)
            </button>
            <p className="text-xs text-muted-foreground">
              Yes opens transfer waves: each wave moves a qty to a new site. Add
              more waves to send the remaining SCM qty to other sites; whatever is
              left stays on the original site. Transferred waves are locked. Cable /
              socket / lugs work the same way. All No skips IUT.
            </p>
          </div>
        ) : null}
        <div className="erp-scroll overflow-x-auto rounded-lg border border-border/70">
          <table className="w-full min-w-[1040px] text-left text-[13px]">
            <thead className="border-b border-border/70 bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">Type</th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">Qty</th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">
                  SCM qty
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">
                  Current site
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">IUT</th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">
                  IUT total
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">
                  Remaining
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">
                  Waves
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-semibold">PO</th>
              </tr>
            </thead>
            <tbody>
              {scmRows.map(({ line, index }) => {
                const qty = lineTotalQty(line);
                const scmQty = lineScmDeliveredQty(line);
                const iutCap = lineIutCapQty(line);
                const currentSite =
                  line.iut_done === "true"
                    ? line.iut_original_site_name || line.site_name
                    : line.site_name;
                const iutYes = line.iut_done === "true";
                const waveTotals = iutWavesTotals(line.iut_waves);
                const remaining = Math.max(0, iutCap - waveTotals.planned);
                return (
                  <Fragment key={`iut-po-${line.line_type}-${index}`}>
                  <tr
                    className={cn(
                      "border-b border-border/40",
                      iutYes && "border-b-0",
                    )}
                  >
                    <td className="whitespace-nowrap px-3 py-2 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        {line.line_type || "—"}
                        {isLineReceivedViaIut(
                          line,
                          currentProjectName,
                          currentCloudName,
                        ) ? (
                          <IutReceivedBadge title={iutReceivedBadgeTitle(line)} />
                        ) : null}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      {qty > 0 ? qty : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      {scmQty > 0 ? scmQty : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                      {currentSite || "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {readOnlyDelivered || disabled ? (
                        <span>
                          {line.iut_done === "true"
                            ? "Yes"
                            : line.iut_done === "false"
                              ? "No"
                              : "—"}
                        </span>
                      ) : (
                        <IutYesNoToggle
                          value={line.iut_done}
                          disabled={disabled || readOnlyDelivered}
                          onChange={(next) => updateIutAnswer(index, next)}
                        />
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums font-medium">
                      {iutYes && waveTotals.planned > 0 ? waveTotals.planned : "—"}
                    </td>
                    <td
                      className={cn(
                        "whitespace-nowrap px-3 py-2 tabular-nums",
                        iutYes && remaining > 0 ? "font-medium text-amber-700" : "text-muted-foreground",
                      )}
                    >
                      {iutYes && iutCap > 0 ? remaining : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                      {iutYes && line.iut_waves.length > 0 ? line.iut_waves.length : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">
                      {line.customer_po_number || "—"}
                    </td>
                  </tr>
                  {iutYes ? (
                    <tr className="border-b border-border/40">
                      <td colSpan={9} className="px-3 pb-3 pt-0">
                        <IutWavesPanel
                          waves={line.iut_waves}
                          cap={iutCap}
                          editable={!disabled && !readOnlyDelivered}
                          oldSite={currentSite}
                          projectOptions={iutProjectOptions}
                          label={line.line_type || "line"}
                          onEdit={(edit) => editPoIutWaves(index, edit)}
                        />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                );
              })}
              {materialGroups.flatMap((group) =>
                group.rows.map(({ line, index }) => {
                  const qty = materialTotalQty(line);
                  const scmQty = materialScmCap(line);
                  const currentSite =
                    line.iut_done === "true"
                      ? line.iut_original_site_name ||
                      line.site_name ||
                      defaultMaterialSite
                      : line.site_name || defaultMaterialSite;
                  const typeLabel = `${group.category} · ${resolvedMaterialType(line)}`;
                  const iutYes = line.iut_done === "true";
                  const waveTotals = iutWavesTotals(line.iut_waves);
                  const remaining = Math.max(0, scmQty - waveTotals.planned);
                  return (
                    <Fragment key={`iut-${group.kind}-${index}-${typeLabel}`}>
                    <tr
                      className={cn(
                        "border-b border-border/40",
                        iutYes && "border-b-0",
                      )}
                    >
                      <td className="whitespace-nowrap px-3 py-2 font-medium">
                        <span className="inline-flex items-center gap-1.5">
                          {typeLabel}
                          {isMaterialReceivedViaIut(line) ? (
                            <IutReceivedBadge title={materialReceivedBadgeTitle(line)} />
                          ) : null}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {qty > 0 ? qty : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {scmQty > 0 ? scmQty : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {currentSite || "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {readOnlyDelivered || disabled ? (
                          <span>
                            {line.iut_done === "true"
                              ? "Yes"
                              : line.iut_done === "false"
                                ? "No"
                                : "—"}
                          </span>
                        ) : (
                          <IutYesNoToggle
                            value={line.iut_done}
                            disabled={disabled || readOnlyDelivered}
                            onChange={(next) =>
                              updateMaterialIutAnswer(group.kind, index, next)
                            }
                          />
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums font-medium">
                        {iutYes && waveTotals.planned > 0 ? waveTotals.planned : "—"}
                      </td>
                      <td
                        className={cn(
                          "whitespace-nowrap px-3 py-2 tabular-nums",
                          iutYes && remaining > 0 ? "font-medium text-amber-700" : "text-muted-foreground",
                        )}
                      >
                        {iutYes && scmQty > 0 ? remaining : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                        {iutYes && line.iut_waves.length > 0 ? line.iut_waves.length : "—"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        —
                      </td>
                    </tr>
                    {iutYes ? (
                      <tr className="border-b border-border/40">
                        <td colSpan={9} className="px-3 pb-3 pt-0">
                          <IutWavesPanel
                            waves={line.iut_waves}
                            cap={scmQty}
                            editable={!disabled && !readOnlyDelivered}
                            oldSite={currentSite}
                            projectOptions={iutProjectOptions}
                            label={typeLabel}
                            onEdit={(edit) =>
                              editMaterialIutWaves(group.kind, index, edit)
                            }
                          />
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  );
                }),
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (isOnsite || isInstall) {
    if (waveGroups.length === 0) {
      return (
        <p className="text-sm text-muted-foreground">
          {isInstall
            ? "No SCM / onsite arrivals to install yet."
            : "No SCM deliveries to receive on site yet."}
        </p>
      );
    }

    return (
      <div className="space-y-3">
        {waveGroups.map((group) => {
          const open = isWaveOpen(group.waveNo);
          const panelId = `cloud-po-wave-${mode}-${group.waveNo}`;
          return (
            <div
              key={group.waveNo}
              className="overflow-hidden rounded-lg border border-border/70 bg-card"
            >
              <button
                type="button"
                onClick={() => toggleWave(group.waveNo)}
                className="flex w-full cursor-pointer items-start gap-3 px-3 py-2.5 text-left transition-colors duration-200 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={open}
                aria-controls={panelId}
              >
                <ChevronDown
                  className={cn(
                    "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
                    open ? "rotate-0" : "-rotate-90",
                  )}
                  aria-hidden
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm font-semibold text-foreground">
                      Wave {group.waveNo}
                    </span>
                    {group.waveNo === latestWaveNo ? (
                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Latest
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <WaveSummaryChip label="PO total" value={group.totalPoQty || "—"} />
                    {group.waveNo > 1 ? (
                      <>
                        <WaveSummaryChip label="Prev SCM" value={group.prevScm} />
                        <WaveSummaryChip label="Prev onsite" value={group.prevOnsite} />
                        {isInstall ? (
                          <WaveSummaryChip
                            label="Prev installed"
                            value={group.prevInstalled}
                          />
                        ) : null}
                        <WaveSummaryChip
                          label="PO left"
                          value={group.remainingPoAfterPrev}
                        />
                      </>
                    ) : null}
                    <WaveSummaryChip label="This SCM" value={group.thisScm} />
                    <WaveSummaryChip label="This onsite" value={group.thisOnsite} />
                    {isInstall ? (
                      <WaveSummaryChip
                        label="This installed"
                        value={group.thisInstalled}
                      />
                    ) : null}
                    {isOnsite ? (
                      <WaveSummaryChip
                        label="MO"
                        value={
                          group.mo_request === "true"
                            ? "Yes"
                            : group.mo_request === "false"
                              ? "No"
                              : "—"
                        }
                      />
                    ) : null}
                  </div>
                </div>
              </button>

              {open ? (
                <div id={panelId} className="border-t border-border/70">
                  {isOnsite ? (
                    <div
                      className="flex flex-wrap items-end gap-4 border-b border-border/60 bg-muted/20 px-3 py-3"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          MO Request
                          <span className="ml-2 font-normal normal-case tracking-normal text-muted-foreground/80">
                            (this wave · {group.thisScm} qty from SCM)
                          </span>
                        </p>
                        <div className="flex items-center gap-3 text-sm">
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name={`mo-wave-${group.waveNo}`}
                              className="cursor-pointer"
                              checked={group.mo_request === "true"}
                              disabled={disabled || readOnlyDelivered}
                              onChange={() => updateWaveMo(group.waveNo, "true")}
                            />
                            <span>Yes</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name={`mo-wave-${group.waveNo}`}
                              className="cursor-pointer"
                              checked={group.mo_request === "false"}
                              disabled={disabled || readOnlyDelivered}
                              onChange={() => updateWaveMo(group.waveNo, "false")}
                            />
                            <span>No</span>
                          </label>
                        </div>
                      </div>
                      {group.mo_request === "true" || group.mo_request === "false" ? (
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                            MO Request Date
                          </p>
                          <Input
                            type="date"
                            className="h-8 w-40 cursor-pointer"
                            max={todayIsoDate()}
                            value={group.mo_request_date}
                            disabled={disabled || readOnlyDelivered}
                            onChange={(e) =>
                              updateWaveMo(
                                group.waveNo,
                                group.mo_request,
                                e.target.value,
                              )
                            }
                            aria-label={`MO request date for wave ${group.waveNo}`}
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {(() => {
                    type WaveLegRow = {
                      lineIndex: number;
                      waveIndex: number;
                      line: CloudPoDeliveryDraft;
                      wave: CloudPoWaveDraft;
                      leg: WaveSiteLeg;
                      siteLabel: string;
                      siteShare: number;
                      onsiteValue: string;
                      installedValue: string;
                      showIutBadge?: boolean;
                      /** Leftover on original site after a partial IUT. */
                      showAfterIutBadge?: boolean;
                    };

                    const iutLegs: WaveLegRow[] = [];
                    const remainingLegs: WaveLegRow[] = [];

                    for (const { lineIndex, waveIndex, line, wave } of group.rows) {
                      const split = iutSiteQtySplit(line);
                      const scm = qtyNumber(wave.scm_quantity);
                      const shares = allocateWaveIutShares(line).get(wave.wave_no) || {
                        oldShare: scm,
                        newShare: 0,
                      };
                      const push = (
                        row: Omit<
                          WaveLegRow,
                          "lineIndex" | "waveIndex" | "line" | "wave"
                        >,
                      ) => {
                        const full: WaveLegRow = {
                          lineIndex,
                          waveIndex,
                          line,
                          wave,
                          ...row,
                        };
                        if (row.leg === "iut") iutLegs.push(full);
                        else remainingLegs.push(full);
                      };

                      if (!split.hasIut) {
                        const receivedViaIut = isLineReceivedViaIut(
                          line,
                          currentProjectName,
                          currentCloudName,
                        );
                        // No outgoing IUT — entire wave qty stays in Remaining only.
                        push({
                          leg: "original",
                          siteLabel: line.site_name.trim() || split.oldSite || "—",
                          siteShare: scm,
                          onsiteValue: wave.onsite_quantity,
                          installedValue: wave.installed_quantity,
                          showIutBadge: receivedViaIut,
                        });
                        continue;
                      }

                      // IUT Yes: transferred qty → IUT section.
                      if (shares.newShare > 0) {
                        push({
                          leg: "iut",
                          siteLabel: split.newSite || "IUT site",
                          siteShare: shares.newShare,
                          onsiteValue: wave.onsite_iut_quantity,
                          installedValue: wave.installed_iut_quantity,
                          showIutBadge: true,
                        });
                      }
                      // Same line also listed under Remaining at the original site
                      // (leftover qty; 0 when this wave's SCM was fully IUT'd).
                      push({
                        leg: "original",
                        siteLabel:
                          split.oldSite || line.site_name.trim() || "Original",
                        siteShare: shares.oldShare,
                        onsiteValue: wave.onsite_quantity,
                        installedValue: wave.installed_quantity,
                        showAfterIutBadge: true,
                      });
                    }

                    const renderWaveTable = (
                      title: string,
                      subtitle: string | null,
                      rows: WaveLegRow[],
                    ) => {
                      if (rows.length === 0) return null;
                      return (
                        <div className="border-t border-border/60 first:border-t-0">
                          <div className="flex flex-wrap items-center gap-2 bg-muted/25 px-3 py-2">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-foreground">
                              {title}
                            </p>
                            {subtitle ? (
                              <p className="text-[11px] text-muted-foreground">{subtitle}</p>
                            ) : null}
                          </div>
                          <div className="erp-scroll overflow-x-auto">
                            <table className="w-full min-w-[680px] text-left text-[13px]">
                              <thead className="border-b border-border/70 bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                                <tr>
                                  <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                    Type
                                  </th>
                                  <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                    Site
                                  </th>
                                  <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                    PO Qty
                                  </th>
                                  {isInstall ? (
                                    <>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Onsite
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Installed
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Remaining
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Install Date
                                      </th>
                                    </>
                                  ) : (
                                    <>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        SCM Qty
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Delivered
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Remaining
                                      </th>
                                      <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                        Delivery Date
                                      </th>
                                    </>
                                  )}
                                  <th className="whitespace-nowrap px-3 py-2 font-semibold">
                                    PO
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {rows.map((legRow) => {
                                  const { line, wave, lineIndex, waveIndex } = legRow;
                                  const fullQty = qtyNumber(line.quantity);
                                  const key = `${line.line_type}-${lineIndex}-w${wave.wave_no}-${legRow.leg}`;
                                  const siteCell = (
                                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                      {legRow.siteLabel}
                                      {legRow.showIutBadge ? (
                                        <IutReceivedBadge
                                          title={
                                            legRow.leg === "iut"
                                              ? `Transferred via IUT to ${legRow.siteLabel}`
                                              : iutReceivedBadgeTitle(line)
                                          }
                                        />
                                      ) : null}
                                      {legRow.showAfterIutBadge ? (
                                        <span className="rounded-md border border-sky-200 bg-sky-50 px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-800">
                                          After IUT
                                        </span>
                                      ) : null}
                                    </span>
                                  );

                                  if (isInstall) {
                                    const onsiteQty = qtyNumber(legRow.onsiteValue);
                                    const installedQty = qtyNumber(legRow.installedValue);
                                    const remaining = remainingQty(onsiteQty, installedQty);
                                    const inputMax = onsiteQty;
                                    return (
                                      <tr
                                        key={key}
                                        className="border-b border-border/40 last:border-0"
                                      >
                                        <td className="whitespace-nowrap px-3 py-2 font-medium">
                                          {line.line_type || "—"}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2">
                                          {siteCell}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                                          {fullQty > 0 ? fullQty : "—"}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                                          {onsiteQty > 0 ? onsiteQty : "—"}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2">
                                          {readOnlyDelivered || disabled ? (
                                            <span className="tabular-nums">
                                              {installedQty}
                                            </span>
                                          ) : (
                                            <Input
                                              type="number"
                                              min={0}
                                              max={inputMax > 0 ? inputMax : undefined}
                                              step={1}
                                              value={legRow.installedValue}
                                              className="h-8 w-24 cursor-pointer"
                                              disabled={inputMax <= 0}
                                              onChange={(e) =>
                                                updateWaveQty(
                                                  lineIndex,
                                                  waveIndex,
                                                  e.target.value,
                                                  "install",
                                                  legRow.leg,
                                                )
                                              }
                                              aria-label={`Installed quantity for ${line.line_type || "line"} ${legRow.siteLabel} wave ${wave.wave_no}`}
                                            />
                                          )}
                                        </td>
                                        <td
                                          className={cn(
                                            "whitespace-nowrap px-3 py-2 tabular-nums",
                                            remaining > 0
                                              ? "font-medium text-amber-700"
                                              : "text-emerald-700",
                                          )}
                                        >
                                          {onsiteQty > 0 ? remaining : "—"}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                                          {wave.installed_date || "—"}
                                        </td>
                                        <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">
                                          {line.customer_po_number || "—"}
                                        </td>
                                      </tr>
                                    );
                                  }

                                  const scmQty = legRow.siteShare;
                                  const onsiteQty = qtyNumber(legRow.onsiteValue);
                                  const remaining = remainingQty(scmQty, onsiteQty);
                                  return (
                                    <tr
                                      key={key}
                                      className="border-b border-border/40 last:border-0"
                                    >
                                      <td className="whitespace-nowrap px-3 py-2 font-medium">
                                        {line.line_type || "—"}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2">
                                        {siteCell}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                                        {fullQty > 0 ? fullQty : "—"}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                                        {scmQty > 0 ? scmQty : "—"}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2">
                                        {readOnlyDelivered || disabled ? (
                                          <span className="tabular-nums">{onsiteQty}</span>
                                        ) : (
                                          <Input
                                            type="number"
                                            min={0}
                                            max={scmQty > 0 ? scmQty : undefined}
                                            step={1}
                                            value={legRow.onsiteValue}
                                            className="h-8 w-24 cursor-pointer"
                                            disabled={scmQty <= 0}
                                            onChange={(e) =>
                                              updateWaveQty(
                                                lineIndex,
                                                waveIndex,
                                                e.target.value,
                                                "onsite",
                                                legRow.leg,
                                              )
                                            }
                                            aria-label={`Onsite delivered quantity for ${line.line_type || "line"} ${legRow.siteLabel} wave ${wave.wave_no}`}
                                          />
                                        )}
                                      </td>
                                      <td
                                        className={cn(
                                          "whitespace-nowrap px-3 py-2 tabular-nums",
                                          remaining > 0
                                            ? "font-medium text-amber-700"
                                            : "text-emerald-700",
                                        )}
                                      >
                                        {scmQty > 0 ? remaining : "—"}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                                        {wave.onsite_delivery_date || "—"}
                                      </td>
                                      <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">
                                        {line.customer_po_number || "—"}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div>
                        {renderWaveTable(
                          "IUT",
                          "Transferred qty at the new site",
                          iutLegs,
                        )}
                        {renderWaveTable(
                          "Remaining",
                          "Original site — leftover after IUT (0 if fully transferred)",
                          remainingLegs,
                        )}
                      </div>
                    );
                  })()}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  if (scmRows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No type / quantity lines for this project yet.
      </p>
    );
  }

  return (
    <div className="erp-scroll overflow-x-auto rounded-lg border border-border/70">
      <table className="w-full min-w-[640px] text-left text-[13px]">
        <thead className="border-b border-border/70 bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
          <tr>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Type</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Qty</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Delivered</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Remaining</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Waves</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">Delivery Date</th>
            <th className="whitespace-nowrap px-3 py-2 font-semibold">PO</th>
          </tr>
        </thead>
        <tbody>
          {scmRows.map(({ line, index }) => {
            const qty = qtyNumber(line.quantity);
            const delivered = qtyNumber(line.delivered_quantity);
            const remaining = remainingQty(qty, delivered);
            const waveCount = (line.delivery_waves || []).filter(
              (wave) => qtyNumber(wave.scm_quantity) > 0,
            ).length;
            return (
              <tr
                key={`${line.line_type}-${index}`}
                className="border-b border-border/40 last:border-0"
              >
                <td className="whitespace-nowrap px-3 py-2 font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    {line.line_type || "—"}
                    {isLineReceivedViaIut(
                      line,
                      currentProjectName,
                      currentCloudName,
                    ) ? (
                      <IutReceivedBadge title={iutReceivedBadgeTitle(line)} />
                    ) : null}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                  {qty > 0 ? qty : "—"}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  {readOnlyDelivered || disabled ? (
                    <span className="tabular-nums">{delivered}</span>
                  ) : (
                    <Input
                      type="number"
                      min={0}
                      max={qty > 0 ? qty : undefined}
                      step={1}
                      value={line.delivered_quantity}
                      className="h-8 w-24 cursor-pointer"
                      onChange={(e) => updateScmQty(index, e.target.value)}
                      aria-label={`SCM delivered quantity for ${line.line_type || "line"}`}
                    />
                  )}
                </td>
                <td
                  className={cn(
                    "whitespace-nowrap px-3 py-2 tabular-nums",
                    remaining > 0 ? "font-medium text-amber-700" : "text-emerald-700",
                  )}
                >
                  {qty > 0 ? remaining : "—"}
                </td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                  {waveCount > 0 ? waveCount : "—"}
                </td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                  {line.delivery_date || "—"}
                </td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums text-muted-foreground">
                  {line.customer_po_number || "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
