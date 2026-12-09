/**
 * Zoho Leads_001.csv column catalog (127 fields) for lead detail display.
 */

export type LeadCsvField = {
  key: string;
  label?: string;
  kind?: "text" | "money" | "percent" | "date" | "datetime" | "bool" | "user";
  preferKey?: string;
};

export type LeadCsvSection = {
  id: string;
  title: string;
  fields: LeadCsvField[];
};

function labelFromKey(key: string): string {
  return key.replace(/\.\.+/g, ".").replace(/\.$/, "").trim() || key;
}

export function leadCsvFieldLabel(field: LeadCsvField): string {
  return field.label?.trim() || labelFromKey(field.key);
}

export const LEAD_CSV_SECTIONS: LeadCsvSection[] = [
  {
    id: "overview",
    title: "Lead Overview (Zoho)",
    fields: [
      { key: "Full Name" },
      { key: "First Name" },
      { key: "Last Name" },
      { key: "Salutation" },
      { key: "Company", preferKey: "Account Name" },
      { key: "Company..id", label: "Company Id", preferKey: "Account Name" },
      { key: "Title", label: "Designation" },
      { key: "Email" },
      { key: "Company Email" },
      { key: "Mobile" },
      { key: "Phone" },
      { key: "Lead Source" },
      { key: "Lead Status" },
      { key: "Record Id", label: "Zoho Record Id" },
      { key: "Cache Lead ID" },
      { key: "DR Number" },
      { key: "New DR Number" },
      { key: "Social Lead ID" },
      { key: "Lead Owner.id", label: "Lead Owner", preferKey: "Lead Owner", kind: "user" },
      { key: "Assign To.id", label: "Assign To", preferKey: "Assign To", kind: "user" },
      { key: "Is Converted", kind: "bool" },
      { key: "Locked", kind: "bool" },
      { key: "Record Status" },
      { key: "Record Approval Status" },
      { key: "Type" },
      { key: "Description" },
      { key: "Description ." },
      { key: "Detail" },
      { key: "Existing IT Infra" },
    ],
  },
  {
    id: "requirement",
    title: "Requirement & Commercials",
    fields: [
      { key: "Customer's Project Tittle", label: "Customer Project Title" },
      { key: "Client's Project Name" },
      { key: "Requirement Type" },
      { key: "Product Type" },
      { key: "Purchase Model" },
      { key: "Sub Product" },
      { key: "Sub Product Category" },
      { key: "Sub", label: "Sub (alt)" },
      { key: "Expected Business Amount", kind: "money" },
      { key: "Expected Closure Date", kind: "date" },
      { key: "Engagement Score" },
      { key: "Portal Link" },
      { key: "Annual Revenue", kind: "money" },
      { key: "No. of Employees" },
      { key: "Rating" },
      { key: "Industry" },
      { key: "Industry.", label: "Industry (alt)" },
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
      { key: "Company Location" },
    ],
  },
  {
    id: "oem_dist",
    title: "OEM / Distributor",
    fields: [
      { key: "OEM Name" },
      { key: "OEM Name ..id", label: "OEM Name", preferKey: "OEM Name" },
      { key: "OEM Name..id", label: "OEM Name (alt id)", preferKey: "OEM Name" },
      { key: "OEM Type" },
      { key: "OEM Status" },
      { key: "OEM Contact Person" },
      { key: "OEM Contact Person..id", label: "OEM Contact Person", preferKey: "OEM Contact Person" },
      { key: "OEM Contact No." },
      { key: "OEM Contact Number" },
      { key: "OEM Contact Phone" },
      { key: "OEM Contact Email" },
      { key: "OEM Contact Email." },
      { key: "OEM Contact Designations" },
      { key: "OEM Contact Department" },
      { key: "OEM Portal URL" },
      { key: "Partnership Level" },
      { key: "Distributor Name.id", label: "Distributor Name", preferKey: "Distributor Name" },
      { key: "Distributor Type" },
      { key: "Distributor Contact Person" },
      { key: "Distributor Contact Person..id", label: "Distributor Contact Person", preferKey: "Distributor Contact Person" },
      { key: "Distributor Contact No." },
      { key: "Distributor Contact Number" },
      { key: "Distributor Contact Email" },
      { key: "Distributor Contact Email." },
      { key: "Department" },
    ],
  },
  {
    id: "entity_customer",
    title: "Entity & End Customer",
    fields: [
      { key: "Entity Name.id", label: "Entity Name", preferKey: "Entity Name" },
      { key: "Entity Address" },
      { key: "Entity Email" },
      { key: "Entity Contact Number" },
      { key: "Entity GST No." },
      { key: "End Customer" },
      { key: "Customer Name" },
    ],
  },
  {
    id: "system",
    title: "System / Audit",
    fields: [
      { key: "Created Time", kind: "datetime" },
      { key: "Modified Time", kind: "datetime" },
      { key: "Lead Date", kind: "date" },
      { key: "Modified Date", kind: "date" },
      { key: "Assigned Date", kind: "date" },
      { key: "Last Activity Time", kind: "datetime" },
      { key: "Converted Date Time", kind: "datetime" },
      { key: "Created By.id", label: "Created By", preferKey: "Created By", kind: "user" },
      { key: "Modified By.id", label: "Modified By", preferKey: "Modified By", kind: "user" },
      { key: "Currency" },
      { key: "Exchange Rate" },
      { key: "Score" },
      { key: "Positive Score" },
      { key: "Negative Score" },
      { key: "Touch Point Score" },
      { key: "Positive Touch Point Score" },
      { key: "Negative Touch Point Score" },
      { key: "Converted Account.id", label: "Converted Account" },
      { key: "Converted Contact.id", label: "Converted Contact" },
      { key: "Converted Deal.id", label: "Converted Deal" },
      { key: "Campaign Source.id", label: "Campaign Source" },
      { key: "Connected To.id", label: "Connected To" },
      { key: "Connected To.Module" },
      { key: "Layout.id", label: "Layout Id" },
      { key: "Tag" },
      { key: "Website" },
      { key: "Skype ID" },
      { key: "Twitter" },
      { key: "Secondary Email" },
      { key: "Fax" },
      { key: "Email Opt Out", kind: "bool" },
      { key: "Is Record Duplicate", kind: "bool" },
      { key: "Lead Conversion Time" },
      { key: "Unsubscribed Mode" },
      { key: "Unsubscribed Time", kind: "datetime" },
      { key: "Last Enriched Time", kind: "datetime" },
      { key: "Enrich Status" },
      { key: "Lead Image" },
      { key: "User Modified Time", kind: "datetime" },
      { key: "System Modified Time", kind: "datetime" },
      { key: "User Related Activity Time", kind: "datetime" },
      { key: "System Related Activity Time", kind: "datetime" },
      { key: "Change Log Time", kind: "datetime" },
    ],
  },
];
