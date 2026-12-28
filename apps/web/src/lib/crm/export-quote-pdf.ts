/**
 * Quotation PDF export matching `QT_USB-RJ45 Adaptor.docx` / Cache letterhead:
 * CACHE logo left, Women Owned logo right, seller address under CACHE,
 * Validity / Ref / Date stacked on the right, gray Grand Total + Terms boxes.
 */
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import { formatCrmCode } from "@/lib/crm/format-crm-code";
import { downloadPdf, openPdfInNewTab } from "@/lib/crm/open-pdf-preview";
import { stripEmployeeCodeSuffix } from "@/lib/crm/session-employee";
import type { Quote, QuoteLine } from "@/services/sales-crm-service";

export type QuoteExportSeller = {
  companyName: string;
  companyCode?: string;
  address: string;
  gst: string;
  orderToName: string;
};

export type QuoteExportInput = {
  quote: Quote;
  lines: QuoteLine[];
  seller: QuoteExportSeller;
  customerName: string;
  customerAddress: string;
  subject: string;
  ownerName: string;
  coverLetter?: string | null;
  termsOverride?: string | null;
  deliveryPeriod?: string | null;
  paymentTerms?: string | null;
};

/** Fixed Cache Technologies letterhead from the QT template (fallback only). */
export const CACHE_LETTERHEAD: QuoteExportSeller = {
  companyName: "Cache Technologies",
  companyCode: "CT",
  address: "L-31 Kailash Colony , New Delhi 110048",
  gst: "GST:07AAWPG7418G2ZC",
  orderToName: "Cache technologies",
};

/**
 * Quote PDF Ref. prefix from the chosen Cache Legal Entity name on the quote.
 * Digitech → CDPL, Technologies → CT, Vyuha → VPL, Caliper(s) → CC.
 */
export function quoteRefPrefixFromEntityName(entityName: string | null | undefined): string {
  const blob = (entityName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!blob) return "CT";
  // Order matters: Digitech must win before a generic "technolog*" match.
  if (/\bdigitech\b/.test(blob) || blob.includes("digitech")) return "CDPL";
  if (/\bvyuha\b/.test(blob) || blob.includes("vyuha")) return "VPL";
  if (/\bcalipers?\b/.test(blob) || blob.includes("caliper")) return "CC";
  if (blob.includes("technolog")) return "CT";
  return "CT";
}

/** Mirrors ``modules.crm.domain.quote_terms.DEFAULT_GENERAL_TERMS`` for empty-terms PDF fallback. */
export const QUOTE_DEFAULT_GENERAL_TERMS = `General Terms & Conditions
1. Price validity: prices are valid for 15 days from the quote date unless stated otherwise.
2. Taxes: GST and other applicable taxes are extra at the prevailing rate.
3. Delivery lead time: indicative only and subject to OEM / distributor confirmation; it is confirmed on order acceptance.
4. Currency fluctuation: prices assume the INR/USD rate on the quote date. A movement of up to 2% is absorbed by us; beyond 2% the price will be renegotiated.
5. Payment terms: as agreed on the purchase order; delayed payments attract interest at 1% per month.
6. Warranty: as per OEM warranty terms, starting from the OEM invoice date.
7. Installation: included only where explicitly quoted.
8. Orders once placed with the OEM cannot be cancelled or returned.`;

/** Imported records use these as "unknown" — never print them as an address. */
const ADDRESS_PLACEHOLDER_RE = /^(n\/?a|none|null|nil|-+|\.+|0+)$/i;

function addressPart(part: string | null | undefined): string {
  const value = (part || "").trim().replace(/,+$/, "").trim();
  return value && !ADDRESS_PLACEHOLDER_RE.test(value) ? value : "";
}

export function joinAddressParts(parts: Array<string | null | undefined>): string {
  return parts.map(addressPart).filter(Boolean).join(", ");
}

/** True when street / city / state / zip carry real data (country alone is not an address). */
export function hasAddressDetail(parts: Array<string | null | undefined>): boolean {
  return parts.slice(0, -1).some((part) => Boolean(addressPart(part)));
}

/** Seller letterhead from lead-selected Cache Legal Entity on the quote. */
export function sellerFromQuoteEntity(quote: Quote): QuoteExportSeller {
  const name = (quote.entity_name || "").trim() || CACHE_LETTERHEAD.companyName;
  const address = (quote.entity_address || "").trim() || CACHE_LETTERHEAD.address;
  const gstRaw = (quote.entity_gst || "").trim();
  const gst = gstRaw
    ? gstRaw.toUpperCase().startsWith("GST")
      ? gstRaw
      : `GST:${gstRaw}`
    : CACHE_LETTERHEAD.gst;
  return {
    companyName: name,
    companyCode: quoteRefPrefixFromEntityName(name),
    address,
    gst,
    orderToName: name,
  };
}

function normParty(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Customer “To” party — account/billing snapshot, never Cache Legal Entity. */
export function customerPartyFromQuote(
  quote: Quote,
  overrides?: { name?: string | null; address?: string | null },
): { name: string; address: string } {
  const entityName = normParty(quote.entity_name);

  let name = (overrides?.name || quote.account_name || "").trim();
  // Guard: account_name must not accidentally be the selling entity.
  if (name && entityName && normParty(name) === entityName) {
    name = "";
  }

  const billingParts = [
    quote.billing_street,
    quote.billing_city,
    quote.billing_state,
    quote.billing_zip,
    quote.billing_country,
  ];
  const billing = joinAddressParts(billingParts);
  const fallback = (overrides?.address || "").trim();
  // Quote billing snapshot is what the user edits on the quote; lead/company
  // address is only a fallback when the quote has no real billing address.
  // A saved billing address is always the customer's, even when the quote's
  // Entity Address was filled with the same text. Clearing it here left the
  // PDF "To" block blank.
  const address = hasAddressDetail(billingParts) ? billing : fallback || billing;

  return {
    name: name || "-",
    address: address || "-",
  };
}

const MARGIN_L = 2.49;
const MARGIN_R = 2.49;
const PAGE_W = 210;
const PAGE_H = 297;

const BODY_X = MARGIN_L + 5.6268;
const CONTENT_RIGHT = PAGE_W - MARGIN_R;

const CACHE_LOGO = { path: "/quote-export/cache-logo.png", w: 47.076, h: 17.687 };
const WOMEN_LOGO = { path: "/quote-export/women-owned.jpeg", w: 38.034, h: 16.095 };

/** Content stays above this band so the footer line is never covered. */
const FOOTER_BAND = 16;

const TEXT: [number, number, number] = [0x10, 0x10, 0x10];
const BORDER: [number, number, number] = [0xe2, 0xde, 0xca];
const HEAD_FILL: [number, number, number] = [0xef, 0xef, 0xef];
const BOX_FILL: [number, number, number] = [0xd8, 0xd8, 0xd8];

/** jsPDF Helvetica is WinAnsi - strip / replace unsupported glyphs. */
function pdfSafe(text: string): string {
  return text
    .replace(/\u20B9/g, "Rs.") // ₹
    .replace(/[\u2013\u2014\u2212]/g, "-") // en/em/minus dashes
    .replace(/\u00A0/g, " ")
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "");
}

function formatMoney(value: number | string | null | undefined, fractionDigits = 2): string {
  const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toLocaleString("en-IN", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

function formatQty(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  if (Math.abs(safe - Math.round(safe)) < 1e-9) return String(Math.round(safe));
  return safe.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function formatTableTotal(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
  const safe = Number.isFinite(n) ? n : 0;
  const fixed = Math.round(safe * 100) / 100;
  if (Math.abs(fixed * 10 - Math.round(fixed * 10)) < 1e-9) {
    return fixed.toLocaleString("en-IN", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }
  return formatMoney(fixed, 2);
}

function formatMoneyLabel(value: number | string | null | undefined): string {
  return `Rs. ${formatMoney(value, 2)}`;
}

function formatDisplayDate(value: string | null | undefined): string {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return pdfSafe(value);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
}

function formatDisplayDateTime(value: string | null | undefined): string {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return pdfSafe(value || "");
  return d.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * PDF “Ref.” value = the quote number (same as on-screen Quote No.),
 * not a synthetic entity/FY code like CT/26-27/V1.
 */
export function buildQuoteRef(quote: Quote): string {
  const base = formatCrmCode(quote.quote_no) || (quote.quote_no || "").trim();
  if (!base) return "-";
  // Deal quote numbers (…/Q3) already carry the version; legacy series do not.
  if (/\/Q\d+$/.test(base)) return base;
  const rev = Math.max(1, Number(quote.quote_revision) || 1);
  return rev > 1 ? `${base} V${rev}` : base;
}

function defaultCoverLetter(): string {
  return (
    "Thank you for your inquiry. As requested, please find our offer below, along with the terms and " +
    "conditions related to the sale. We trust our quotation meets your requirements and look forward to " +
    "receiving your esteemed order. Should you require any further clarification or information, please do " +
    "not hesitate to contact the undersigned. We remain committed to providing you with our best services at all times."
  );
}

function defaultTerms(_input: QuoteExportInput): string {
  return QUOTE_DEFAULT_GENERAL_TERMS;
}

async function loadImageDataUrl(path: string): Promise<string> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Failed to load ${path}`);
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Failed to read ${path}`));
    reader.readAsDataURL(blob);
  });
}

function writeLines(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
): number {
  const lines = doc.splitTextToSize(pdfSafe(text), maxWidth) as string[];
  for (const line of lines) {
    doc.text(line, x, y);
    y += lineHeight;
  }
  return y;
}

function drawFilledBox(doc: jsPDF, x: number, y: number, w: number, h: number): void {
  doc.setFillColor(...BOX_FILL);
  doc.rect(x, y, w, h, "F");
}

function drawFooter(doc: jsPDF): void {
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...TEXT);
  doc.text(
    "This is a system-generated quotation; therefore, no signature is required.",
    PAGE_W / 2,
    PAGE_H - 8,
    { align: "center" },
  );
}

/**
 * Legacy letterhead helper — prefers quote Cache Legal Entity when provided,
 * otherwise the fixed Cache Technologies QT template.
 */
export async function loadSellerLetterhead(
  _companyId?: string | null,
  _branchId?: string | null,
  quote?: Quote | null,
): Promise<QuoteExportSeller> {
  if (quote) return sellerFromQuoteEntity(quote);
  return { ...CACHE_LETTERHEAD };
}

export function buildQuoteExportFilename(quote: Quote, subject?: string | null): string {
  const code = (quote.quote_no || "Quote")
    .replace(/[\\/]+/g, "_")
    .replace(/[:*?"<>|]+/g, "-")
    .trim()
    .replace(/\s+/g, "_");
  const rev = Math.max(1, Number(quote.quote_revision) || 1);
  const versionSuffix = `_V${rev}`;
  const titleSource = (quote.project_title || quote.subject || subject || "").trim();
  const title = titleSource
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 60);
  const genericTitle =
    !title ||
    /^test\d*$/i.test(title) ||
    title.toLowerCase() === code.toLowerCase().replaceAll("_", "/");
  if (!genericTitle) {
    const safeTitle = title.replace(/\s+/g, "_");
    return `Quotation_${code}_${safeTitle}${versionSuffix}.pdf`;
  }
  return `Quotation_${code || "Quote"}${versionSuffix}.pdf`;
}

export async function exportQuotePdf(
  input: QuoteExportInput,
  options?: { download?: boolean; asBase64?: boolean },
): Promise<{ filename: string; base64?: string } | void> {
  const [cacheLogo, womenLogo] = await Promise.all([
    loadImageDataUrl(CACHE_LOGO.path),
    loadImageDataUrl(WOMEN_LOGO.path),
  ]);

  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const { quote, lines } = input;
  // Letterhead + Ref both follow the quote's chosen Cache Legal Entity.
  const seller = sellerFromQuoteEntity(quote);
  const subject = (input.subject || quote.subject || "Quotation").trim();
  const ownerName = stripEmployeeCodeSuffix(
    (input.ownerName || quote.owner_name || "-").trim(),
  ) || "-";
  const customerFallback = customerPartyFromQuote(quote);
  const customerName = (input.customerName || customerFallback.name || "-")
    .trim()
    .toUpperCase();
  const customerAddress = (input.customerAddress || customerFallback.address || "-").trim();
  const termsText =
    (input.termsOverride || quote.terms || "").trim() || defaultTerms({ ...input, seller });
  const cover = (input.coverLetter || "").trim() || defaultCoverLetter();
  const ref = buildQuoteRef(quote);
  const validity = formatDisplayDate(quote.valid_until);
  const quoteDate = formatDisplayDateTime(quote.revision_date || quote.created_at);

  const bodyWidth = CONTENT_RIGHT - BODY_X;
  const contentBottom = PAGE_H - FOOTER_BAND;

  // ── Logos: CACHE left, Women Owned right (page-right aligned) ───────────
  const logoY = 14;
  const womenX = CONTENT_RIGHT - WOMEN_LOGO.w;
  const womenY = logoY + (CACHE_LOGO.h - WOMEN_LOGO.h) / 2;
  doc.addImage(cacheLogo, "PNG", BODY_X, logoY, CACHE_LOGO.w, CACHE_LOGO.h);
  doc.addImage(womenLogo, "JPEG", womenX, womenY, WOMEN_LOGO.w, WOMEN_LOGO.h);

  // Left letterhead stays in its own column so a long address cannot run into
  // Price Validity / Ref / Date, which stay right-aligned under the logo.
  const rightColW = 72;
  const leftMaxW = bodyWidth - rightColW - 8;
  const headLineH = 4.6;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...TEXT);
  let leftY = logoY + CACHE_LOGO.h + 5;
  leftY = writeLines(doc, seller.companyName, BODY_X, leftY, leftMaxW, headLineH);
  leftY = writeLines(doc, seller.address, BODY_X, leftY, leftMaxW, headLineH);
  leftY = writeLines(doc, seller.gst, BODY_X, leftY, leftMaxW, headLineH);

  let rightY = logoY + CACHE_LOGO.h + 5;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  for (const line of [
    `Price Validity Date: ${validity}`,
    `Ref.: ${ref}`,
    `Date: ${quoteDate}`,
  ]) {
    const wrapped = doc.splitTextToSize(pdfSafe(line), rightColW) as string[];
    for (const part of wrapped) {
      doc.text(part, CONTENT_RIGHT, rightY, { align: "right" });
      rightY += headLineH;
    }
  }

  let y = Math.max(leftY, rightY) + 8;

  // ── To / customer / subject (full content width, aligned to the letterhead) ─
  const bodyLineH = 5.2;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(...TEXT);
  doc.text("To,", BODY_X, y);
  y += bodyLineH;
  y = writeLines(doc, customerName, BODY_X, y, bodyWidth, bodyLineH);
  y = writeLines(doc, customerAddress, BODY_X, y, bodyWidth, bodyLineH);
  y += 1.5;
  doc.setFont("helvetica", "bold");
  y = writeLines(doc, `Subject - ${subject}`, BODY_X, y, bodyWidth, bodyLineH) + 4;
  doc.setFont("helvetica", "normal");

  doc.text("Dear Sir/Mam,", BODY_X, y);
  y += bodyLineH + 1.5;
  y = writeLines(doc, cover, BODY_X, y, bodyWidth, 5.4) + 7;

  // ── Line items. Type is omitted; description takes the freed width. ─────
  const sorted = [...lines].sort((a, b) => (a.line_no ?? 0) - (b.line_no ?? 0));
  const fixedCols = [12, 40, 22, 14, 26, 24];
  const descW = bodyWidth - fixedCols.reduce((sum, width) => sum + width, 0);
  const cols = [fixedCols[0], fixedCols[1], fixedCols[2], descW, fixedCols[3], fixedCols[4], fixedCols[5]];

  autoTable(doc, {
    startY: y,
    margin: { left: BODY_X, right: MARGIN_R, bottom: FOOTER_BAND },
    tableWidth: bodyWidth,
    head: [["S.No", "Product Name", "HSN/SAC", "Item Description", "Qty", "Unit Price", "Total"]],
    body: sorted.map((line, idx) => [
      String(line.line_no || idx + 1),
      pdfSafe(line.product_name || ""),
      pdfSafe(line.hsn_sac || ""),
      pdfSafe(line.description || ""),
      formatQty(line.qty),
      formatMoney(line.unit_sell, 2),
      formatTableTotal(line.line_total),
    ]),
    theme: "grid",
    styles: {
      font: "helvetica",
      fontSize: 9,
      cellPadding: { top: 2.4, bottom: 2.4, left: 1.6, right: 1.6 },
      valign: "middle",
      textColor: TEXT,
      lineColor: BORDER,
      lineWidth: 0.28,
      overflow: "linebreak",
      minCellHeight: 9,
    },
    headStyles: {
      fillColor: HEAD_FILL,
      textColor: TEXT,
      fontStyle: "bold",
      fontSize: 8.5,
      halign: "left",
      valign: "middle",
      minCellHeight: 10,
    },
    columnStyles: {
      0: { cellWidth: cols[0], halign: "center" },
      1: { cellWidth: cols[1] },
      2: { cellWidth: cols[2], halign: "center" },
      3: { cellWidth: cols[3] },
      4: { cellWidth: cols[4], halign: "right" },
      5: { cellWidth: cols[5], halign: "right" },
      6: { cellWidth: cols[6], halign: "right" },
    },
    didDrawPage: () => {
      drawFooter(doc);
    },
  });

  const lastTable = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable;
  y = (lastTable?.finalY ?? y) + 5.6;

  function ensureSpace(needed: number) {
    if (y + needed <= contentBottom) return;
    doc.addPage();
    y = 16;
    drawFooter(doc);
  }

  // ── Grand Total, right edge flush with the line-item table ──────────────
  const gtW = 102;
  const gtH = 8;
  const gtX = CONTENT_RIGHT - gtW;
  const freight = Number(quote.freight) || 0;
  if (freight > 0) {
    ensureSpace(gtH * 2 + 6);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...TEXT);
    doc.text(
      pdfSafe(`Freight Charges : ${formatMoneyLabel(freight)}`),
      gtX + gtW - 3,
      y + 4.5,
      { align: "right" },
    );
    y += 7;
  }
  ensureSpace(gtH + 6);
  drawFilledBox(doc, gtX, y, gtW, gtH);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...TEXT);
  doc.text(
    pdfSafe(`Grand Total : ${formatMoneyLabel(quote.grand_total)}`),
    gtX + gtW - 3,
    y + 5.3,
    { align: "right" },
  );
  y += gtH + 6;

  // ── Terms, left edge flush with the letterhead ──────────────────────────
  const termsX = BODY_X;
  const termsW = Math.min(128, bodyWidth);
  const titleH = 8;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const termLines = doc.splitTextToSize(pdfSafe(termsText), termsW - 8) as string[];
  const bodyH = Math.max(24, 6 + termLines.length * 4.2);
  ensureSpace(titleH + bodyH + 16);
  drawFilledBox(doc, termsX, y, termsW, titleH);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("TERMS AND CONDITIONS:", termsX + 3, y + 5.3);
  y += titleH;

  drawFilledBox(doc, termsX, y, termsW, bodyH);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  let ty = y + 5;
  for (const line of termLines) {
    doc.text(line, termsX + 3, ty);
    ty += 4.2;
  }
  y += bodyH + 8;

  ensureSpace(14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(...TEXT);
  doc.text("Thanks and Regards,", BODY_X, y);
  y += 5.2;
  doc.setFont("helvetica", "bold");
  doc.text(pdfSafe(ownerName), BODY_X, y);

  drawFooter(doc);
  const filename = buildQuoteExportFilename(quote, subject);
  if (options?.asBase64) {
    const dataUri = doc.output("datauristring") as string;
    const base64 = dataUri.includes(",") ? dataUri.split(",")[1] : dataUri;
    return { filename, base64 };
  }
  if (options?.download) {
    downloadPdf(doc, filename);
    return { filename };
  }
  openPdfInNewTab(doc, filename);
  return { filename };
}

/** Download quote PDF. */
export async function downloadQuotePdf(input: QuoteExportInput): Promise<void> {
  await exportQuotePdf(input, { download: true });
}

/** Build quote print PDF as base64 for email / API upload. */
export async function buildQuotePdfBase64(
  input: QuoteExportInput,
): Promise<{ filename: string; base64: string }> {
  const result = await exportQuotePdf(input, { asBase64: true });
  if (!result?.base64) {
    throw new Error("Failed to generate quotation PDF");
  }
  return { filename: result.filename, base64: result.base64 };
}
