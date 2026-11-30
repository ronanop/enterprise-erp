/** HR employment letter templates (PDF upload or typed text → PDF). */

export type HrLetterKind =
  | "appointment"
  | "appraisal"
  | "designation_change"
  | "increment"
  | "internship_completion"
  | "internship_offer"
  | "letter_of_intent"
  | "relieving"
  | "relieving_digitech"
  | "custom";

/** How the letter content is authored. */
export type HrLetterSourceMode = "pdf" | "text";

/** Overlay field stamped onto the uploaded letter PDF. */
export type HrLetterPdfField = {
  id: string;
  /** Merge field id from HR_LETTER_MERGE_FIELDS, or "__custom__" for free text */
  fieldId: string;
  /** When fieldId is __custom__, this text is stamped as-is */
  customText?: string;
  pageIndex: number;
  /** 0–100 from left of page */
  xPct: number;
  /** 0–100 from top of page (UI); converted to pdf-lib bottom-origin when stamping */
  yPct: number;
  fontSize: number;
};

export type HrLetterTemplate = {
  id: string;
  kind: HrLetterKind;
  name: string;
  description?: string;
  /** pdf = upload letter + place fields; text = type body (tokens) → composed PDF */
  sourceMode: HrLetterSourceMode;
  /** Primary letter template PDF (exact layout preserved). Used when sourceMode=pdf */
  pdfFileName: string;
  pdfDataUrl: string;
  /** Click-to-place overlay fields on the PDF. */
  pdfFields: HrLetterPdfField[];
  /** Typed letter body (plain or rich HTML with [tokens]). Used when sourceMode=text */
  bodyContent: string;
  /** Legacy Word fields — storage compat. */
  docxFileName: string;
  docxDataUrl: string;
  createdAt: string;
  updatedAt: string;
  isSystem?: boolean;
};

export const HR_LETTER_CUSTOM_FIELD_ID = "__custom__";
