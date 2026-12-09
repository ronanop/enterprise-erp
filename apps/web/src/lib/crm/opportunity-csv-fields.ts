/**
 * Zoho Opportunities_001.csv column catalog.
 * Labels match the CSV headers; sections mirror Zoho deal layout for CRM detail.
 */

export type OpportunityCsvValueKind =
  | "text"
  | "money"
  | "percent"
  | "date"
  | "datetime"
  | "bool"
  | "user"
  | "account"
  | "contact"
  | "stage";

export type OpportunityCsvField = {
  /** Exact CSV column name (also the custom_fields key after Zoho import). */
  key: string;
  /** Display label — defaults to key with trailing dots stripped. */
  label?: string;
  kind?: OpportunityCsvValueKind;
  /** Prefer this companion key (e.g. resolved name) when present in custom_fields. */
  preferKey?: string;
};

export type OpportunityCsvSection = {
  id: string;
  title: string;
  fields: OpportunityCsvField[];
};

function labelFromKey(key: string): string {
  return key.replace(/\.\.+/g, ".").replace(/\.$/, "").trim() || key;
}

export function opportunityCsvFieldLabel(field: OpportunityCsvField): string {
  return field.label?.trim() || labelFromKey(field.key);
}

/** Full Opportunities_001.csv column set (124), grouped for opportunity detail. */
export const OPPORTUNITY_CSV_SECTIONS: OpportunityCsvSection[] = [
  {
    id: "overview",
    title: "Deal Overview",
    fields: [
      { key: "Deal Name" },
      { key: "Opportunity Auto No." },
      { key: "Record Id", label: "Zoho Record Id" },
      { key: "DR Number" },
      { key: "New DR Number" },
      { key: "Cache Lead ID" },
      { key: "Social Lead ID" },
      { key: "Client's Project Name" },
      { key: "Type" },
      { key: "Requirement Type" },
      { key: "Record Status" },
      { key: "Pipeline" },
      { key: "Tag" },
      { key: "Locked", kind: "bool" },
      { key: "Description", kind: "text" },
      { key: "Description .", label: "Description (alt)" },
      { key: "Detail" },
      { key: "Mention Other" },
    ],
  },
  {
    id: "ownership",
    title: "Ownership & People",
    fields: [
      { key: "Deal Owner.id", label: "Deal Owner", kind: "user", preferKey: "Deal Owner" },
      { key: "Pre-Sales Owner", kind: "user", preferKey: "Pre-Sales Owner Name" },
      { key: "Sales Reps.id", label: "Sales Reps", kind: "user", preferKey: "Sales Reps" },
      { key: "Assigned.id", label: "Assigned", kind: "user", preferKey: "Assigned" },
      { key: "Created By.id", label: "Created By", kind: "user", preferKey: "Created By" },
      { key: "Modified By.id", label: "Modified By", kind: "user", preferKey: "Modified By" },
      { key: "User.id", label: "User", kind: "user", preferKey: "User" },
    ],
  },
  {
    id: "account_contact",
    title: "Account & Contact",
    fields: [
      {
        key: "Account Name.id",
        label: "Account Name",
        kind: "account",
        preferKey: "Account Name",
      },
      {
        key: "Contact Name.id",
        label: "Contact Name",
        kind: "contact",
        preferKey: "Contact Name",
      },
      { key: "Customer Name" },
      { key: "End Customer" },
      { key: "First Name" },
      { key: "Last Name" },
      { key: "Email" },
      { key: "Mobile" },
      { key: "Office Phone" },
      { key: "Designations", label: "Designation" },
      { key: "Website" },
      { key: "company", label: "Company (text)" },
      { key: "Lead Source" },
      { key: "Campaign Source.id", label: "Campaign Source", preferKey: "Campaign Source" },
      { key: "Industry" },
      { key: "Industry.", label: "Industry (alt)" },
      { key: "Annual Revenue", kind: "money" },
    ],
  },
  {
    id: "stage",
    title: "Stage & Forecast",
    fields: [
      { key: "Stage", kind: "stage" },
      { key: "Probability (%)", kind: "percent" },
      { key: "Forecast Category" },
      { key: "Next Step" },
      { key: "Closing Date", kind: "date" },
      { key: "Expected Closure Date", kind: "date" },
      { key: "Reason - Won" },
      { key: "Reason - Loss" },
      { key: "Reason For Loss" },
      { key: "Stage Modified Time", kind: "datetime" },
      { key: "Lead Conversion Time" },
      { key: "Sales Cycle Duration" },
      { key: "Overall Sales Duration" },
      { key: "Lead-Created-Time", kind: "datetime" },
    ],
  },
  {
    id: "commercials",
    title: "Commercials",
    fields: [
      { key: "Currency" },
      { key: "Exchange Rate" },
      { key: "Amount", kind: "money" },
      { key: "Expected Revenue", kind: "money" },
      { key: "Expected Business Amount", kind: "money" },
      { key: "Committed Amount", kind: "money" },
      { key: "Deal Won Amount", kind: "money" },
      { key: "Deal lost Amount", kind: "money" },
      { key: "Purchase Model" },
    ],
  },
  {
    id: "product",
    title: "Product & Requirement",
    fields: [
      { key: "Product Type" },
      { key: "Sub Product Category" },
      { key: "Sub Product Category..", label: "Sub Product Category (alt)" },
      { key: "Existing IT Infra" },
      { key: "Partnership Level" },
    ],
  },
  {
    id: "address",
    title: "Address",
    fields: [
      { key: "Street" },
      { key: "City" },
      { key: "State" },
      { key: "Zip Code" },
      { key: "Country" },
    ],
  },
  {
    id: "oem_dist",
    title: "OEM / Distributor / Vendor",
    fields: [
      { key: "OEM Name" },
      { key: "OEM Name ..id", label: "OEM Name", preferKey: "OEM Name" },
      { key: "OEM Contact Person" },
      { key: "OEM Contact Email." },
      { key: "OEM Contact No." },
      { key: "OEM Portal URL" },
      { key: "Distributor Name.id", label: "Distributor Name", preferKey: "Distributor Name" },
      { key: "Distributor Type" },
      { key: "Distributor Contact Person" },
      { key: "Distributor Contact Email" },
      { key: "Distributor Contact No." },
      { key: "Vendor Name.id", label: "Vendor Name", preferKey: "Vendor Name" },
      { key: "Vendor Status" },
      { key: "Vendor Email" },
      { key: "Vendor Phone" },
      { key: "Single Line 8", label: "Vendor / Partner note" },
    ],
  },
  {
    id: "entity",
    title: "Entity Information",
    fields: [
      { key: "Entity Name..id", label: "Entity Name", preferKey: "Entity Name" },
      { key: "Entity Address" },
      { key: "Entity Email" },
      { key: "Entity Contact Number" },
      { key: "Entity GST No." },
    ],
  },
  {
    id: "documents",
    title: "Documents & Related Records",
    fields: [
      { key: "Sow recieved yes", label: "SOW Received", kind: "bool" },
      { key: "BOQ recieved yes", label: "BOQ Received", kind: "bool" },
      { key: "OEM Quotation Rec.", label: "OEM Quotation Received", kind: "bool" },
      { key: "Quote Number.id", label: "Quote Number", preferKey: "Quote Number" },
      { key: "OVF.id", label: "OVF", preferKey: "OVF" },
      { key: "PO.id", label: "PO", preferKey: "PO" },
      { key: "Purchase.id", label: "Purchase", preferKey: "Purchase" },
      { key: "Connected To.id", label: "Connected To", preferKey: "Connected To" },
      { key: "Connected To.Module", label: "Connected To Module" },
      { key: "Approval Start" },
      { key: "Approval" },
      { key: "Deal Image" },
    ],
  },
  {
    id: "scoring",
    title: "Scoring",
    fields: [
      { key: "Score" },
      { key: "Positive Score" },
      { key: "Negative Score" },
      { key: "Touch Point Score" },
      { key: "Positive Touch Point Score" },
      { key: "Negative Touch Point Score" },
    ],
  },
  {
    id: "system",
    title: "System / Audit",
    fields: [
      { key: "Created Time", kind: "datetime" },
      { key: "Modified Time", kind: "datetime" },
      { key: "Last Activity Time", kind: "datetime" },
      { key: "User Modified Time", kind: "datetime" },
      { key: "System Modified Time", kind: "datetime" },
      { key: "User Related Activity Time", kind: "datetime" },
      { key: "System Related Activity Time", kind: "datetime" },
      { key: "Change Log Time", kind: "datetime" },
      { key: "Layout.id", label: "Layout Id" },
      { key: "Record Creation Source ID" },
    ],
  },
];

/** Flat list preserving catalog order (unique keys). */
export const OPPORTUNITY_CSV_FIELDS: OpportunityCsvField[] = (() => {
  const seen = new Set<string>();
  const out: OpportunityCsvField[] = [];
  for (const section of OPPORTUNITY_CSV_SECTIONS) {
    for (const field of section.fields) {
      if (seen.has(field.key)) continue;
      seen.add(field.key);
      out.push(field);
    }
  }
  return out;
})();

export const OPPORTUNITY_CSV_FIELD_COUNT = OPPORTUNITY_CSV_FIELDS.length;
