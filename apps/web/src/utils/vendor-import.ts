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
  "name": "vendorName",
  "vendor type": "vendorType",
  "type": "vendorType",
  "email": "email",
  "email id": "email",
  "phone": "mobile",
  "mobile": "mobile",
  "mobile number": "mobile",
  "phone number": "mobile",
  "contact number": "mobile",
  "country": "country",
  "pincode": "pincode",
  "pin code": "pincode",
  "postal code": "pincode",
  "zip": "pincode",
  "street": "street",
  "address": "street",
  "street address": "street",
  "city": "city",
  "state": "state",
  "gst number": "gstNumber",
  "gst": "gstNumber",
  "gstin": "gstNumber",
  "tax number": "gstNumber",
  "source of supply": "sourceOfSupply",
  "source": "sourceOfSupply",
  "destination of supply": "destinationOfSupply",
  "destination": "destinationOfSupply",
};

const VENDOR_TYPES = new Set(["domestic", "international", "service"]);

function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/[_./]+/g, " ")
    .replace(/\s+/g, " ");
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
    row.some((item) => FIELD_ALIASES[normalizeHeader(item)] != null),
  );
  if (headerIndex < 0) {
    return {
      rows: [],
      errors: ["Could not find a header row. Download the template and keep its column names."],
    };
  }

  const headers = matrix[headerIndex].map((item) => FIELD_ALIASES[normalizeHeader(item)] ?? null);
  if (!headers.some(Boolean)) {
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
      draft[field] = cell(source[index]);
    });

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
