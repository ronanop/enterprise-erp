/** Canonical Indian state / UT names used on vendor forms and GST place-of-supply. */

export const INDIAN_STATE_NAMES = [
  "Andhra Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Tamil Nadu",
  "Telangana",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
] as const;

export type IndianStateName = (typeof INDIAN_STATE_NAMES)[number];

/** GST / ISO-style codes and common aliases → full name. */
const STATE_ALIASES: Record<string, IndianStateName> = {
  AP: "Andhra Pradesh",
  AS: "Assam",
  BR: "Bihar",
  CG: "Chhattisgarh",
  CT: "Chhattisgarh",
  DL: "Delhi",
  DELHI: "Delhi",
  "NEW DELHI": "Delhi",
  GA: "Goa",
  GJ: "Gujarat",
  HR: "Haryana",
  HP: "Himachal Pradesh",
  JH: "Jharkhand",
  KA: "Karnataka",
  KL: "Kerala",
  MP: "Madhya Pradesh",
  MH: "Maharashtra",
  OD: "Odisha",
  OR: "Odisha",
  PB: "Punjab",
  RJ: "Rajasthan",
  TN: "Tamil Nadu",
  TS: "Telangana",
  TG: "Telangana",
  UP: "Uttar Pradesh",
  UK: "Uttarakhand",
  UT: "Uttarakhand",
  WB: "West Bengal",
};

/**
 * Normalize a vendor / CRM state value to the full name used on Create PO and GST
 * (IGST vs CGST+SGST). Unknown values are returned trimmed as-is.
 */
export function normalizeIndianState(raw: string | null | undefined): string {
  const text = (raw || "").trim();
  if (!text) return "";
  const compact = text.replace(/\s+/g, " ");
  const upper = compact.toUpperCase();
  if (STATE_ALIASES[upper]) return STATE_ALIASES[upper];
  const exact = INDIAN_STATE_NAMES.find(
    (name) => name.toLowerCase() === compact.toLowerCase(),
  );
  if (exact) return exact;
  // Two-letter leftovers that slipped past aliases.
  if (/^[A-Z]{2}$/i.test(compact) && STATE_ALIASES[compact.toUpperCase()]) {
    return STATE_ALIASES[compact.toUpperCase()];
  }
  return compact;
}

/** First two GSTIN digits → state used for IGST vs CGST+SGST. */
const GSTIN_PREFIX_TO_STATE: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "36": "Telangana",
  "37": "Andhra Pradesh",
};

export function stateFromGstin(gstin: string | null | undefined): string {
  const prefix = (gstin || "").trim().slice(0, 2);
  if (!/^\d{2}$/.test(prefix)) return "";
  return GSTIN_PREFIX_TO_STATE[prefix] || "";
}
