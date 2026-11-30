/**
 * Compose HR letter PDF from typed / rich-text body onto letterhead.
 */

import { buildHrLetterheadPdf } from "@/lib/hr/build-hr-letterhead-pdf";
import { composeHrLetterRichPdf } from "@/lib/hr/compose-hr-letter-rich-pdf";

export { buildHrLetterheadPdf };

export async function composeHrLetterPdf(opts: {
  body: string;
  /** Uploaded letterhead PDF data URL — if missing, auto letterhead is used. */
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
  return composeHrLetterRichPdf({
    ...opts,
    letterheadDataUrl: letterhead,
  });
}
