/**
 * Compose a recruitment post-negotiation letter (default LOI) from an HR letter
 * template + salary-structure Compensation Sheet.
 */

import { buildHrLetterheadPdf } from "@/lib/hr/build-hr-letterhead-pdf";
import { composeOfferLetterPdf } from "@/lib/recruitment/compose-offer-letter-pdf";
import type { HrLetterTemplate } from "@/types/hr-letters";

export async function composeRecruitmentHrLetterPdf(opts: {
  template: HrLetterTemplate;
  /** Already merge-filled body (may include [Compensation Sheet]). */
  body: string;
  annualCtc?: number;
  candidateName?: string;
  companyName?: string;
  companyAddress?: string;
}): Promise<string> {
  let letterhead = opts.template.pdfDataUrl || "";
  if (!letterhead.startsWith("data:application/pdf")) {
    letterhead = await buildHrLetterheadPdf({
      companyName: opts.companyName,
      companyAddress: opts.companyAddress,
    });
  }
  return composeOfferLetterPdf({
    letterheadDataUrl: letterhead,
    body: opts.body,
    annualCtc: opts.annualCtc,
    candidateName: opts.candidateName,
  });
}
