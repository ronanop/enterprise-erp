import type { HrLetterKind } from "@/types/hr-letters";

/** Public Word templates (tokenized from Cache Digitech pack). */
export const HR_LETTER_SEED_DOCX: Record<Exclude<HrLetterKind, "custom">, string> = {
  appointment: "/hr-letter-templates/appointment.docx",
  appraisal: "/hr-letter-templates/appraisal.docx",
  designation_change: "/hr-letter-templates/designation_change.docx",
  increment: "/hr-letter-templates/increment.docx",
  internship_completion: "/hr-letter-templates/internship_completion.docx",
  internship_offer: "/hr-letter-templates/internship_offer.docx",
  letter_of_intent: "/hr-letter-templates/letter_of_intent.docx",
  relieving: "/hr-letter-templates/relieving.docx",
  relieving_digitech: "/hr-letter-templates/relieving_digitech.docx",
};

export function seedDocxFileName(kind: Exclude<HrLetterKind, "custom">): string {
  const path = HR_LETTER_SEED_DOCX[kind];
  return path.split("/").pop() || `${kind}.docx`;
}

export async function fetchDocxAsDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load letter template (${res.status}).`);
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${btoa(binary)}`;
}
