/** Issuing entity addresses for vendor PO PDFs and create-PO forms. */

const KAILASH_ADDRESS_LINES = [
  "L-31, Kailash Colony,",
  "New Delhi,",
  "Delhi-110048,",
  "India",
] as const;

const SULTANPUR_ADDRESS_LINES = [
  "CRC-2 , Ground Floor , Khasra No 337 ,",
  "M.G Road , Sultanpur",
  "New Delhi - 110030",
] as const;

const MUMBAI_ADDRESS_LINES = [
  "404 , C-Wing , Eastern Court Junction",
  "Mumbai",
  "Maharashtra - 400057",
  "India",
  "Tel: 011-47105700-25",
] as const;

export type CompanyPoLocation = {
  id: string;
  label: string;
  addressHeader: string;
  entityCode: string;
  gstState: string;
  gstin: string;
  pan: string;
  addressLines: readonly string[];
  lockShippingToEntity: boolean;
};

export type CompanyPoShippingOption = {
  id: string;
  label: string;
  addressLines: readonly string[];
};

export const COMPANY_PO_LOCATIONS: CompanyPoLocation[] = [
  {
    id: "kailash-colony",
    label: "Cache DigiTech Pvt. Ltd. (CDT)",
    addressHeader: "Cache DigiTech Pvt. Ltd.",
    entityCode: "CDT",
    gstState: "Delhi",
    gstin: "07AAACC4248H1ZU",
    pan: "AAACC4248H",
    addressLines: KAILASH_ADDRESS_LINES,
    lockShippingToEntity: false,
  },
  {
    id: "cache-technology",
    label: "Cache Technologies (CT)",
    addressHeader: "Cache Technologies",
    entityCode: "CT",
    gstState: "Delhi",
    gstin: "07AAWPG7418G2ZC",
    pan: "AAWPG7418G",
    addressLines: KAILASH_ADDRESS_LINES,
    lockShippingToEntity: false,
  },
  {
    id: "cache-digitech-mumbai",
    label: "Cache DigiTech Pvt. Ltd. Mumbai (CMT)",
    addressHeader: "Cache DigiTech Pvt. Ltd.",
    entityCode: "CMT",
    gstState: "Maharashtra",
    gstin: "27AAACC4248H1ZS",
    pan: "AAACC4248H",
    addressLines: MUMBAI_ADDRESS_LINES,
    lockShippingToEntity: false,
  },
];

export const COMPANY_PO_SHIPPING_OPTIONS: CompanyPoShippingOption[] = [
  {
    id: "kailash-colony",
    label: "Kailash Colony, New Delhi",
    addressLines: KAILASH_ADDRESS_LINES,
  },
  {
    id: "sultanpur",
    label: "CRC-2, Sultanpur, New Delhi",
    addressLines: SULTANPUR_ADDRESS_LINES,
  },
  {
    id: "mumbai-eastern-court",
    label: "Eastern Court, Mumbai",
    addressLines: MUMBAI_ADDRESS_LINES,
  },
];

export const DEFAULT_COMPANY_PO_LOCATION = COMPANY_PO_LOCATIONS[0];
export const DEFAULT_COMPANY_PO_SHIPPING_OPTION = COMPANY_PO_SHIPPING_OPTIONS[0];

/** GST/PAN belong on the PO PDF GST NO / PAN NO fields, not in address boxes. */
export function stripGstPanFromAddress(value: string): string {
  return value
    .split(/\r?\n/)
    .filter((line) => !/^\s*(GSTIN(?:\/UIN)?|PAN(?:\s*(?:NO\.?)?)?)\s*:/i.test(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatCompanyBillingAddress(location: CompanyPoLocation | undefined): string {
  if (!location) return "";
  return [location.addressHeader, ...location.addressLines].join("\n");
}

export function formatCompanyShippingAddress(
  entityHeader: string,
  shippingOptionId: string,
): string {
  const option =
    COMPANY_PO_SHIPPING_OPTIONS.find((row) => row.id === shippingOptionId) ||
    COMPANY_PO_SHIPPING_OPTIONS[0];
  return [entityHeader, ...option.addressLines].join("\n");
}

export function companyPoLocationById(locationId: string): CompanyPoLocation {
  return COMPANY_PO_LOCATIONS.find((row) => row.id === locationId) ?? DEFAULT_COMPANY_PO_LOCATION;
}

export function companyPoLocationByEntityCode(entityCode: string): CompanyPoLocation {
  const code = entityCode.trim().toUpperCase();
  return (
    COMPANY_PO_LOCATIONS.find((row) => row.entityCode === code) ?? DEFAULT_COMPANY_PO_LOCATION
  );
}

/** Indian financial year label (April to March), e.g. "26-27". */
export function companyPoFinancialYearLabel(on: Date = new Date()): string {
  const start = on.getMonth() >= 3 ? on.getFullYear() : on.getFullYear() - 1;
  return `${String(start % 100).padStart(2, "0")}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * Company PO number for an entity, e.g. "CDT PO/26-27/001", "CT PO/26-27/001",
 * and Mumbai (CMT) "CDT PO/26-27/001M".
 */
export function formatCompanyPoNumber(entityCode: string, counter: number | string, fy?: string): string {
  const code = entityCode.trim().toUpperCase();
  const year = fy ?? companyPoFinancialYearLabel();
  const prefix = code === "CMT" ? "CDT" : code;
  const suffix = code === "CMT" ? "M" : "";
  return `${prefix} PO/${year}/${String(counter).padStart(3, "0")}${suffix}`;
}

/**
 * Entity code (CDT / CT / CMT) from a company PO number.
 * Handles "CDT PO/26-27/001", "CT PO/26-27/001", "CDT PO/26-27/001M" (Mumbai -> CMT)
 * and legacy "PO/CDT/001" / "PO/CMT/001".
 */
export function entityCodeFromCompanyPoNumber(poNumber: string | null | undefined): string | null {
  const value = (poNumber || "").trim().toUpperCase();
  const current = /^(CDT|CT)\s+PO\/\d{2}-\d{2}\/\d+(M)?$/.exec(value);
  if (current) {
    return current[1] === "CDT" && current[2] ? "CMT" : current[1];
  }
  const legacy = /^PO\/([A-Z]+)\/\d+/.exec(value);
  return legacy ? legacy[1] : null;
}

export function defaultShippingIdForLocation(location: CompanyPoLocation): string {
  return location.entityCode === "CMT" ? "mumbai-eastern-court" : "kailash-colony";
}

export function shippingOptionsForLocation(location: CompanyPoLocation): Array<{
  id: string;
  address: string;
}> {
  return COMPANY_PO_SHIPPING_OPTIONS.map((option) => ({
    id: option.id,
    address: formatCompanyShippingAddress(location.addressHeader, option.id),
  }));
}
