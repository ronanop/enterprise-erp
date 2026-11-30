/**
 * Fill [Employee Name]-style tokens inside an uploaded .docx template.
 * Coalesces Word split text runs so tokens survive Word's XML fragmentation.
 */

import JSZip from "jszip";
import mammoth from "mammoth";

import {
  applyHrLetterMergeFields,
  HR_LETTER_MERGE_FIELDS,
  type HrLetterMergeValues,
} from "@/lib/hr/hr-letter-merge";

function escapeXml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Merge adjacent <w:t> runs so [Employee Name] is not split across XML nodes. */
function coalesceWordTextRuns(xml: string): string {
  // Drop proofing / bookmark markers that split tokens
  let out = xml
    .replace(/<w:proofErr\b[^/]*\/>/g, "")
    .replace(/<w:bookmark(?:Start|End)\b[^/]*\/>/g, "");
  // Join consecutive text runs (keep first run properties)
  const joinRe =
    /<\/w:t><\/w:r><w:r\b[^>]*>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t\b[^>]*>/g;
  for (let i = 0; i < 60; i += 1) {
    const next = out.replace(joinRe, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

function replaceTokensInXml(xml: string, values: HrLetterMergeValues): string {
  let out = coalesceWordTextRuns(xml);
  for (const field of HR_LETTER_MERGE_FIELDS) {
    const raw = values[field.id];
    const value =
      raw != null && String(raw).trim() ? escapeXml(String(raw).trim()) : "";
    if (!out.includes(field.token)) continue;
    out = out.split(field.token).join(value);
  }
  return out;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1]! : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function uint8ToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return `data:${mime};base64,${btoa(binary)}`;
}

const DOCX_XML_PATHS = [
  "word/document.xml",
  "word/header1.xml",
  "word/header2.xml",
  "word/header3.xml",
  "word/footer1.xml",
  "word/footer2.xml",
  "word/footer3.xml",
];

/** Merge employee values into a stored .docx data URL; returns new .docx data URL. */
export async function mergeHrLetterDocx(opts: {
  docxDataUrl: string;
  values: HrLetterMergeValues;
}): Promise<string> {
  const bytes = dataUrlToUint8Array(opts.docxDataUrl);
  const zip = await JSZip.loadAsync(bytes);
  for (const path of DOCX_XML_PATHS) {
    const file = zip.file(path);
    if (!file) continue;
    const xml = await file.async("string");
    zip.file(path, replaceTokensInXml(xml, opts.values));
  }
  const out = await zip.generateAsync({ type: "uint8array" });
  return uint8ToDataUrl(out, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

/** Remove selected merge tokens from the Word XML (leave blank). */
export async function removeHrLetterTokensFromDocx(opts: {
  docxDataUrl: string;
  tokens: string[];
}): Promise<string> {
  const values: HrLetterMergeValues = {};
  for (const field of HR_LETTER_MERGE_FIELDS) {
    if (opts.tokens.includes(field.token)) values[field.id] = "";
  }
  return mergeHrLetterDocx({ docxDataUrl: opts.docxDataUrl, values });
}

/** Append a token paragraph at the end of the Word body (add field). */
export async function appendHrLetterTokenToDocx(opts: {
  docxDataUrl: string;
  token: string;
}): Promise<string> {
  const bytes = dataUrlToUint8Array(opts.docxDataUrl);
  const zip = await JSZip.loadAsync(bytes);
  const file = zip.file("word/document.xml");
  if (!file) throw new Error("Invalid Word file.");
  let xml = await file.async("string");
  const para = `<w:p><w:r><w:t xml:space="preserve">${opts.token}</w:t></w:r></w:p>`;
  if (xml.includes("</w:body>")) {
    xml = xml.replace("</w:body>", `${para}</w:body>`);
  } else {
    xml += para;
  }
  zip.file("word/document.xml", xml);
  const out = await zip.generateAsync({ type: "uint8array" });
  return uint8ToDataUrl(out, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Plain-text extract for UI preview / fallback body. */
export async function extractDocxPlainText(docxDataUrl: string): Promise<string> {
  const bytes = dataUrlToUint8Array(docxDataUrl);
  const result = await mammoth.extractRawText({ arrayBuffer: toArrayBuffer(bytes) });
  return String(result.value || "").trim();
}

/** Render a .docx data URL as HTML (Word-like preview). Returns full document HTML. */
export async function docxDataUrlToHtml(docxDataUrl: string): Promise<string> {
  const body = await docxDataUrlToBodyHtml(docxDataUrl);
  return wrapDocxPreviewDocument(body);
}

/** Inner body HTML only (no html/head wrapper) — for contenteditable preview. */
export async function docxDataUrlToBodyHtml(docxDataUrl: string): Promise<string> {
  const bytes = dataUrlToUint8Array(docxDataUrl);
  const result = await mammoth.convertToHtml({ arrayBuffer: toArrayBuffer(bytes) });
  return String(result.value || "").trim() || "<p><em>Empty document</em></p>";
}

export function wrapDocxPreviewDocument(bodyHtml: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>
    body{font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:12pt;line-height:1.45;color:#111;margin:1.25rem;background:#fff;}
    p{margin:0 0 .55em;} table{border-collapse:collapse;width:100%;} td,th{border:1px solid #ccc;padding:4px 6px;vertical-align:top;}
    img{max-width:100%;height:auto;}
    mark.hr-field{background:#fef3c7;color:#92400e;padding:0 .15em;border-radius:2px;font-family:ui-monospace,Consolas,monospace;font-size:.92em;}
    mark.hr-field.is-active{background:#fde68a;outline:2px solid #d97706;}
  </style></head><body>${bodyHtml}</body></html>`;
}

/** Highlight data-path labels (employee.name, …) inside HTML body. */
export function highlightHrFieldPathsInHtml(bodyHtml: string, activePath?: string | null): string {
  const paths = [...HR_LETTER_MERGE_FIELDS]
    .map((f) => f.dataPath)
    .sort((a, b) => b.length - a.length);
  let out = bodyHtml;
  for (const path of paths) {
    const active = activePath === path ? " is-active" : "";
    const re = new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
    out = out.replace(
      re,
      `<mark class="hr-field${active}" data-field="${path}">${path}</mark>`,
    );
  }
  return out;
}

/** Convert path labels / samples back to [Tokens] before writing Word. */
export function restoreHrTokensInText(text: string): string {
  let out = text;
  const ordered = [...HR_LETTER_MERGE_FIELDS].sort(
    (a, b) => Math.max(b.dataPath.length, b.sample.length) - Math.max(a.dataPath.length, a.sample.length),
  );
  for (const f of ordered) {
    if (out.includes(f.dataPath)) out = out.split(f.dataPath).join(f.token);
    if (f.sample && out.includes(f.sample)) out = out.split(f.sample).join(f.token);
  }
  return out;
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Build a simple .docx from editable HTML body (paragraphs + tables text).
 * Used when the user edits the Word preview and saves.
 */
export async function htmlBodyToDocxDataUrl(bodyHtml: string): Promise<string> {
  const restored = restoreHrTokensInText(
    bodyHtml
      .replace(/<\/(p|h1|h2|h3|h4|li|tr|div)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"'),
  );
  const lines = restored
    .split(/\n+/)
    .map((l) => l.trimEnd())
    .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1]!.length > 0));

  const paragraphs = (lines.length ? lines : [""])
    .map((line) => {
      const text = escapeXmlText(line);
      return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    })
    .join("");

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs}<w:sectPr/></w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypes);
  zip.folder("_rels")!.file(".rels", rels);
  zip.folder("word")!.file("document.xml", documentXml);
  const out = await zip.generateAsync({ type: "uint8array" });
  return uint8ToDataUrl(
    out,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
}

/** Merge field values into the Word file, then convert to HTML for on-screen preview. */
export async function previewMergedDocxHtml(opts: {
  docxDataUrl: string;
  values: HrLetterMergeValues;
}): Promise<string> {
  const merged = await mergeHrLetterDocx(opts);
  return docxDataUrlToHtml(merged);
}

export async function previewMergedDocxBodyHtml(opts: {
  docxDataUrl: string;
  values: HrLetterMergeValues;
}): Promise<string> {
  const merged = await mergeHrLetterDocx(opts);
  return docxDataUrlToBodyHtml(merged);
}

export function tokensPresentInText(text: string): string[] {
  return HR_LETTER_MERGE_FIELDS.filter((f) => text.includes(f.token)).map((f) => f.token);
}

/** Build a short preview string with sample/merge values applied to extracted text. */
export function previewMergedPlainText(plain: string, values: HrLetterMergeValues): string {
  return applyHrLetterMergeFields(plain, values, { blankMissing: true });
}

export function downloadDataUrl(dataUrl: string, fileName: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
