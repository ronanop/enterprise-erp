import { resolveCompanyEntity } from "@/config/company-entities";
import type { ScmReceiptBatch } from "@/services/procurement-service";
import {
  companyPoLocationByEntityCode,
  formatCompanyBillingAddress,
  stripGstPanFromAddress,
} from "@/utils/company-po-locations";
import { downloadGoodsReceiptPdf } from "@/utils/goods-receipt-pdf";

export type GrnReceiptPdfContext = {
  poNumber: string;
  documentDate: string;
  vendorName?: string;
  vendorAddressLines: string[];
  vendorGstNumber?: string;
  /** Entity chosen on Create PO (CDT / CT / CMT). */
  entityCode?: string | null;
  /** Company bill-to saved on the PO (entity + address). */
  billingAddress?: string | null;
};

export function grnCompanyLetterhead(ctx: {
  poNumber?: string | null;
  entityCode?: string | null;
  billingAddress?: string | null;
}): { companyName: string; companyAddressLines: string[]; companyPhone: string } {
  const entity = resolveCompanyEntity(ctx.entityCode, ctx.poNumber);
  const location = companyPoLocationByEntityCode(entity.entityCode);
  const persisted = stripGstPanFromAddress((ctx.billingAddress || "").trim());
  const fallback = stripGstPanFromAddress(formatCompanyBillingAddress(location));
  const parts = (persisted || fallback)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const telFromAddress = parts.find((line) => /^tel\s*:/i.test(line));
  const body = parts.filter((line) => !/^tel\s*:/i.test(line));
  return {
    companyName: body[0] || location.addressHeader,
    companyAddressLines: body.slice(1),
    companyPhone:
      (telFromAddress || "").replace(/^tel\s*:\s*/i, "").trim() || "011-47105700-25",
  };
}

export async function downloadBatchGrnPdf(
  batch: ScmReceiptBatch,
  pdfContext: GrnReceiptPdfContext,
): Promise<void> {
  const lines = (batch.lines || [])
    .filter((ln) => Number(ln.quantity) > 0)
    .map((ln) => ({
      lineNo: ln.line_number,
      description: ln.product_name || `Line ${ln.line_number}`,
      qtyReceived: Number(ln.quantity) || 0,
      billing: (ln.billing_quantity ?? 0) > 0,
      billingQuantity: Number(ln.billing_quantity) || 0,
    }));
  if (lines.length === 0) {
    throw new Error("No received lines in this GRN to print.");
  }
  const grnNumber = batch.grn_number.trim();
  const grnDate = batch.receipt_at?.trim() || pdfContext.documentDate;
  const letterhead = grnCompanyLetterhead(pdfContext);
  await downloadGoodsReceiptPdf(
    {
      grnNumber,
      grnDate,
      poNumber: pdfContext.poNumber,
      vendorName: pdfContext.vendorName,
      vendorAddressLines: pdfContext.vendorAddressLines,
      vendorGstNumber: pdfContext.vendorGstNumber,
      companyName: letterhead.companyName,
      companyAddressLines: letterhead.companyAddressLines,
      companyPhone: letterhead.companyPhone,
      lines,
    },
    `GRN-${grnNumber.replace(/\//g, "-")}.pdf`,
  );
}
