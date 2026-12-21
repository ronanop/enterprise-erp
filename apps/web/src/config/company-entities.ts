/** Entity branding for PO / delivery challan (aligned with SCM create PO). */

const KAILASH_LINES = [
  "L-31, Kailash Colony,",
  "New Delhi,",
  "Delhi-110048,",
  "India",
  "Tel: 011-47105700-25",
] as const;

const MUMBAI_LINES = [
  "404 , C-Wing , Eastern Court Junction",
  "Mumbai",
  "Maharashtra - 400057",
  "India",
  "Tel: 011-47105700-25",
] as const;

export type CompanyEntityConfig = {
  entityCode: string;
  displayName: string;
  addressLines: readonly string[];
  gstBlock: string;
  gstin: string;
  pan: string;
};

const ENTITIES: CompanyEntityConfig[] = [
  {
    entityCode: "CDT",
    displayName: "Cache DigiTech Pvt. Ltd.",
    addressLines: KAILASH_LINES,
    gstin: "07AAACC4248H1ZU",
    pan: "AAACC4248H",
    gstBlock: [
      "GSTIN/UIN: 07AAACC4248H1ZU",
      "GSTIN/UIN: 27AAACC4248H1ZS",
      "GSTIN/UIN: 09AAACC4248H1Z0",
      "GSTIN/UIN: 06AAACC4248H1Z2",
      "Tel: 011-47105700-25",
    ].join("\n"),
  },
  {
    entityCode: "CT",
    displayName: "Cache Technologies",
    addressLines: KAILASH_LINES,
    gstin: "07AAWPG7418G2ZC",
    pan: "AAWPG7418G",
    gstBlock: [
      "GSTIN/UIN: 07AAWPG7418G2ZC",
      "Tel: 011-47105700-25",
    ].join("\n"),
  },
  {
    entityCode: "CMT",
    displayName: "Cache DigiTech Pvt. Ltd.",
    addressLines: MUMBAI_LINES,
    gstin: "27AAACC4248H1ZS",
    pan: "AAACC4248H",
    gstBlock: [
      "GSTIN/UIN: 27AAACC4248H1ZS",
      "Tel: 011-47105700-25",
    ].join("\n"),
  },
];

export function entityCodeFromCompanyPo(companyPo: string | null | undefined): string | null {
  const value = (companyPo || "").trim().toUpperCase();
  if (!value) return null;
  // New series: "CDT PO/26-27/001", "CT PO/26-27/001", "CDT PO/26-27/001M" (Mumbai → CMT).
  if (/^CT\s+PO\//.test(value)) return "CT";
  if (/^CDT\s+PO\//.test(value)) return /\/\d+M$/i.test(value) ? "CMT" : "CDT";
  // Legacy: "PO/CDT/001", "PO/CMT/001", "PO/CT/001".
  const match = value.match(/^PO\/(CDT|CMT|CT)\//i);
  return match?.[1]?.toUpperCase() ?? null;
}

function entityCodeFromLabel(raw: string): string | null {
  const value = raw.trim().toUpperCase();
  if (!value) return null;
  if (value === "CMT" || value.includes("MUMBAI")) return "CMT";
  if (value === "CT" || (value.includes("TECHNOLOG") && !value.includes("DIGITECH"))) {
    return "CT";
  }
  if (value === "CDT" || value.includes("DIGITECH")) return "CDT";
  return null;
}

/**
 * Mumbai POs are numbered ``CDT PO/…/001M`` but stored entity_code is sometimes ``CDT``.
 * Prefer CMT whenever either the order or the PO number says Mumbai.
 */
export function canonicalEntityCode(
  entityCode: string | null | undefined,
  companyPoNumber?: string | null,
): string {
  const fromPo = entityCodeFromCompanyPo(companyPoNumber);
  const fromOrder = entityCodeFromLabel(entityCode || "");
  if (fromPo === "CMT" || fromOrder === "CMT") return "CMT";
  if (fromPo === "CT" || fromOrder === "CT") return "CT";
  return fromPo || fromOrder || "CDT";
}

export function resolveCompanyEntity(
  entityCode: string | null | undefined,
  companyPoNumber?: string | null,
): CompanyEntityConfig {
  const code = canonicalEntityCode(entityCode, companyPoNumber);
  return ENTITIES.find((row) => row.entityCode === code) ?? ENTITIES[0];
}

/** Honor an explicit CDT / CT / CMT choice (delivery challan entity picker). */
export function resolveCompanyEntityExact(
  entityCode: string | null | undefined,
): CompanyEntityConfig {
  const code = (entityCode || "").trim().toUpperCase();
  return ENTITIES.find((row) => row.entityCode === code) ?? ENTITIES[0];
}

export function formatEntityAddressBlock(entity: CompanyEntityConfig): string {
  return [entity.displayName, ...entity.addressLines].join("\n");
}

/** First two digits of GSTIN → state (for picking one registration per PO entity). */
const GSTIN_STATE_PREFIX: Record<string, string> = {
  delhi: "07",
  maharashtra: "27",
  "uttar pradesh": "09",
  haryana: "06",
};

/** Single GSTIN line (+ tel) for the entity’s dispatch state on PO/challan. */
export function formatEntityGstBlock(
  entity: CompanyEntityConfig,
  gstState?: string | null,
): string {
  const lines = entity.gstBlock
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const gstLines = lines.filter((line) => /^GSTIN/i.test(line));
  const telLine = lines.find((line) => /^Tel:/i.test(line));

  const stateKey = (gstState || "").trim().toLowerCase();
  const prefix = GSTIN_STATE_PREFIX[stateKey];
  let gstLine = gstLines[0] ?? "";
  if (prefix) {
    const matched = gstLines.find((line) => {
      const digits = line.match(/GSTIN\/UIN:\s*(\d{2})/i)?.[1];
      return digits === prefix;
    });
    if (matched) gstLine = matched;
  }

  return [gstLine, telLine].filter(Boolean).join("\n");
}

/** GST state for the dispatching entity (aligned with SCM create PO locations). */
export function entityGstState(
  entityCode: string | null | undefined,
  companyPoNumber?: string | null,
): string {
  if (canonicalEntityCode(entityCode, companyPoNumber) === "CMT") return "Maharashtra";
  return "Delhi";
}

export function entityGstStateExact(entityCode: string | null | undefined): string {
  return (entityCode || "").trim().toUpperCase() === "CMT" ? "Maharashtra" : "Delhi";
}
