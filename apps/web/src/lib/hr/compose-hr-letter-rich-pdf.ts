/**
 * Compose HR letter PDF from rich HTML (bold, align, font sizes).
 * Falls back to plain-text wrapping when body has no HTML tags.
 */

import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

import { buildHrLetterheadPdf } from "@/lib/hr/build-hr-letterhead-pdf";

type Align = "left" | "center" | "right";

type TextRun = {
  text: string;
  bold: boolean;
  size: number;
};

type Block = {
  align: Align;
  runs: TextRun[];
  /** True when this is an intentional blank line (Enter on empty line). */
  blank?: boolean;
};

type DrawnLine = {
  align: Align;
  runs: TextRun[];
  height: number;
};

const DEFAULT_SIZE = 10.5;
const SIZE_MIN = 8;
const SIZE_MAX = 28;
const LINE_HEIGHT_RATIO = 1.28;
const BLANK_LINE_HEIGHT = 8;

function bytesToDataUrl(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return `data:application/pdf;base64,${btoa(binary)}`;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1]! : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Helvetica/WinAnsi-safe: no CR/LF/tab (those must be line breaks, not drawText glyphs). */
function pdfSafeText(text: string): string {
  return (text || "")
    .replace(/\u20B9/g, "Rs.")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/ {2,}/g, " ");
}

export function looksLikeHrLetterHtml(body: string): boolean {
  return /<\/?(?:div|p|br|b|strong|i|em|u|span|font|h[1-6])\b/i.test(body || "");
}

function clampSize(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_SIZE;
  return Math.min(SIZE_MAX, Math.max(SIZE_MIN, n));
}

function parseAlign(style: string, attrAlign?: string | null): Align | null {
  const s = `${style || ""} ${(attrAlign || "").toLowerCase()}`;
  if (/text-align\s*:\s*center|align\s*=\s*["']?center/i.test(s) || attrAlign === "center") {
    return "center";
  }
  if (/text-align\s*:\s*right|align\s*=\s*["']?right/i.test(s) || attrAlign === "right") {
    return "right";
  }
  if (/text-align\s*:\s*left|justify|align\s*=\s*["']?left/i.test(s) || attrAlign === "left") {
    return "left";
  }
  return null;
}

function parseFontSizePx(style: string, fontSizeAttr?: string | null): number | null {
  const m = /font-size\s*:\s*([\d.]+)\s*(px|pt)?/i.exec(style || "");
  if (m) {
    const n = Number(m[1]);
    const unit = (m[2] || "px").toLowerCase();
    if (!Number.isFinite(n)) return null;
    // Editor uses CSS px; PDF uses pt (~0.75×). Cap so 14px editor ≈ 10.5pt letter body.
    return clampSize(unit === "pt" ? n : n * 0.75);
  }
  if (fontSizeAttr) {
    const legacy = Number(fontSizeAttr);
    if (Number.isFinite(legacy) && legacy >= 1 && legacy <= 7) {
      const map = [0, 8, 10, 12, 14, 18, 24, 28];
      return clampSize(map[legacy] || DEFAULT_SIZE);
    }
  }
  return null;
}

function isBoldTag(tag: string): boolean {
  return tag === "b" || tag === "strong";
}

function isBlockTag(tag: string): boolean {
  return (
    tag === "div" ||
    tag === "p" ||
    tag === "h1" ||
    tag === "h2" ||
    tag === "h3" ||
    tag === "h4" ||
    tag === "h5" ||
    tag === "h6" ||
    tag === "li"
  );
}

function headingSize(tag: string): number | null {
  if (tag === "h1") return 16;
  if (tag === "h2") return 14;
  if (tag === "h3") return 12;
  if (tag === "h4") return 11;
  return null;
}

/**
 * contenteditable often emits `<div>line<br></div>` — trailing BR must not become
 * an extra blank PDF line. Also collapse nested empty wrappers.
 */
export function normalizeHrLetterEditorHtml(html: string): string {
  if (!html || typeof document === "undefined") return html || "";
  const root = document.createElement("div");
  root.innerHTML = html;

  const clean = (el: HTMLElement) => {
    // Remove trailing <br> inside blocks (Chrome line chrome)
    while (
      el.lastChild &&
      el.lastChild.nodeType === Node.ELEMENT_NODE &&
      (el.lastChild as HTMLElement).tagName.toLowerCase() === "br"
    ) {
      el.removeChild(el.lastChild);
    }
    // Drop empty text nodes
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && !(child.textContent || "").trim()) {
        // keep a single whitespace text if it's the only content? remove
        if (el.childNodes.length > 1 || !(child.textContent || "").length) {
          el.removeChild(child);
        }
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        clean(child as HTMLElement);
      }
    }
  };
  clean(root);

  // Ensure empty blocks still have a <br> so the caret/editor keeps the line
  for (const el of Array.from(root.querySelectorAll("div,p"))) {
    if (!(el.textContent || "").trim() && el.childElementCount === 0) {
      el.innerHTML = "<br>";
    }
  }

  return root.innerHTML;
}

/** Parse rich HTML (or plain text) into draw blocks. */
export function parseHrLetterHtmlBlocks(html: string): Block[] {
  const raw = (html || "").trim();
  if (!raw) return [];

  if (typeof document === "undefined") {
    return plainTextBlocks(raw);
  }

  if (!looksLikeHrLetterHtml(raw)) {
    return plainTextBlocks(raw);
  }

  const root = document.createElement("div");
  root.innerHTML = normalizeHrLetterEditorHtml(raw);

  const blocks: Block[] = [];

  const pushContent = (align: Align, runs: TextRun[]) => {
    const cleaned = runs
      .map((r) => ({ ...r, text: pdfSafeText(r.text) }))
      .filter((r) => r.text.length > 0);
    while (cleaned.length && !cleaned[0]!.text.trim()) cleaned.shift();
    while (cleaned.length && !cleaned[cleaned.length - 1]!.text.trim()) cleaned.pop();
    if (!cleaned.length) {
      blocks.push({ align, runs: [], blank: true });
      return;
    }
    blocks.push({ align, runs: cleaned });
  };

  /** Split on <br>/newlines; trailing empty segment after content is dropped. */
  const pushFromRuns = (align: Align, runs: TextRun[]) => {
    const lines: TextRun[][] = [[]];
    for (const run of runs) {
      const parts = (run.text || "").split(/\r\n|\r|\n/);
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) lines.push([]);
        if (parts[i]) lines[lines.length - 1]!.push({ ...run, text: parts[i]! });
      }
    }
    // Drop a single trailing empty line caused by trailing <br>
    while (lines.length > 1 && lines[lines.length - 1]!.length === 0) {
      lines.pop();
    }
    for (const line of lines) {
      pushContent(align, line);
    }
  };

  const walk = (
    node: Node,
    ctx: { bold: boolean; size: number; align: Align },
    into: TextRun[],
  ) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent || "";
      if (t) into.push({ text: t, bold: ctx.bold, size: ctx.size });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === "br") {
      into.push({ text: "\n", bold: ctx.bold, size: ctx.size });
      return;
    }

    const style = el.getAttribute("style") || "";
    const nextAlign = parseAlign(style, el.getAttribute("align")) || ctx.align;
    const nextSize =
      parseFontSizePx(style, el.getAttribute("size")) ||
      headingSize(tag) ||
      ctx.size;
    const nextBold =
      ctx.bold ||
      isBoldTag(tag) ||
      /font-weight\s*:\s*(bold|[6-9]00)/i.test(style);

    if (isBlockTag(tag)) {
      // Nested blocks: only leaf-ish content for this block; nested blocks emit themselves
      const childRuns: TextRun[] = [];
      let nestedBlocks = false;
      for (const child of Array.from(el.childNodes)) {
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          isBlockTag((child as HTMLElement).tagName.toLowerCase())
        ) {
          nestedBlocks = true;
          walk(child, { bold: nextBold, size: nextSize, align: nextAlign }, []);
        } else {
          walk(child, { bold: nextBold, size: nextSize, align: nextAlign }, childRuns);
        }
      }
      // Only emit a block for this element if it has its own inline content,
      // or it is an empty line block (no nested blocks, no text).
      const hasInline = childRuns.some((r) => (r.text || "").replace(/\n/g, "").trim().length > 0);
      const onlyBreaks = childRuns.length > 0 && !hasInline;
      if (hasInline || onlyBreaks || !nestedBlocks) {
        if (!nestedBlocks || hasInline || onlyBreaks) {
          pushFromRuns(nextAlign, childRuns);
        }
      }
      return;
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child, { bold: nextBold, size: nextSize, align: nextAlign }, into);
    }
  };

  const topInline: TextRun[] = [];
  for (const child of Array.from(root.childNodes)) {
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      isBlockTag((child as HTMLElement).tagName.toLowerCase())
    ) {
      if (topInline.length) {
        pushFromRuns("left", topInline.splice(0, topInline.length));
      }
      walk(child, { bold: false, size: DEFAULT_SIZE, align: "left" }, []);
    } else {
      walk(child, { bold: false, size: DEFAULT_SIZE, align: "left" }, topInline);
    }
  }
  if (topInline.length) {
    pushFromRuns("left", topInline);
  }

  // Collapse consecutive blank lines to max 1 (tighter letters)
  const collapsed: Block[] = [];
  for (const b of blocks) {
    const isBlank = !b.runs.length || !!b.blank;
    if (isBlank && collapsed.length && (!collapsed[collapsed.length - 1]!.runs.length || collapsed[collapsed.length - 1]!.blank)) {
      continue;
    }
    collapsed.push(isBlank ? { align: b.align, runs: [], blank: true } : b);
  }
  // Trim leading/trailing blanks
  while (collapsed.length && collapsed[0]!.blank) collapsed.shift();
  while (collapsed.length && collapsed[collapsed.length - 1]!.blank) collapsed.pop();

  return collapsed;
}

function plainTextBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (blocks.length && !blocks[blocks.length - 1]!.blank) {
        blocks.push({ align: "left", runs: [], blank: true });
      }
      continue;
    }
    blocks.push({
      align: "left",
      runs: [{ text: pdfSafeText(line), bold: false, size: DEFAULT_SIZE }],
    });
  }
  return blocks;
}

function runWidth(run: TextRun, fonts: { regular: PDFFont; bold: PDFFont }): number {
  const text = pdfSafeText(run.text);
  if (!text) return 0;
  const font = run.bold ? fonts.bold : fonts.regular;
  return font.widthOfTextAtSize(text, run.size);
}

function wrapBlock(
  block: Block,
  maxWidth: number,
  fonts: { regular: PDFFont; bold: PDFFont },
): DrawnLine[] {
  if (block.blank || !block.runs.length) {
    return [{ align: block.align, runs: [], height: BLANK_LINE_HEIGHT }];
  }

  const pieces: TextRun[] = [];
  for (const run of block.runs) {
    const safe = pdfSafeText(run.text);
    if (!safe) continue;
    const parts = safe.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      const text = /^\s+$/.test(part) ? " " : part;
      pieces.push({ text, bold: run.bold, size: run.size });
    }
  }

  if (!pieces.length) {
    return [{ align: block.align, runs: [], height: BLANK_LINE_HEIGHT }];
  }

  const lines: DrawnLine[] = [];
  let current: TextRun[] = [];
  let currentW = 0;
  let lineMaxSize = DEFAULT_SIZE;

  const flush = () => {
    lines.push({
      align: block.align,
      runs: current,
      height: Math.max(lineMaxSize * LINE_HEIGHT_RATIO, 11),
    });
    current = [];
    currentW = 0;
    lineMaxSize = DEFAULT_SIZE;
  };

  for (const piece of pieces) {
    const w = runWidth(piece, fonts);
    const isSpace = /^\s+$/.test(piece.text);
    if (!isSpace && currentW + w > maxWidth && current.length > 0) {
      while (current.length && /^\s+$/.test(current[current.length - 1]!.text)) {
        current.pop();
      }
      flush();
    }
    if (isSpace && current.length === 0) continue;
    current.push(piece);
    currentW += w;
    lineMaxSize = Math.max(lineMaxSize, piece.size);
  }
  if (current.length) {
    while (current.length && /^\s+$/.test(current[current.length - 1]!.text)) {
      current.pop();
    }
    if (current.length) flush();
  }
  return lines.length ? lines : [{ align: block.align, runs: [], height: BLANK_LINE_HEIGHT }];
}

function lineWidth(line: DrawnLine, fonts: { regular: PDFFont; bold: PDFFont }): number {
  return line.runs.reduce((sum, r) => sum + runWidth(r, fonts), 0);
}

/**
 * Build multi-page letter PDF from rich HTML or plain text body.
 */
export async function composeHrLetterRichPdf(opts: {
  body: string;
  letterheadDataUrl?: string;
  companyName?: string;
  companyAddress?: string;
  logoDataUrl?: string | null;
}): Promise<string> {
  let letterhead = opts.letterheadDataUrl || "";
  if (!letterhead.startsWith("data:application/pdf")) {
    letterhead = await buildHrLetterheadPdf({
      companyName: opts.companyName,
      companyAddress: opts.companyAddress,
      logoDataUrl: opts.logoDataUrl,
    });
  }

  const margins = { top: 110, bottom: 72, left: 54, right: 54 };
  const letterheadBytes = dataUrlToBytes(letterhead);
  const letterheadDoc = await PDFDocument.load(letterheadBytes, { ignoreEncryption: true });
  if (letterheadDoc.getPageCount() < 1) {
    throw new Error("Letterhead PDF has no pages");
  }

  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const fontBold = await out.embedFont(StandardFonts.HelveticaBold);
  const fonts = { regular: font, bold: fontBold };
  const srcPage = letterheadDoc.getPage(0);
  const { width, height } = srcPage.getSize();
  const maxWidth = Math.max(40, width - margins.left - margins.right);
  const contentTop = height - margins.top;
  const contentBottom = margins.bottom;
  const color = rgb(0.12, 0.12, 0.12);

  const blocks = parseHrLetterHtmlBlocks(opts.body || "");
  const allLines: DrawnLine[] = [];
  for (const block of blocks) {
    allLines.push(...wrapBlock(block, maxWidth, fonts));
  }
  if (allLines.length === 0) allLines.push({ align: "left", runs: [], height: 12 });

  let page = (await out.copyPages(letterheadDoc, [0]))[0]!;
  out.addPage(page);
  let y = contentTop;

  const newPage = async () => {
    const [copied] = await out.copyPages(letterheadDoc, [0]);
    out.addPage(copied);
    page = copied;
    y = contentTop;
  };

  for (const line of allLines) {
    if (y - line.height < contentBottom) {
      await newPage();
    }
    if (line.runs.length) {
      const totalW = lineWidth(line, fonts);
      let x = margins.left;
      if (line.align === "center") x = margins.left + Math.max(0, (maxWidth - totalW) / 2);
      if (line.align === "right") x = margins.left + Math.max(0, maxWidth - totalW);

      const baseline = y - line.height * 0.78;
      for (const run of line.runs) {
        const text = pdfSafeText(run.text);
        if (!text) continue;
        const f = run.bold ? fontBold : font;
        page.drawText(text, {
          x,
          y: baseline,
          size: run.size,
          font: f,
          color,
        });
        x += f.widthOfTextAtSize(text, run.size);
      }
    }
    y -= line.height;
  }

  const pdfBytes = await out.save();
  return bytesToDataUrl(pdfBytes);
}

/** Strip tags for empty checks / plain previews. */
export function stripHrLetterHtml(html: string): string {
  if (!html) return "";
  if (typeof document !== "undefined" && looksLikeHrLetterHtml(html)) {
    const d = document.createElement("div");
    d.innerHTML = html;
    return (d.innerText || d.textContent || "").replace(/\u00A0/g, " ").trim();
  }
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Convert legacy plain letter body into editor HTML. */
export function plainBodyToEditorHtml(body: string): string {
  const raw = body || "";
  if (!raw.trim()) return "";
  if (looksLikeHrLetterHtml(raw)) return normalizeHrLetterEditorHtml(raw);
  return raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const esc = line
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<div>${esc || "<br>"}</div>`;
    })
    .join("");
}
