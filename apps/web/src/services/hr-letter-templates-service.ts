/**
 * HR letter templates — IndexedDB store.
 * Modes: uploaded PDF + click-to-place fields, OR typed text body → composed PDF.
 */

import { newUuid } from "@/lib/uuid";
import { idbGetJson, idbSetJson } from "@/lib/client-idb-json-store";
import {
  HR_LETTER_KIND_LABELS,
  HR_LETTER_SEED_BODIES,
} from "@/lib/hr/hr-letter-merge";
import type {
  HrLetterKind,
  HrLetterPdfField,
  HrLetterSourceMode,
  HrLetterTemplate,
} from "@/types/hr-letters";
import { HR_LETTER_CUSTOM_FIELD_ID } from "@/types/hr-letters";

const KEY = "erp_hr_letter_templates_v7";

let cache: HrLetterTemplate[] | null = null;
let loadPromise: Promise<HrLetterTemplate[]> | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function sortTemplates(rows: HrLetterTemplate[]): HrLetterTemplate[] {
  return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function normalizePdfFields(raw: unknown): HrLetterPdfField[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is HrLetterPdfField => !!f && typeof f === "object" && typeof (f as HrLetterPdfField).id === "string")
    .map((f) => ({
      id: f.id,
      fieldId: String(f.fieldId || ""),
      customText: f.customText != null ? String(f.customText) : undefined,
      pageIndex: Math.max(0, Number(f.pageIndex) || 0),
      xPct: Math.min(100, Math.max(0, Number(f.xPct) || 0)),
      yPct: Math.min(100, Math.max(0, Number(f.yPct) || 0)),
      fontSize: Math.min(36, Math.max(8, Number(f.fontSize) || 11)),
    }))
    .filter((f) => {
      if (!f.fieldId) return false;
      if (f.fieldId === HR_LETTER_CUSTOM_FIELD_ID) return !!(f.customText && f.customText.trim());
      return true;
    });
}

function seedBodyForKind(kind: HrLetterKind | undefined): string {
  if (!kind || kind === "custom") return "";
  return HR_LETTER_SEED_BODIES[kind] || "";
}

function normalizeTemplate(raw: Partial<HrLetterTemplate> & { id: string; name: string }): HrLetterTemplate {
  const hasPdf = !!(raw.pdfDataUrl && raw.pdfDataUrl.startsWith("data:"));
  const kind = (raw.kind || "custom") as HrLetterKind;
  const seedBody = seedBodyForKind(kind);
  const hasBody = !!(raw.bodyContent && raw.bodyContent.trim());
  // System / empty shells without an uploaded PDF get the Word-pack seed body so LOI works out of the box.
  const bodyContent =
    hasBody
      ? raw.bodyContent || ""
      : !hasPdf && seedBody
        ? seedBody
        : "";
  const mode: HrLetterSourceMode =
    raw.sourceMode === "text" || raw.sourceMode === "pdf"
      ? raw.sourceMode === "pdf" && !hasPdf && bodyContent
        ? "text"
        : raw.sourceMode
      : hasPdf
        ? "pdf"
        : bodyContent
          ? "text"
          : "pdf";
  return {
    id: raw.id,
    kind,
    name: raw.name,
    description: raw.description,
    sourceMode: mode,
    pdfFileName: raw.pdfFileName || "",
    pdfDataUrl: raw.pdfDataUrl?.startsWith("data:") ? raw.pdfDataUrl : "",
    pdfFields: normalizePdfFields(raw.pdfFields),
    bodyContent,
    docxFileName: raw.docxFileName || "",
    docxDataUrl: raw.docxDataUrl?.startsWith("data:") ? raw.docxDataUrl : "",
    createdAt: raw.createdAt || nowIso(),
    updatedAt: raw.updatedAt || nowIso(),
    isSystem: raw.isSystem,
  };
}

function seedTemplates(): HrLetterTemplate[] {
  const created = nowIso();
  const kinds = Object.keys(HR_LETTER_KIND_LABELS).filter((k) => k !== "custom") as Array<
    Exclude<HrLetterKind, "custom">
  >;
  return kinds.map((kind) =>
    normalizeTemplate({
      id: `seed-${kind}`,
      kind,
      name: HR_LETTER_KIND_LABELS[kind],
      description: "Edit letter text under HR → Letters, or upload a PDF letterhead.",
      sourceMode: "text",
      pdfFileName: "",
      pdfDataUrl: "",
      pdfFields: [],
      bodyContent: HR_LETTER_SEED_BODIES[kind] || "",
      docxFileName: "",
      docxDataUrl: "",
      createdAt: created,
      updatedAt: created,
      isSystem: true,
    }),
  );
}

function isTemplate(t: unknown): t is HrLetterTemplate {
  return (
    !!t &&
    typeof t === "object" &&
    typeof (t as HrLetterTemplate).id === "string" &&
    typeof (t as HrLetterTemplate).name === "string"
  );
}

async function persist(rows: HrLetterTemplate[]): Promise<void> {
  cache = sortTemplates(rows.map((r) => normalizeTemplate(r)));
  try {
    await idbSetJson(KEY, cache);
  } catch {
    /* ignore quota */
  }
}

async function loadFromStorage(): Promise<HrLetterTemplate[]> {
  try {
    const fromIdb = await idbGetJson<HrLetterTemplate[]>(KEY);
    if (Array.isArray(fromIdb) && fromIdb.length) {
      const valid = fromIdb.filter(isTemplate).map((t) => normalizeTemplate(t));
      const byKind = new Set(valid.map((t) => t.kind));
      const missing = seedTemplates().filter((s) => !byKind.has(s.kind));
      await persist([...valid, ...missing]);
      return cache!;
    }
  } catch {
    /* fall through */
  }
  await persist(seedTemplates());
  return cache!;
}

export function ensureHrLetterTemplatesLoaded(): Promise<HrLetterTemplate[]> {
  if (cache) return Promise.resolve(cache);
  if (!loadPromise) loadPromise = loadFromStorage();
  return loadPromise;
}

export async function resetHrLetterTemplatesFromSeed(): Promise<HrLetterTemplate[]> {
  cache = null;
  loadPromise = null;
  try {
    await idbSetJson(KEY, []);
  } catch {
    /* ignore */
  }
  return ensureHrLetterTemplatesLoaded();
}

function getAllSync(): HrLetterTemplate[] {
  return cache ? [...cache] : [];
}

export function listHrLetterTemplates(): HrLetterTemplate[] {
  return getAllSync().map((t) => ({ ...t }));
}

export function getHrLetterTemplate(id: string): HrLetterTemplate | null {
  return getAllSync().find((t) => t.id === id) ?? null;
}

export type HrLetterTemplateSaveInput = {
  id?: string;
  kind: HrLetterKind;
  name: string;
  description?: string;
  sourceMode: HrLetterSourceMode;
  pdfFileName?: string;
  pdfDataUrl?: string;
  pdfFields?: HrLetterPdfField[];
  bodyContent?: string;
  isSystem?: boolean;
};

export async function saveHrLetterTemplate(
  input: HrLetterTemplateSaveInput,
): Promise<HrLetterTemplate> {
  const mode = input.sourceMode === "text" ? "text" : "pdf";
  const hasPdf = !!(input.pdfDataUrl && input.pdfDataUrl.startsWith("data:"));
  const hasBody = !!(input.bodyContent && input.bodyContent.trim());
  if (mode === "pdf" && !hasPdf) {
    throw new Error("Upload a letter PDF template.");
  }
  if (mode === "text" && !hasBody) {
    throw new Error("Enter letter text (you can use tokens like [Employee Name]).");
  }
  await ensureHrLetterTemplatesLoaded();
  const all = getAllSync();
  const ts = nowIso();
  if (input.id) {
    const idx = all.findIndex((t) => t.id === input.id);
    if (idx < 0) throw new Error("Template not found.");
    const prev = all[idx]!;
    const next = normalizeTemplate({
      ...prev,
      kind: input.kind,
      name: input.name.trim() || "Untitled letter",
      description: (input.description || "").trim() || undefined,
      sourceMode: mode,
      pdfFileName: input.pdfFileName ?? prev.pdfFileName,
      pdfDataUrl: mode === "pdf" ? input.pdfDataUrl : prev.pdfDataUrl,
      pdfFields: mode === "pdf" ? (input.pdfFields ?? prev.pdfFields) : prev.pdfFields,
      bodyContent: mode === "text" ? input.bodyContent || "" : prev.bodyContent,
      updatedAt: ts,
      isSystem: input.isSystem ?? false,
      createdAt: prev.createdAt,
      id: prev.id,
    });
    all[idx] = next;
    await persist(all);
    return next;
  }
  const created = normalizeTemplate({
    id: newUuid(),
    kind: input.kind || "custom",
    name: input.name.trim() || "Untitled letter",
    description: (input.description || "").trim() || undefined,
    sourceMode: mode,
    pdfFileName: input.pdfFileName || "",
    pdfDataUrl: mode === "pdf" ? input.pdfDataUrl || "" : "",
    pdfFields: mode === "pdf" ? input.pdfFields || [] : [],
    bodyContent: mode === "text" ? input.bodyContent || "" : "",
    createdAt: ts,
    updatedAt: ts,
    isSystem: false,
  });
  all.unshift(created);
  await persist(all);
  return created;
}

export async function deleteHrLetterTemplate(id: string): Promise<boolean> {
  await ensureHrLetterTemplatesLoaded();
  const row = getAllSync().find((t) => t.id === id);
  if (!row) return false;
  if (row.isSystem) {
    const seed = seedTemplates().find((s) => s.kind === row.kind);
    if (!seed) return false;
    const all = getAllSync();
    const idx = all.findIndex((t) => t.id === id);
    if (idx < 0) return false;
    all[idx] = {
      ...seed,
      id: row.id,
      createdAt: row.createdAt,
      updatedAt: nowIso(),
      isSystem: true,
    };
    await persist(all);
    return true;
  }
  await persist(getAllSync().filter((t) => t.id !== id));
  return true;
}

export function hrLetterKinds(): HrLetterKind[] {
  return Object.keys(HR_LETTER_KIND_LABELS) as HrLetterKind[];
}
