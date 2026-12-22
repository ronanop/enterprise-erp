import {
  getPurchaseOrder,
  listOrderReceiptBatches,
  listVendorOptions,
  type VendorOption,
} from "@/services/procurement-service";
import {
  downloadBatchGrnPdf,
  type GrnReceiptPdfContext,
} from "@/utils/grn-batch-pdf-download";
import { downloadOrderPdf } from "@/utils/purchase-order-pdf";
import { vendorAddressForState } from "@/utils/vendor-oem-match";

function vendorAddressLines(vendor?: VendorOption): string[] {
  const raw = vendorAddressForState(vendor, vendor?.addressEntries?.[0]?.billing?.state);
  if (!raw.trim()) return [];
  return raw
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function resolveVendor(
  vendors: VendorOption[],
  vendorId: string | null | undefined,
  fallbackName?: string | null,
): { name: string; address: string; option?: VendorOption } {
  const option = vendorId
    ? vendors.find((v) => String(v.id) === String(vendorId))
    : undefined;
  return {
    name: option?.label || fallbackName?.trim() || "Vendor",
    address: option?.address || "",
    option,
  };
}

/** Download the PO print PDF for an invoice-generation / approval job's order. */
export async function downloadInvoiceJobPoPdf(
  orderId: string,
  options?: { watermark?: boolean },
): Promise<void> {
  const [order, vendors] = await Promise.all([
    getPurchaseOrder(orderId),
    listVendorOptions().catch(() => [] as VendorOption[]),
  ]);
  const vendor = resolveVendor(vendors, order.vendor_id, order.vendor_name);
  const status = (order.status || "").toLowerCase();
  const approvalStage = (order.scm_approval_stage || "").toLowerCase();
  // Admin / management approval reviews must see Draft PO + watermark until issued.
  const inApproval =
    approvalStage === "accept_po" ||
    approvalStage === "management" ||
    status === "draft" ||
    status === "submitted";
  const watermark = options?.watermark ?? inApproval;
  await downloadOrderPdf(
    order,
    {
      name: vendor.name,
      address: (vendor.address || "").trim() || (order.vendor_address || "").trim() || "",
      gstin:
        vendor.option?.addressEntries?.[0]?.gstNumber?.trim() ||
        vendor.option?.taxNumber?.trim() ||
        (order.vendor_gstin || "").trim() ||
        "",
    },
    undefined,
    { watermark },
  );
}

/** Download the GRN copy PDF for an invoice-generation job's receipt batch. */
export async function downloadInvoiceJobGrnPdf(
  orderId: string,
  receiptBatchId: string,
): Promise<void> {
  const [order, batches, vendors] = await Promise.all([
    getPurchaseOrder(orderId),
    listOrderReceiptBatches(orderId),
    listVendorOptions().catch(() => [] as VendorOption[]),
  ]);
  const batch = batches.find((b) => String(b.id) === String(receiptBatchId));
  if (!batch) {
    throw new Error("GRN receipt batch not found for this job.");
  }
  const vendor = resolveVendor(vendors, order.vendor_id, order.vendor_name);
  const entry = vendor.option?.addressEntries?.[0];
  const pdfContext: GrnReceiptPdfContext = {
    poNumber: order.company_po_number?.trim() || order.document_number,
    documentDate: order.document_date,
    vendorName: vendor.name,
    vendorAddressLines:
      vendorAddressLines(vendor.option).length > 0
        ? vendorAddressLines(vendor.option)
        : (order.vendor_address || "")
            .split(/\r?\n/)
            .map((part) => part.trim())
            .filter(Boolean),
    vendorGstNumber:
      entry?.gstNumber || vendor.option?.taxNumber || order.vendor_gstin || undefined,
    entityCode: order.entity_code,
    billingAddress: order.billing_address,
  };
  await downloadBatchGrnPdf(batch, pdfContext);
}
