import { GState, jsPDF } from "jspdf";

import {
  entityGstState,
  formatEntityGstBlock,
  resolveCompanyEntity,
} from "@/config/company-entities";
import {
  companyPoLocationByEntityCode,
  defaultShippingIdForLocation,
  formatCompanyBillingAddress,
  formatCompanyShippingAddress,
  stripGstPanFromAddress,
} from "@/utils/company-po-locations";
import { normalizeIndianState, stateFromGstin } from "@/utils/indian-states";
import { formatVendorPdfAddress } from "@/utils/vendor-oem-match";
import { loadCacheLogo } from "@/utils/load-cache-logo";
import { pdfImageFormat } from "@/utils/pdf-letterhead";
import {
  amountInIndianWords,
  amountInUsdWords,
  dash,
  formatInrPdf,
  formatPoDateSlash,
  formatUsdPdf,
} from "@/utils/purchase-order-amount-words";

export type PurchaseOrderPdfInput = {
  company: {
    name: string;
    addressLines: string[];
    phone: string;
    logoUrl?: string;
    gstin?: string;
    pan?: string;
    serviceTaxNo?: string;
  };
  supplier: { name: string; address: string };
  customerGstin?: string;
  orderRef?: string;
  poNumber: string;
  date: string;
  /** Vendor expected delivery date printed under Date. */
  vendorEdd?: string;
  billingAddress: string;
  shippingAddress: string;
  currency: "INR" | "USD";
  paymentTerms: string;
  authorizedSignatoryName?: string;
  lines: Array<{
    partNo: string;
    description: string;
    hsnCode?: string;
    qty: number;
    unitPriceInr: number;
    rateCurrency?: "INR" | "USD";
  }>;
  distributionChargesInr?: number;
  /** Freight charge (INR) — shown as its own total row and added to the PO value. */
  freightChargesInr?: number;
  taxes: Array<{ label: string; amountInr: number }>;
  termsAndConditions: string[];
};

/** Exact CACHE PO terms (page 2). */
export const CACHE_PO_TERMS = [
  "Purchaser, its group Companies and associates are committed to operating its businesses conforming to the highest moral and ethical standards. The Seller/Service Provider is required to be committed to acting professionally, fairly and with integrity in all its business dealings and relationships wherever it operates, and to implementing and enforcing effective systems to counter bribery and unethical practices. The Seller/Service Provider shall comply with all applicable anti-bribery and anti-corruption laws of India and international transactions under this Purchase Order.",
  "Both Purchaser and Seller/Service Provider shall comply with all applicable export control laws, trade sanctions, related regulations, and ensure that the goods and services procured under this Purchase Order are not in violation of such laws.",
  "Compliance with the Company's Anti-Corruption and Anti-Bribery Policy and Export Control and Trade Compliance Policy, as amended from time to time available at https://www.cachedigitech.com/policies is mandatory.",
];

const DEFAULT_CACHE_COMPANY = {
  name: "CACHE DIGITECH PVT LTD",
  addressLines: [
    "L-31, Kailash Colony,",
    "New Delhi, Delhi-110048, India",
  ],
  phone: "011-47105700-25",
  gstin: "07AAACC4248H1ZU",
  pan: "AAACC4248H",
  serviceTaxNo: "AAACC4248HSD001",
} as const;

const KAILASH_BILLING = [
  "CACHE DIGITECH PVT LTD",
  "L-31, Kailash Colony,",
  "New Delhi, Delhi-110048, India",
].join("\n");

const PEACH: [number, number, number] = [248, 224, 200];
const HEADER_GRAY: [number, number, number] = [232, 236, 241];

function computeTotals(input: PurchaseOrderPdfInput) {
  const lineRows = input.lines.map((line, index) => {
    const isUsd = (line.rateCurrency || "INR") === "USD";
    return {
      ...line,
      sNo: index + 1,
      isUsd,
      lineTotal: line.qty * line.unitPriceInr,
    };
  });
  const allUsd = lineRows.length > 0 && lineRows.every((row) => row.isUsd);
  const subtotal = lineRows.reduce((sum, row) => {
    if (allUsd) return sum + row.lineTotal;
    return row.isUsd ? sum : sum + row.lineTotal;
  }, 0);
  const distribution = allUsd ? 0 : (input.distributionChargesInr ?? 0);
  const freight = allUsd ? 0 : Math.max(0, Number(input.freightChargesInr) || 0);
  const taxTotal = allUsd ? 0 : input.taxes.reduce((sum, tax) => sum + tax.amountInr, 0);
  return {
    lineRows,
    subtotal,
    distribution,
    freight,
    taxTotal,
    allUsd,
    grandTotal: subtotal + distribution + freight + taxTotal,
  };
}

/**
 * Break a long one-line address into short lines: at most 4 words per line.
 * Existing line breaks (city / state / pincode / country) are kept.
 */
export function breakAddressLines(address: string, maxWords = 4): string[] {
  const out: string[] = [];
  for (const rawLine of (address || "").split(/\r?\n/)) {
    const words = rawLine.trim().split(/\s+/).filter(Boolean);
    let current: string[] = [];
    for (const word of words) {
      current.push(word);
      if (current.length >= maxWords) {
        out.push(current.join(" "));
        current = [];
      }
    }
    if (current.length > 0) out.push(current.join(" "));
  }
  return out;
}

function wrap(doc: jsPDF, text: string, maxWidth: number): string[] {
  return doc.splitTextToSize(dash(text), maxWidth) as string[];
}

function strokeRect(doc: jsPDF, x: number, y: number, w: number, h: number) {
  doc.setDrawColor(0);
  doc.setLineWidth(0.35);
  doc.rect(x, y, w, h);
}

/** Diagonal DRAFT PO mark - only for unfinalized PDF previews. */
function applyPreviewWatermark(doc: jsPDF) {
  const pageCount = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  let gstateOk = true;
  try {
    const soft = new GState({ opacity: 0.38 });
    const solid = new GState({ opacity: 1 });
    for (let page = 1; page <= pageCount; page += 1) {
      doc.setPage(page);
      doc.setGState(soft);
      doc.setTextColor(185, 28, 28);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(58);
      doc.text("DRAFT PO", pageW / 2, pageH / 2, {
        align: "center",
        angle: 32,
      });
      doc.setGState(solid);
      doc.setTextColor(0, 0, 0);
    }
  } catch {
    gstateOk = false;
  }
  if (gstateOk) return;
  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.setTextColor(248, 113, 113);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(58);
    doc.text("DRAFT PO", pageW / 2, pageH / 2, {
      align: "center",
      angle: 32,
    });
    doc.setTextColor(0, 0, 0);
  }
}

function fillStrokeRect(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: [number, number, number],
) {
  doc.setDrawColor(0);
  doc.setLineWidth(0.35);
  doc.setFillColor(fill[0], fill[1], fill[2]);
  doc.rect(x, y, w, h, "FD");
}

function vLine(doc: jsPDF, x: number, y1: number, y2: number) {
  doc.setDrawColor(0);
  doc.setLineWidth(0.35);
  doc.line(x, y1, x, y2);
}

function hLine(doc: jsPDF, x1: number, x2: number, y: number) {
  doc.setDrawColor(0);
  doc.setLineWidth(0.35);
  doc.line(x1, y, x2, y);
}

export function buildDefaultPoTaxes(params: {
  taxableAmount: number;
  taxPct: number;
  sourceOfSupply?: string;
  destinationOfSupply?: string;
}): Array<{ label: string; amountInr: number }> {
  const pct = Number.isFinite(params.taxPct) ? params.taxPct : 0;
  const taxable = Math.max(0, params.taxableAmount);
  if (pct <= 0 || taxable <= 0) return [];

  // Normalize HR→Haryana etc. so vendor codes match entity full names for GST split.
  const source = normalizeIndianState(params.sourceOfSupply).toLowerCase();
  const destination = normalizeIndianState(params.destinationOfSupply).toLowerCase();
  const bothSet = Boolean(source && destination);
  const sameState = bothSet && source === destination;

  // Intra-state (or incomplete place-of-supply): CGST + SGST. Inter-state: IGST.
  if (!bothSet || sameState) {
    const half = pct / 2;
    const halfAmt = (taxable * half) / 100;
    return [
      { label: `CGST (${half}%)`, amountInr: halfAmt },
      { label: `SGST (${half}%)`, amountInr: halfAmt },
    ];
  }

  return [{ label: `IGST (${pct}%)`, amountInr: (taxable * pct) / 100 }];
}

/** Group taxable buckets by GST % and merge CGST/SGST/IGST labels. */
export function buildPoTaxesFromBuckets(params: {
  buckets: Array<{ taxableAmount: number; taxPct: number }>;
  sourceOfSupply?: string;
  destinationOfSupply?: string;
}): Array<{ label: string; amountInr: number }> {
  const byPct = new Map<number, number>();
  for (const bucket of params.buckets) {
    const pct = Number.isFinite(bucket.taxPct) ? bucket.taxPct : 0;
    const taxable = Math.max(0, bucket.taxableAmount);
    if (pct <= 0 || taxable <= 0) continue;
    byPct.set(pct, (byPct.get(pct) || 0) + taxable);
  }
  const merged = new Map<string, number>();
  for (const [taxPct, taxableAmount] of [...byPct.entries()].sort((a, b) => a[0] - b[0])) {
    for (const row of buildDefaultPoTaxes({
      taxableAmount,
      taxPct,
      sourceOfSupply: params.sourceOfSupply,
      destinationOfSupply: params.destinationOfSupply,
    })) {
      merged.set(row.label, (merged.get(row.label) || 0) + row.amountInr);
    }
  }
  return [...merged.entries()].map(([label, amountInr]) => ({ label, amountInr }));
}

/** Master-data stub used when SCM OVF lines are not catalog products. */
const SCM_PLACEHOLDER_PRODUCT_CODES = new Set(["SCM-PURCHASED"]);

/**
 * Prefer product name on the PDF when there is no real catalog part code.
 * Never print the SCM catalog placeholder code as the Product value.
 */
export function resolvePoPdfLineLabels(
  productCode?: string | null,
  productName?: string | null,
): { partNo: string; description: string } {
  const code = (productCode || "").trim();
  const name = (productName || "").trim();
  const codeIsPlaceholder =
    !code || SCM_PLACEHOLDER_PRODUCT_CODES.has(code.toUpperCase());

  if (codeIsPlaceholder) {
    return {
      partNo: name || "-",
      description: "-",
    };
  }

  return {
    partNo: name || code,
    description: "-",
  };
}

function stripHsnSuffix(value: string): { rest: string; hsnSac: string } {
  const match = value.match(/\s*\|\s*HSN\s+(.+)$/i);
  if (!match || match.index == null) return { rest: value, hsnSac: "" };
  return { rest: value.slice(0, match.index).trim(), hsnSac: match[1].trim() };
}

function stripGluedDescriptionSuffix(product: string, description: string): string {
  const desc = description.trim();
  if (!desc || desc === "-") return product;
  const escaped = desc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return product.replace(new RegExp(`(?:\\s+[-–—]\\s+)${escaped}$`), "").trim();
}

function splitLegacyGluedProduct(product: string): { product: string; description: string } {
  const match = product.match(/^(.*)\s+[-–—]\s+(.+)$/);
  if (!match) return { product, description: "" };
  return { product: match[1].trim(), description: match[2].trim() };
}

/** Product and Description stay in separate PDF columns — never print them as one cell. */
export function poPdfProductAndDescription(
  productCode?: string | null,
  productName?: string | null,
  rawDescription?: string | null,
): { partNo: string; description: string; hsnSac: string } {
  const name = (productName || "").trim();
  let desc = (rawDescription || "")
    .replace(/\[quote:[^\]]+\]\s*/gi, "")
    .trim();
  const { partNo: codeOrName } = resolvePoPdfLineLabels(productCode, name);
  let product = name || codeOrName;
  const fromName = stripHsnSuffix(product);
  product = fromName.rest;
  let hsnSac = fromName.hsnSac;
  if (desc && desc !== "-") {
    product = stripGluedDescriptionSuffix(product, desc);
  } else {
    const split = splitLegacyGluedProduct(product);
    product = split.product;
    if (split.description) desc = split.description;
  }
  const splitAgain = stripHsnSuffix(product);
  product = splitAgain.rest;
  if (splitAgain.hsnSac) hsnSac = splitAgain.hsnSac;
  return {
    partNo: product || "-",
    description: desc && desc !== "-" ? desc : "-",
    hsnSac,
  };
}

export function purchaseOrderPdfInputFromOrder(
  order: {
    document_number: string;
    document_date: string;
    expected_delivery_date?: string | null;
    company_po_number?: string | null;
    payment_terms?: string | null;
    approved_by_name?: string | null;
    order_ref_cache?: string | null;
    source_module?: string | null;
    source_document_type?: string | null;
    entity_code?: string | null;
    source_of_supply?: string | null;
    billing_address?: string | null;
    shipping_address?: string | null;
    freight_amount?: number | null;
    freight_tax_rate?: number | null;
    lines?: Array<{
      product_code?: string | null;
      product_name?: string | null;
      description?: string | null;
      hsn_code?: string | null;
      quantity: number;
      unit_cost: number;
      rate_currency?: string | null;
      tax_rate?: number | null;
    }>;
  },
  vendor: { name: string; address?: string; gstin?: string },
  options?: {
    taxPct?: number;
    billingAddress?: string;
    shippingAddress?: string;
    sourceOfSupply?: string;
    destinationOfSupply?: string;
    taxes?: Array<{ label: string; amountInr: number }>;
    freightChargesInr?: number;
  },
): PurchaseOrderPdfInput {
  const lines = (order.lines || []).map((ln) => {
    const { partNo, description, hsnSac } = poPdfProductAndDescription(
      ln.product_code,
      ln.product_name,
      ln.description,
    );
    const isUsd = (ln.rate_currency || "INR").toUpperCase() === "USD";
    return {
      partNo,
      description,
      hsnCode: (ln.hsn_code || "").trim() || hsnSac || undefined,
      qty: Number(ln.quantity) || 0,
      unitPriceInr: Number(ln.unit_cost) || 0,
      rateCurrency: isUsd ? ("USD" as const) : ("INR" as const),
    };
  });
  const allUsd = lines.length > 0 && lines.every((row) => row.rateCurrency === "USD");
  const taxableAmount = allUsd
    ? 0
    : lines.reduce(
        (sum, row) => (row.rateCurrency === "USD" ? sum : sum + row.qty * row.unitPriceInr),
        0,
      );
  const taxPct = options?.taxPct ?? 18;
  const companyPo = (order.company_po_number || "").trim();
  const entity = resolveCompanyEntity(order.entity_code, companyPo);
  const location = companyPoLocationByEntityCode(entity.entityCode);
  const entityBilling = stripGstPanFromAddress(formatCompanyBillingAddress(location));
  const entityShipping = stripGstPanFromAddress(
    location.lockShippingToEntity
      ? formatCompanyBillingAddress(location)
      : formatCompanyShippingAddress(
          location.addressHeader,
          defaultShippingIdForLocation(location),
        ),
  );
  const billing =
    (options?.billingAddress || order.billing_address || "").trim() ||
    entityBilling ||
    KAILASH_BILLING;
  const shipping =
    (options?.shippingAddress || order.shipping_address || "").trim() ||
    entityShipping ||
    entityBilling ||
    KAILASH_BILLING;
  const freightFromOrder = allUsd ? 0 : Math.max(0, Number(order.freight_amount) || 0);
  const freightCharges = options?.freightChargesInr ?? freightFromOrder;
  // SCM (OVF) POs store each line's GST %, so honour it exactly (including 0 = untaxed)
  // and tax freight at its own rate. Other POs keep the single default rate.
  const sourceType = (order.source_document_type || "").toLowerCase();
  const exactRates =
    (order.source_module || "").toLowerCase() === "crm" ||
    sourceType === "inventory_initiated";
  // Place of supply: vendor state on the form/PO vs the issuing entity's GST state.
  const supplySource = normalizeIndianState(
    options?.sourceOfSupply ??
      order.source_of_supply ??
      stateFromGstin(vendor.gstin),
  );
  const supplyDestination = normalizeIndianState(
    options?.destinationOfSupply ??
      location.gstState ??
      stateFromGstin(location.gstin),
  );
  const taxes =
    options?.taxes && options.taxes.length > 0
      ? options.taxes
      : allUsd
        ? []
        : exactRates || freightCharges > 0
          ? buildPoTaxesFromBuckets({
              buckets: [
                ...(order.lines || [])
                  .filter((ln) => (ln.rate_currency || "INR").toUpperCase() !== "USD")
                  .map((ln) => ({
                    taxableAmount: (Number(ln.quantity) || 0) * (Number(ln.unit_cost) || 0),
                    taxPct: exactRates && ln.tax_rate != null ? Number(ln.tax_rate) : taxPct,
                  })),
                {
                  taxableAmount: freightCharges,
                  taxPct: Number(order.freight_tax_rate) || 0,
                },
              ],
              sourceOfSupply: supplySource,
              destinationOfSupply: supplyDestination,
            })
          : buildDefaultPoTaxes({
              taxableAmount,
              taxPct,
              sourceOfSupply: supplySource,
              destinationOfSupply: supplyDestination,
            });
  // Match Create PO preview: company block follows the PO's entity (CDT / CT / CMT),
  // not a hard-coded Delhi letterhead. Display name never includes "- Mumbai".
  const gstState = entityGstState(order.entity_code, companyPo);
  const gstBlock = formatEntityGstBlock(entity, gstState);
  const gstinMatch = gstBlock.match(/GSTIN\/UIN:\s*([A-Z0-9]+)/i);
  const phoneMatch = gstBlock.match(/Tel:\s*(.+)/i);
  const addressLines =
    location.addressLines.length > 0
      ? [...location.addressLines]
      : [...entity.addressLines];
  return {
    company: {
      name: entity.displayName,
      addressLines,
      phone: (phoneMatch?.[1] || DEFAULT_CACHE_COMPANY.phone).trim(),
      gstin: (location.gstin || entity.gstin || gstinMatch?.[1] || DEFAULT_CACHE_COMPANY.gstin).trim(),
      pan: (location.pan || entity.pan || DEFAULT_CACHE_COMPANY.pan).trim(),
      serviceTaxNo: DEFAULT_CACHE_COMPANY.serviceTaxNo,
    },
    supplier: {
      name: (vendor.name || "").trim() || "-",
      address: (vendor.address || "").trim() || "-",
    },
    customerGstin: (vendor.gstin || "").trim() || undefined,
    orderRef: (order.order_ref_cache || "").trim() || undefined,
    poNumber: companyPo || order.document_number || "PO",
    date: order.document_date || new Date().toISOString().slice(0, 10),
    vendorEdd: (order.expected_delivery_date || "").trim() || undefined,
    billingAddress: billing,
    shippingAddress: shipping,
    currency: allUsd ? "USD" : "INR",
    paymentTerms: order.payment_terms || "Net 30 Days",
    authorizedSignatoryName: (order.approved_by_name || "").trim() || undefined,
    lines,
    freightChargesInr: allUsd || freightCharges <= 0 ? undefined : freightCharges,
    taxes,
    termsAndConditions: [...CACHE_PO_TERMS],
  };
}

export async function downloadOrderPdf(
  order: Parameters<typeof purchaseOrderPdfInputFromOrder>[0],
  vendor: { name: string; address?: string; gstin?: string },
  fileName?: string,
  options?: { watermark?: boolean },
): Promise<void> {
  const input = purchaseOrderPdfInputFromOrder(order, vendor);
  const watermark = Boolean(options?.watermark);
  const safePo = (input.poNumber || "PO").replace(/[\\/:*?"<>|]+/g, "-");
  const baseName = fileName || `PO-${safePo}.pdf`;
  await downloadPurchaseOrderPdf(
    input,
    watermark ? baseName.replace(/\.pdf$/i, "-draft.pdf") : baseName,
    { watermark },
  );
}

/** Open PO PDF in a new tab. Draft previews always include the DRAFT PO watermark. */
export async function previewOrderPdf(
  order: Parameters<typeof purchaseOrderPdfInputFromOrder>[0],
  vendor: { name: string; address?: string; gstin?: string },
  options?: {
    taxPct?: number;
    watermark?: boolean;
    billingAddress?: string;
    shippingAddress?: string;
  },
): Promise<void> {
  const input = purchaseOrderPdfInputFromOrder(order, vendor, {
    taxPct: options?.taxPct,
    billingAddress: options?.billingAddress,
    shippingAddress: options?.shippingAddress,
  });
  await previewPurchaseOrderPdf(input, {
    watermark: options?.watermark !== false,
  });
}

export async function previewPurchaseOrderPdf(
  input: PurchaseOrderPdfInput,
  options?: { watermark?: boolean },
): Promise<void> {
  await downloadPurchaseOrderPdf(input, undefined, {
    preview: true,
    watermark: options?.watermark !== false,
  });
}

/**
 * CACHE Purchase Order - drawn to match the official bordered PO template.
 * Page 1 = PO form with logo; Page 2 = Terms & Conditions.
 */
export async function downloadPurchaseOrderPdf(
  input: PurchaseOrderPdfInput,
  fileName?: string,
  options?: { preview?: boolean; watermark?: boolean; asBase64?: boolean },
): Promise<{ filename: string; base64?: string } | void> {
  const payload: PurchaseOrderPdfInput = {
    ...input,
    billingAddress: stripGstPanFromAddress(input.billingAddress || ""),
    shippingAddress: stripGstPanFromAddress(input.shippingAddress || ""),
    company: {
      ...DEFAULT_CACHE_COMPANY,
      ...input.company,
      addressLines:
        input.company.addressLines?.length > 0
          ? [...input.company.addressLines]
          : [...DEFAULT_CACHE_COMPANY.addressLines],
      phone: input.company.phone || DEFAULT_CACHE_COMPANY.phone,
      gstin: input.company.gstin || DEFAULT_CACHE_COMPANY.gstin,
      pan: input.company.pan || DEFAULT_CACHE_COMPANY.pan,
      serviceTaxNo: input.company.serviceTaxNo || DEFAULT_CACHE_COMPANY.serviceTaxNo,
    },
    lines: [...(input.lines || [])],
    taxes: [...(input.taxes || [])],
    termsAndConditions:
      input.termsAndConditions.length > 0 ? input.termsAndConditions : [...CACHE_PO_TERMS],
  };

  const { lineRows, subtotal, distribution, freight, grandTotal, allUsd } =
    computeTotals(payload);
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  // Outer page margin / frame
  const L = 8;
  const R = pageW - 8;
  const T = 8;
  const B = pageH - 8;
  const W = R - L;
  let y = T;

  // ========== 1. Title ==========
  const titleH = 9;
  strokeRect(doc, L, y, W, titleH);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("PURCHASE ORDER", pageW / 2, y + 6.2, { align: "center" });
  y += titleH;

  // ========== 2. Logo | Company ==========
  const headH = 34;
  const logoW = W * 0.7;
  const companyW = W - logoW;
  strokeRect(doc, L, y, logoW, headH);
  strokeRect(doc, L + logoW, y, companyW, headH);

  const logo = await loadCacheLogo(payload.company.logoUrl || undefined);
  if (logo) {
    const padX = 4;
    const padY = 4;
    const maxW = logoW - padX * 2;
    const maxH = headH - padY * 2;
    const ratio = logo.width / logo.height;
    let drawW = maxW;
    let drawH = drawW / ratio;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * ratio;
    }
    const lx = L + (logoW - drawW) / 2;
    const ly = y + (headH - drawH) / 2;
    try {
      doc.addImage(
        logo.dataUrl,
        pdfImageFormat(logo.dataUrl),
        lx,
        ly,
        drawW,
        drawH,
      );
    } catch {
      // Logo file missing or corrupt - leave header cell blank.
    }
  }

  const companyRightX = R - 3;
  const companyMaxW = companyW - 6;
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(payload.company.name, companyRightX, y + 7, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  let phoneFromAddress = "";
  let ay = y + 12;
  for (const line of payload.company.addressLines) {
    const telMatch = line.match(/^\s*Tel:\s*(.+)\s*$/i);
    if (telMatch) {
      phoneFromAddress = telMatch[1].trim();
      continue;
    }
    for (const row of wrap(doc, line, companyMaxW)) {
      doc.text(row, companyRightX, ay, { align: "right" });
      ay += 3.8;
    }
  }
  const phone = (payload.company.phone || phoneFromAddress).trim();
  if (phone) {
    const telY = Math.min(ay + 1.6, y + headH - 3.5);
    doc.text(`Tel: ${dash(phone)}`, companyRightX, telY, { align: "right" });
  }
  y += headH;

  // ========== 3. Supplier | Meta ==========
  const leftW = W * 0.7;
  const rightW = W - leftW;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  const supplierAddressRows =
    payload.supplier.address.trim() && payload.supplier.address.trim() !== "-"
      ? breakAddressLines(formatVendorPdfAddress(null, payload.supplier.address)).flatMap(
          (row) => wrap(doc, row, leftW - 5),
        )
      : ["-"];
  const gstinRows = wrap(doc, dash(payload.customerGstin), leftW - 22);
  const addrLineH = 3.8;
  const gstinLineH = 4.2;
  const supplierContentH =
    11 + supplierAddressRows.length * addrLineH + 3.2 + gstinRows.length * gstinLineH + 4;
  const metaH = Math.max(40, supplierContentH);
  strokeRect(doc, L, y, leftW, metaH);
  strokeRect(doc, L + leftW, y, rightW, metaH);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  const supplierName = dash(payload.supplier.name);
  doc.text("Supplier:", L + 2.5, y + 6);
  const supplierNameRows = wrap(doc, supplierName, leftW - 24);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text(supplierNameRows[0] || "-", L + 22, y + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  let sy = y + 11;
  for (const row of supplierAddressRows) {
    doc.text(row, L + 2.5, sy);
    sy += addrLineH;
  }
  sy += 2.4;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text("GSTIN:", L + 2.5, sy);
  doc.setFont("helvetica", "normal");
  let gstinX = L + 18;
  for (const row of gstinRows) {
    doc.text(row, gstinX, sy);
    sy += gstinLineH;
    gstinX = L + 2.5;
  }

  // Right meta: stacked "Label: value" (no row/column grid)
  const meta: Array<[string, string]> = [
    ["GST NO:", dash(payload.company.gstin)],
    ["PAN NO:", dash(payload.company.pan)],
    ["Service Tax No.:", dash(payload.company.serviceTaxNo)],
    ["CACHE Order No.:", dash(payload.poNumber)],
    ["Date:", formatPoDateSlash(payload.date)],
    ["Delivery Date:", payload.vendorEdd ? formatPoDateSlash(payload.vendorEdd) : "-"],
  ];
  const metaX = L + leftW + 2.5;
  const metaMaxW = rightW - 5;
  const metaLabelGap = 2.2;
  let my = y + 5;
  for (const [label, value] of meta) {
    const valueText = value === "-" && label.startsWith("Order Ref") ? "" : value;
    const line = valueText ? `${label} ${valueText}` : label;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    const wrapped = wrap(doc, line, metaMaxW).slice(0, 2);
    for (const row of wrapped) {
      if (row.startsWith(label)) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.5);
        doc.text(label, metaX, my);
        const rest = row.slice(label.length).trim();
        if (rest) {
          doc.setFont("helvetica", "normal");
          doc.text(rest, metaX + doc.getTextWidth(label) + metaLabelGap, my);
        }
      } else {
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.text(row.trim(), metaX, my);
      }
      my += 5.5;
    }
  }
  y += metaH;

  // ========== 4. Billing | Shipping | Currency | Payment ==========
  // Billing+Shipping = 70%, Currency+Payment = 30%
  const quadWidths = [W * 0.35, W * 0.35, W * 0.15, W * 0.15];
  const quads: Array<[string, string]> = [
    ["Billing Address:", payload.billingAddress],
    ["Shipping Address:", payload.shippingAddress],
    ["Currency:", payload.currency],
    ["Payment Terms:", payload.paymentTerms],
  ];
  const quadRowSets = quads.map(([, value], i) => wrap(doc, value, quadWidths[i] - 4));
  const quadH = Math.max(32, 10 + Math.max(...quadRowSets.map((rows) => rows.length)) * 3.5 + 3);
  let qx = L;
  quads.forEach(([title], i) => {
    const qW = quadWidths[i];
    strokeRect(doc, qx, y, qW, quadH);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.text(title, qx + 2, y + 5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    let qy = y + 10;
    for (const row of quadRowSets[i]) {
      doc.text(row, qx + 2, qy);
      qy += 3.5;
    }
    qx += qW;
  });
  y += quadH;

  // ========== 5. Items header ==========
  // Left group (S.No / Part / Desc / Qty) = 58%, Unit Price + Total = 42%
  const itemsLeftW = W * 0.58;
  const itemsRightW = W * 0.42;
  const col = {
    sno: itemsLeftW * 0.08,
    part: itemsLeftW * 0.28,
    qty: itemsLeftW * 0.16,
    desc: itemsLeftW * 0.48,
    unit: itemsRightW * 0.5,
    total: itemsRightW * 0.5,
  };
  const widths = [col.sno, col.part, col.desc, col.qty, col.unit, col.total];
  const headerH = 7;
  const headers: Array<[string, number, "left" | "center" | "right"]> = [
    ["S. NO", col.sno, "center"],
    ["Product", col.part, "left"],
    ["Description", col.desc, "left"],
    ["Total Qty.", col.qty, "right"],
    ["Unit Price", col.unit, "right"],
    ["Amount", col.total, "right"],
  ];
  const drawItemsHeader = () => {
    fillStrokeRect(doc, L, y, W, headerH, HEADER_GRAY);
    {
      let x = L;
      for (let i = 0; i < widths.length - 1; i += 1) {
        x += widths[i];
        vLine(doc, x, y, y + headerH);
      }
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    {
      let x = L;
      for (const [label, w, align] of headers) {
        const tx = align === "center" ? x + w / 2 : align === "right" ? x + w - 1.5 : x + 1.5;
        doc.text(label, tx, y + 4.8, { align });
        x += w;
      }
    }
    y += headerH;
  };

  drawItemsHeader();

  // ========== 6. Line items (extra pages — never drop or squeeze rows) ==========
  const itemBottom = B - 8;
  const startItemsContinuationPage = () => {
    doc.addPage();
    y = T;
    strokeRect(doc, L, y, W, titleH);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("PURCHASE ORDER (continued)", pageW / 2, y + 6.2, { align: "center" });
    y += titleH;
    drawItemsHeader();
  };

  const drawLineRow = (row: (typeof lineRows)[number]) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    const partW = col.part - 3;
    const descW = col.desc - 3;
    const partLines = wrap(doc, row.partNo || "-", partW);
    const descLines = wrap(
      doc,
      row.hsnCode ? `${row.description}\nHSN: ${row.hsnCode}` : row.description || "-",
      descW,
    );
    const h = Math.max(8, Math.max(partLines.length, descLines.length) * 3.5 + 3);
    if (y + h > itemBottom) {
      startItemsContinuationPage();
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
    }
    strokeRect(doc, L, y, W, h);
    {
      let x = L;
      for (let i = 0; i < widths.length - 1; i += 1) {
        x += widths[i];
        vLine(doc, x, y, y + h);
      }
    }
    doc.text(String(row.sNo), L + col.sno / 2, y + 4.8, { align: "center" });
    let py = y + 4.5;
    for (const pl of partLines) {
      doc.text(pl, L + col.sno + 1.5, py, { maxWidth: partW });
      py += 3.5;
    }
    let dy = y + 4.5;
    for (const dl of descLines) {
      doc.text(dl, L + col.sno + col.part + 1.5, dy, { maxWidth: descW });
      dy += 3.5;
    }
    const numX = L + col.sno + col.part + col.desc;
    const rowMoney = row.isUsd ? formatUsdPdf : formatInrPdf;
    doc.text(formatInrPdf(row.qty), numX + col.qty - 1.5, y + 4.8, { align: "right" });
    doc.text(rowMoney(row.unitPriceInr), numX + col.qty + col.unit - 1.5, y + 4.8, {
      align: "right",
    });
    doc.text(rowMoney(row.lineTotal), numX + col.qty + col.unit + col.total - 1.5, y + 4.8, {
      align: "right",
    });
    y += h;
  };

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  for (const row of lineRows) {
    drawLineRow(row);
  }

  if (lineRows.length === 0) {
    strokeRect(doc, L, y, W, 8);
    doc.text("-", pageW / 2, y + 5.2, { align: "center" });
    y += 8;
  }

  // ========== 7. Amount in Words (left) | Totals (right) - matches CACHE sample ==========
  const money = allUsd ? formatUsdPdf : formatInrPdf;
  const totalRows: Array<[string, string, boolean]> = [
    [allUsd ? "Total USD" : "Total INR", money(subtotal), true],
  ];
  if (distribution > 0) {
    totalRows.push(["Distribution charges (INR)", formatInrPdf(distribution), true]);
  }
  if (freight > 0) {
    totalRows.push(["Freight charges (INR)", formatInrPdf(freight), true]);
  }
  if (!allUsd) {
    for (const tax of payload.taxes) {
      totalRows.push([tax.label, formatInrPdf(tax.amountInr), true]);
    }
  }
  totalRows.push([
    allUsd ? "Total Value of PO (USD)" : "Total Value of PO (INR)",
    money(grandTotal),
    true,
  ]);

  const tRowH = 6.5;
  const totalsH = Math.max(22, totalRows.length * tRowH);
  const totalsW = W * 0.42;
  const wordsW = W - totalsW;
  const totalsX = L + wordsW;
  const signMin = 28;
  if (y + totalsH + signMin > B) {
    doc.addPage();
    y = T;
    strokeRect(doc, L, y, W, titleH);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("PURCHASE ORDER (continued)", pageW / 2, y + 6.2, { align: "center" });
    y += titleH;
  }

  strokeRect(doc, L, y, wordsW, totalsH);
  strokeRect(doc, totalsX, y, totalsW, totalsH);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text("Amount in Words.", L + 2.5, y + 5.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  let wy = y + 11;
  for (const row of wrap(
    doc,
    allUsd ? amountInUsdWords(grandTotal) : amountInIndianWords(grandTotal),
    wordsW - 5,
  )) {
    if (wy > y + totalsH - 2) break;
    doc.text(row, L + 2.5, wy);
    wy += 3.6;
  }

  totalRows.forEach(([label, value, peach], i) => {
    const ry = y + i * tRowH;
    const rowH = i === totalRows.length - 1 ? totalsH - i * tRowH : tRowH;
    if (i > 0) hLine(doc, totalsX, R, ry);
    const labelW = totalsW * 0.5;
    vLine(doc, totalsX + labelW, ry, ry + rowH);

    // Sample: peach highlight on tax + grand-total rows (both label and amount).
    if (peach) {
      doc.setFillColor(PEACH[0], PEACH[1], PEACH[2]);
      doc.rect(totalsX + 0.25, ry + 0.2, totalsW - 0.5, rowH - 0.35, "F");
      hLine(doc, totalsX, R, ry);
      vLine(doc, totalsX + labelW, ry, ry + rowH);
      strokeRect(doc, totalsX, y, totalsW, totalsH);
    }

    doc.setFont("helvetica", i === totalRows.length - 1 || peach ? "bold" : "normal");
    doc.setFontSize(8);
    doc.text(label, totalsX + 2, ry + Math.min(4.5, rowH / 2 + 1.2));
    doc.text(value, R - 2.2, ry + Math.min(4.5, rowH / 2 + 1.2), { align: "right" });
  });
  y += totalsH;

  // ========== 8. Signatory ==========
  const signH = Math.max(B - y, 28);
  strokeRect(doc, L, y, W, signH);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`For ${payload.company.name}`, R - 4, y + 8, { align: "right" });
  const signatoryName = (payload.authorizedSignatoryName || "").trim();
  if (signatoryName) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text(signatoryName, R - 4, y + Math.min(signH - 10, 18), { align: "right" });
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("Authorized Signatory", R - 4, y + Math.min(signH - 6, 26), { align: "right" });

  // ========== Page 2: Terms ==========
  doc.addPage();
  let ty = 28;
  const tm = 16;
  const tW = pageW - tm * 2;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("TERMS AND CONDITIONS", pageW / 2, ty, { align: "center" });
  ty += 14;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  payload.termsAndConditions.forEach((term, i) => {
    const blocks = wrap(doc, `${i + 1}. ${term}`, tW);
    for (const row of blocks) {
      if (ty > pageH - 28) {
        doc.addPage();
        ty = 24;
      }
      doc.text(row, tm, ty);
      ty += 5.2;
    }
    ty += 7;
  });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text(
    "THIS IS AN ELECTRONICALLY GENERATED PURCHASE ORDER AND DOES NOT REQUIRE SIGNATURE",
    pageW / 2,
    Math.max(ty + 12, pageH - 24),
    { align: "center" },
  );

  if (options?.preview || options?.watermark) {
    applyPreviewWatermark(doc);
  }

  const resolvedName = fileName || `PO-${payload.poNumber || "draft"}.pdf`;

  if (options?.asBase64) {
    const dataUri = doc.output("datauristring") as string;
    const base64 = dataUri.includes(",") ? dataUri.split(",")[1] : dataUri;
    return { filename: resolvedName, base64 };
  }

  if (options?.preview) {
    const url = doc.output("bloburl");
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) {
      // Popup blocked - fall back to download so the user still gets the PDF.
      doc.save(resolvedName.replace(/\.pdf$/i, "-preview.pdf"));
    }
    return { filename: resolvedName };
  }

  doc.save(resolvedName);
  return { filename: resolvedName };
}

/** Build PO print PDF as base64 for approval email / API upload. */
export async function buildOrderPdfBase64(
  order: Parameters<typeof purchaseOrderPdfInputFromOrder>[0],
  vendor: { name: string; address?: string; gstin?: string },
  options?: { watermark?: boolean },
): Promise<{ filename: string; base64: string }> {
  const input = purchaseOrderPdfInputFromOrder(order, vendor);
  const watermark = Boolean(options?.watermark);
  const safePo = (input.poNumber || "PO").replace(/[\\/:*?"<>|]+/g, "-");
  const baseName = watermark ? `PO-${safePo}-draft.pdf` : `PO-${safePo}.pdf`;
  const result = await downloadPurchaseOrderPdf(input, baseName, {
    watermark,
    asBase64: true,
  });
  if (!result?.base64) {
    throw new Error("Failed to generate Purchase Order PDF");
  }
  return { filename: result.filename, base64: result.base64 };
}
