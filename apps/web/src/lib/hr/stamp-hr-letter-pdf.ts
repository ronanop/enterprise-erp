/**
 * Stamp merge-field values onto an uploaded letter PDF at click-placed positions.
 * Preserves original PDF layout (logo, tables, spacing); only overlays text.
 */

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

import type { HrLetterMergeValues } from "@/lib/hr/hr-letter-merge";
import { HR_LETTER_MERGE_FIELDS } from "@/lib/hr/hr-letter-merge";
import { HR_LETTER_CUSTOM_FIELD_ID, type HrLetterPdfField } from "@/types/hr-letters";

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1]! : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function uint8ToDataUrl(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:application/pdf;base64,${btoa(binary)}`;
}

/** Helvetica / WinAnsi-safe text. */
function pdfSafeText(text: string): string {
  return (text || "")
    .replace(/\u20B9/g, "Rs.")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "");
}

function valueForField(field: HrLetterPdfField, values: HrLetterMergeValues): string {
  if (field.fieldId === HR_LETTER_CUSTOM_FIELD_ID) {
    return String(field.customText || "").trim();
  }
  const raw = values[field.fieldId as keyof HrLetterMergeValues];
  if (raw != null && String(raw).trim()) return String(raw).trim();
  const meta = HR_LETTER_MERGE_FIELDS.find((f) => f.id === field.fieldId);
  return meta?.dataPath || field.fieldId;
}

/**
 * Copy the template PDF and draw each overlay field.
 * yPct is measured from the top in the UI; pdf-lib uses bottom-left origin.
 */
export async function stampHrLetterPdf(opts: {
  pdfDataUrl: string;
  fields: HrLetterPdfField[];
  values: HrLetterMergeValues;
}): Promise<string> {
  if (!opts.pdfDataUrl.startsWith("data:")) {
    throw new Error("Upload a letter PDF first.");
  }
  const bytes = dataUrlToUint8Array(opts.pdfDataUrl);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();

  for (const field of opts.fields) {
    const page = pages[field.pageIndex];
    if (!page) continue;
    const { width, height } = page.getSize();
    const text = pdfSafeText(valueForField(field, opts.values));
    if (!text) continue;
    const size = field.fontSize || 11;
    const x = (Math.min(100, Math.max(0, field.xPct)) / 100) * width;
    // UI y% from top → PDF y from bottom (baseline slightly below click)
    const yFromTop = (Math.min(100, Math.max(0, field.yPct)) / 100) * height;
    const y = height - yFromTop - size * 0.2;
    page.drawText(text, {
      x,
      y: Math.max(4, y),
      size,
      font,
      color: rgb(0.07, 0.07, 0.07),
      maxWidth: Math.max(40, width - x - 24),
      lineHeight: size * 1.25,
    });
  }

  const out = await doc.save();
  return uint8ToDataUrl(out);
}
