import type { Attachment } from "@/services/sales-crm-service";

/**
 * Vendor quotations that belong to the quote currently under approval.
 * Opportunity BOQ / OEM files and vendor quotes from earlier revisions are excluded.
 */
export function currentQuoteVendorQuoteAttachments(
  attachments: Attachment[],
  revisionDate?: string | null,
): Attachment[] {
  const vendorQuotes = attachments.filter((row) => row.category === "vendor_quote");
  const since = revisionDate ? Date.parse(revisionDate) : Number.NaN;
  const current =
    Number.isFinite(since)
      ? vendorQuotes.filter((row) => {
          const created = row.created_at ? Date.parse(row.created_at) : Number.NaN;
          // Keep undated rows; allow a small clock skew around revision open.
          return !Number.isFinite(created) || created >= since - 60_000;
        })
      : vendorQuotes;
  const rows = current.length > 0 ? current : vendorQuotes;
  return [...rows].sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || "")),
  );
}

export function isQuotePendingApproval(quote: {
  quote_stage?: string | null;
  approval_status?: string | null;
  locked?: boolean | null;
}): boolean {
  return (
    quote.quote_stage === "internal_approval" ||
    quote.approval_status === "pending" ||
    Boolean(quote.locked)
  );
}
