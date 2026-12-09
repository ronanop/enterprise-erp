/**
 * Resolve the full offer / LOI PDF (letterhead + stamped body), not a plain text stub.
 */

import { composeOfferLetterPdf } from "@/lib/recruitment/compose-offer-letter-pdf";
import { composeRecruitmentHrLetterPdf } from "@/lib/recruitment/compose-recruitment-hr-letter-pdf";
import { getDocumentContent } from "@/lib/recruitment/document-content-store";
import { buildOfferLetterPdfDataUrl } from "@/lib/recruitment/offer-letter-pdf";
import {
  getOfferLetterPdf,
  isSubstantialPdfDataUrl,
  saveOfferLetterPdf,
} from "@/lib/recruitment/offer-letter-pdf-store";
import { ensureHrLetterTemplatesLoaded } from "@/services/hr-letter-templates-service";
import { ensureOfferLetterTemplatesLoaded } from "@/services/offer-letter-templates-service";
import type { HrLetterTemplate } from "@/types/hr-letters";
import type { AtsDocument, AtsOffer, OfferLetterTemplate } from "@/types/recruitment-ats";

function pickOfferTemplate(
  offer: AtsOffer,
  templates: OfferLetterTemplate[],
): OfferLetterTemplate | null {
  if (!templates.length) return null;
  const byFile =
    templates.find(
      (t) =>
        t.pdfFileName === offer.offerLetterName ||
        t.pdfFileName === offer.templateFileName ||
        t.name === offer.offerLetterName,
    ) || null;
  return byFile || templates[0] || null;
}

function pickHrLetterTemplate(
  offer: AtsOffer,
  templates: HrLetterTemplate[],
): HrLetterTemplate | null {
  if (!templates.length) return null;
  const name = (offer.offerLetterName || "").toLowerCase();
  const file = (offer.templateFileName || "").toLowerCase();
  const byName =
    templates.find(
      (t) =>
        t.name.toLowerCase() === name ||
        name.includes(t.name.toLowerCase()) ||
        (t.pdfFileName && t.pdfFileName.toLowerCase() === file) ||
        file.includes(t.kind.replace(/_/g, "-")),
    ) || null;
  if (byName) return byName;
  if (name.includes("intent") || file.includes("intent") || file.includes("loi")) {
    return templates.find((t) => t.kind === "letter_of_intent") || null;
  }
  return templates.find((t) => t.kind === "letter_of_intent") || templates[0] || null;
}

/**
 * Return a data:application/pdf URL for the offer / LOI as generated with the template.
 */
export async function resolveOfferLetterPdfDataUrl(
  offer: AtsOffer,
  doc?: AtsDocument | null,
): Promise<string | null> {
  const body = (offer.mergedPreview || "").trim();
  const fromDoc = (doc?.contentDataUrl || doc?.url || "").trim();

  // 1) IndexedDB composed PDF (letterhead + body) — preferred
  const fromStore = await getOfferLetterPdf(offer.id);
  if (fromStore?.startsWith("data:")) return fromStore;

  // 1b) Document content store (large PDFs stripped from localStorage)
  if (doc?.id) {
    const fromDocStore = await getDocumentContent(doc.id);
    if (fromDocStore && isSubstantialPdfDataUrl(fromDocStore)) {
      await saveOfferLetterPdf(offer.id, fromDocStore);
      return fromDocStore;
    }
  }

  // 2) Re-compose from HR letter (LOI default) + salary-structure sheet
  if (body) {
    try {
      const hrTemplates = await ensureHrLetterTemplatesLoaded();
      const hrTpl = pickHrLetterTemplate(offer, hrTemplates);
      if (hrTpl) {
        const composed = await composeRecruitmentHrLetterPdf({
          template: hrTpl,
          body,
          annualCtc: offer.ctc || undefined,
        });
        if (composed.startsWith("data:")) {
          await saveOfferLetterPdf(offer.id, composed);
          return composed;
        }
      }
    } catch {
      /* fall through */
    }
  }

  // 3) Legacy offer letterhead templates
  const templates = await ensureOfferLetterTemplatesLoaded();
  const tpl = pickOfferTemplate(offer, templates);
  if (tpl?.pdfDataUrl?.startsWith("data:") && body) {
    try {
      const composed = await composeOfferLetterPdf({
        letterheadDataUrl: tpl.pdfDataUrl,
        body,
        annualCtc: offer.ctc || undefined,
      });
      if (composed.startsWith("data:")) {
        await saveOfferLetterPdf(offer.id, composed);
        return composed;
      }
    } catch {
      /* fall through */
    }
  }

  // 4) Document row if it already holds a real composed PDF
  if (isSubstantialPdfDataUrl(fromDoc)) {
    await saveOfferLetterPdf(offer.id, fromDoc);
    return fromDoc;
  }

  // 5) Last resort: plain body PDF (no letterhead template available)
  if (body) {
    return buildOfferLetterPdfDataUrl({
      offerCode: offer.offerCode,
      body,
      annualCtc: offer.ctc || undefined,
    });
  }
  return fromDoc || null;
}
