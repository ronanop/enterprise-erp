export const VENDOR_IMPORT_COLUMNS = [
  "First name",
  "Last name",
  "Vendor name",
  "Vendor type",
  "Email",
  "Phone",
  "Country",
  "Pincode",
  "Street",
  "City",
  "State",
  "GST number",
  "Source of supply",
  "Destination of supply",
] as const;

export type VendorImportRow = {
  line: number;
  contactFirstName: string;
  contactLastName: string;
  vendorName: string;
  vendorType: string;
  email: string;
  mobile: string;
  country: string;
  pincode: string;
  street: string;
  city: string;
  state: string;
  gstNumber: string;
  sourceOfSupply: string;
  destinationOfSupply: string;
};

const FIELD_ALIASES: Record<string, keyof VendorImportRow> = {
  "first name": "contactFirstName",
  "contact first name": "contactFirstName",
  "primary contact first name": "contactFirstName",
  "last name": "contactLastName",
  "contact last name": "contactLastName",
  "primary contact last name": "contactLastName",
  "vendor name": "vendorName",
  "vendor": "vendorName",
  "company name": "vendorName",
  "display name": "vendorName",
  "name": "vendorName",
  "vendor type": "vendorType",
  "type": "vendorType",
  "email": "email",
  "email id": "email",
  "email address": "email",
  "phone": "mobile",
  "mobile": "mobile",
  "mobile number": "mobile",
  "phone number": "mobile",
  "contact number": "mobile",
  "contact phone": "mobile",
  "country": "country",
  "billing country": "country",
  "shipping country": "country",
  "pincode": "pincode",
  "pin code": "pincode",
  "postal code": "pincode",
  "zip": "pincode",
  "zip code": "pincode",
  "zip postal code": "pincode",
  "billing code": "pincode",
  "billing pincode": "pincode",
  "billing postal code": "pincode",
  "street": "street",
  "address": "street",
  "street address": "street",
  "address line 1": "street",
  "address line1": "street",
  "address 1": "street",
  "line 1": "street",
  "billing address": "street",
  "billing street": "street",
  "vendor address": "street",
  "registered address": "street",
  "office address": "street",
  "full address": "street",
  "location": "street",
  "city": "city",
  "billing city": "city",
  "town": "city",
  "state": "state",
  "billing state": "state",
  "province": "state",
  "gst number": "gstNumber",
  "gst no": "gstNumber",
  "gst": "gstNumber",
  "gstin": "gstNumber",
  "gstin number": "gstNumber",
  "gst number gstin": "gstNumber",
  "gst identification number": "gstNumber",
  "gst identification number gstin": "gstNumber",
  "tax number": "gstNumber",
  "tax id": "gstNumber",
  "vat number": "gstNumber",
  "source of supply": "sourceOfSupply",
  "source": "sourceOfSupply",
  "place of supply": "sourceOfSupply",
  "destination of supply": "destinationOfSupply",
  "destination": "destinationOfSupply",
};

/** Second address line is appended to street after the primary map pass. */
const STREET_APPEND_ALIASES = new Set([
  "address line 2",
  "address line2",
  "address 2",
  "line 2",
  "billing address line 2",
  "street 2",
]);

const VENDOR_TYPES = new Set(["domestic", "international", "service"]);

function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/[()[\]{}]/g, " ")
    .replace(/[_./\\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cell(value: string | undefined): string {
  return (value || "").trim();
}

export function normalizeVendorType(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (!value) return "";
  if (VENDOR_TYPES.has(value)) return value;
  return null;
}

export function emptyVendorImportTemplateRow(): Record<string, string> {
  return Object.fromEntries(VENDOR_IMPORT_COLUMNS.map((column) => [column, ""]));
}

export function parseVendorImportMatrix(matrix: string[][]): {
  rows: VendorImportRow[];
  errors: string[];
} {
  const headerIndex = matrix.findIndex((row) =>
    row.some((item) => {
      const key = normalizeHeader(item);
      return FIELD_ALIASES[key] != null || STREET_APPEND_ALIASES.has(key);
    }),
  );
  if (headerIndex < 0) {
    return {
      rows: [],
      errors: ["Could not find a header row. Download the template and keep its column names."],
    };
  }

  const rawHeaders = matrix[headerIndex].map((item) => normalizeHeader(item));
  const headers = rawHeaders.map((item) => FIELD_ALIASES[item] ?? null);
  const appendStreetAt = rawHeaders
    .map((item, index) => (STREET_APPEND_ALIASES.has(item) ? index : -1))
    .filter((index) => index >= 0);
  if (!headers.some(Boolean) && appendStreetAt.length === 0) {
    return {
      rows: [],
      errors: ["Could not match any vendor columns. Download the template and try again."],
    };
  }

  const rows: VendorImportRow[] = [];
  const errors: string[] = [];

  matrix.slice(headerIndex + 1).forEach((source, offset) => {
    const line = headerIndex + offset + 2;
    const draft: VendorImportRow = {
      line,
      contactFirstName: "",
      contactLastName: "",
      vendorName: "",
      vendorType: "",
      email: "",
      mobile: "",
      country: "",
      pincode: "",
      street: "",
      city: "",
      state: "",
      gstNumber: "",
      sourceOfSupply: "",
      destinationOfSupply: "",
    };

    headers.forEach((field, index) => {
      if (!field || field === "line") return;
      const value = cell(source[index]);
      if (!value) return;
      // Prefer the first non-empty value when duplicate headers map to one field.
      if (!draft[field]) draft[field] = value;
    });

    for (const index of appendStreetAt) {
      const extra = cell(source[index]);
      if (!extra) continue;
      draft.street = draft.street ? `${draft.street}, ${extra}` : extra;
    }

    const filled = [
      draft.contactFirstName,
      draft.contactLastName,
      draft.vendorName,
      draft.vendorType,
      draft.email,
      draft.mobile,
      draft.country,
      draft.pincode,
      draft.street,
      draft.city,
      draft.state,
      draft.gstNumber,
      draft.sourceOfSupply,
      draft.destinationOfSupply,
    ].some(Boolean);
    if (!filled) return;

    const vendorType = normalizeVendorType(draft.vendorType);
    if (vendorType == null) {
      errors.push(
        `Row ${line}: vendor type must be Domestic, International, or Service (or left blank).`,
      );
      return;
    }
    draft.vendorType = vendorType;
    rows.push(draft);
  });

  if (rows.length === 0 && errors.length === 0) {
    errors.push("The file has headers but no vendor rows.");
  }

  return { rows, errors };
}
