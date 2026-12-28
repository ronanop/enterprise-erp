/** Zoho-style CRM directory filters for company, lead, and opportunity lists. */

import { customFormFields, type CrmSettingsConfig } from "@/services/crm-settings-service";

export type CrmListEntity = "company" | "lead" | "opportunity";

export type CrmListFilterOp =
  | "eq"
  | "neq"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "is_empty"
  | "is_not_empty";

export type CrmListFilterField = {
  key: string;
  label: string;
};

export type CrmListFilter = {
  field: string;
  op: CrmListFilterOp;
  value: string;
};

export type CrmListFilterDraft = CrmListFilter & {
  enabled: boolean;
};

export const CRM_LIST_FILTER_OPS: { value: CrmListFilterOp; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "is", needsValue: true },
  { value: "neq", label: "isn't", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "not_contains", label: "doesn't contain", needsValue: true },
  { value: "starts_with", label: "starts with", needsValue: true },
  { value: "ends_with", label: "ends with", needsValue: true },
  { value: "is_empty", label: "is empty", needsValue: false },
  { value: "is_not_empty", label: "is not empty", needsValue: false },
];

export function filterOpNeedsValue(op: CrmListFilterOp): boolean {
  return CRM_LIST_FILTER_OPS.find((item) => item.value === op)?.needsValue ?? true;
}

function field(key: string, label: string): CrmListFilterField {
  return { key, label };
}

const COMPANY_NATIVE_FIELDS: CrmListFilterField[] = [
  field("account_number", "Account Number"),
  field("account_type", "Account Type"),
  field("billing_city", "Billing City"),
  field("billing_code", "Billing Code"),
  field("billing_country", "Billing Country"),
  field("billing_state", "Billing State"),
  field("billing_street", "Billing Street"),
  field("customer_name", "Company Name"),
  field("created_at", "Created Time"),
  field("customer_email", "Email"),
  field("customer_id_ext", "External Customer ID"),
  field("first_name", "First Name"),
  field("industry", "Industry"),
  field("last_name", "Last Name"),
  field("locked", "Locked"),
  field("updated_at", "Modified Time"),
  field("other_industries", "Other Industries"),
  field("partner_names", "Partner Names"),
  field("phone", "Phone"),
  field("portal_id", "Portal ID"),
  field("rating", "Rating"),
  field("role", "Role"),
  field("shipping_city", "Shipping City"),
  field("shipping_code", "Shipping Code"),
  field("shipping_country", "Shipping Country"),
  field("shipping_state", "Shipping State"),
  field("shipping_street", "Shipping Street"),
  field("source", "Source"),
  field("status", "Status"),
  field("website", "Website"),
  field("description", "Description"),
];

const COMPANY_CUSTOM_FIELDS: CrmListFilterField[] = [
  field("AMC Support", "AMC Support"),
  field("Account Ownership.id", "Account Ownership"),
  field("Change Log Time", "Change Log Time"),
  field("Connected To", "Connected To"),
  field("Connected To.id", "Connected To Id"),
  field("Currency", "Currency"),
  field("Customer Email", "Customer Email"),
  field("Desk id", "Desk Id"),
  field("Exchange Rate", "Exchange Rate"),
  field("Last Activity Time", "Last Activity Time"),
  field("MS Support", "MS Support"),
  field("Record Status", "Record Status"),
  field("Score", "Score"),
  field("Source.", "Source (Zoho)"),
  field("System Modified Time", "System Modified Time"),
];

const LEAD_NATIVE_FIELDS: CrmListFilterField[] = [
  field("lead_code", "Lead Code"),
  field("first_name", "First Name"),
  field("last_name", "Last Name"),
  field("salutation", "Salutation"),
  field("designation", "Designation"),
  field("company_name", "Company Name"),
  field("email", "Email"),
  field("mobile", "Mobile"),
  field("status", "Status"),
  field("blueprint_state", "Blueprint State"),
  field("industry", "Industry"),
  field("territory", "Territory"),
  field("region", "Region"),
  field("street", "Street"),
  field("city", "City"),
  field("state", "State"),
  field("zip", "Zip"),
  field("country", "Country"),
  field("expected_amount", "Expected Amount"),
  field("committed_amount", "Committed Amount"),
  field("budget_amount", "Budget Amount"),
  field("expected_closure_date", "Expected Closure Date"),
  field("project_title", "Project Title"),
  field("product_type", "Product Type"),
  field("sub_product_category", "Sub Product Category"),
  field("sub_product", "Sub Product"),
  field("requirement_type", "Requirement Type"),
  field("purchase_model", "Purchase Model"),
  field("dr_number", "DR Number"),
  field("new_dr_number", "New DR Number"),
  field("deal_type", "Sourcing Channel"),
  field("oem_name", "OEM Name"),
  field("distributor_name", "Distributor Name"),
  field("end_customer_name", "End Customer"),
  field("end_customer_location", "End Customer Location"),
  field("entity_name", "Entity Name"),
  field("entity_email", "Entity Email"),
  field("entity_gst", "Entity GST"),
  field("sale_type", "Sale Type"),
  field("lead_type", "Lead Type"),
  field("notes", "Notes"),
  field("lost_reason", "Lost Reason"),
  field("locked", "Locked"),
  field("created_at", "Created Time"),
  field("updated_at", "Modified Time"),
];

const LEAD_CUSTOM_FIELDS: CrmListFilterField[] = [
  field("Account Name", "Account Name"),
  field("Cache Lead ID", "Cache Lead ID"),
  field("Connected To", "Connected To"),
  field("Connected To.id", "Connected To Id"),
  field("Customer's Project Tittle", "Customer's Project Title"),
  field("Email Opt Out", "Email Opt Out"),
  field("Expected Business Amount", "Expected Business Amount"),
  field("Full Name", "Full Name"),
  field("Lead Source", "Lead Source"),
  field("Lead Status", "Lead Status"),
  field("Record Status", "Record Status"),
  field("Type", "Type"),
];

const OPPORTUNITY_NATIVE_FIELDS: CrmListFilterField[] = [
  field("opportunity_code", "Opportunity Code"),
  field("opportunity_name", "Opportunity Name"),
  field("project_title", "Project Title"),
  field("current_stage", "Current Stage"),
  field("status", "Status"),
  field("blueprint_state", "Blueprint State"),
  field("expected_revenue", "Expected Revenue"),
  field("probability_percent", "Probability %"),
  field("expected_close_date", "Expected Close Date"),
  field("forecast_amount", "Forecast Amount"),
  field("deal_won_amount", "Deal Won Amount"),
  field("deal_reg_number", "Deal Reg Number"),
  field("product_type", "Product Type"),
  field("purchase_model", "Purchase Model"),
  field("lease_type", "Lease Type"),
  field("lease_partner", "Lease Partner"),
  field("service_sourcing_channel", "Sourcing Channel"),
  field("cloud_blueprint_variant", "Cloud Blueprint Variant"),
  field("cloud_sub_product", "Cloud Sub Product"),
  field("customer_mrr", "Customer MRR"),
  field("customer_arr", "Customer ARR"),
  field("assessment_type", "Assessment Type"),
  field("po_finance_status", "PO Finance Status"),
  field("po_terms_status", "PO Terms Status"),
  field("lost_reason", "Lost Reason"),
  field("notes", "Notes"),
  field("locked", "Locked"),
  field("document_date", "Document Date"),
  field("created_at", "Created Time"),
  field("updated_at", "Modified Time"),
];

const OPPORTUNITY_CUSTOM_FIELDS: CrmListFilterField[] = [
  field("Account Name", "Account Name"),
  field("Connected To", "Connected To"),
  field("Connected To.id", "Connected To Id"),
  field("Contact Name", "Contact Name"),
  field("Deal Name", "Deal Name"),
  field("Deal Owner", "Deal Owner"),
  field("Email", "Email"),
  field("End Customer", "End Customer"),
  field("Expected Business Amount", "Expected Business Amount"),
  field("Forecast Category", "Forecast Category"),
  field("Industry", "Industry"),
  field("Lead Source", "Lead Source"),
  field("Mobile", "Mobile"),
  field("OEM Name ..id", "OEM Name"),
  field("Product Type", "Product Type (Zoho)"),
  field("Purchase Model", "Purchase Model (Zoho)"),
  field("Requirement Type", "Requirement Type"),
  field("Stage", "Stage"),
];

function nativeAndCustom(entity: CrmListEntity): CrmListFilterField[] {
  if (entity === "company") return [...COMPANY_NATIVE_FIELDS, ...COMPANY_CUSTOM_FIELDS];
  if (entity === "lead") return [...LEAD_NATIVE_FIELDS, ...LEAD_CUSTOM_FIELDS];
  return [...OPPORTUNITY_NATIVE_FIELDS, ...OPPORTUNITY_CUSTOM_FIELDS];
}

export function crmListFilterFields(
  entity: CrmListEntity,
  settings?: CrmSettingsConfig | null,
): CrmListFilterField[] {
  const seen = new Set<string>();
  const labels = new Set<string>();
  const merged: CrmListFilterField[] = [];

  function add(row: CrmListFilterField) {
    const key = row.key.trim();
    const label = row.label.trim() || key;
    if (!key || seen.has(key)) return;
    seen.add(key);
    labels.add(label.toLowerCase());
    merged.push({ key, label });
  }

  for (const row of nativeAndCustom(entity)) add(row);

  const settingsEntity = entity === "company" ? "company" : entity;
  for (const custom of customFormFields(settings, settingsEntity)) {
    const label = custom.label?.trim() || custom.key;
    if (labels.has(label.toLowerCase())) continue;
    add({ key: custom.key, label });
  }

  return merged.sort((a, b) => a.label.localeCompare(b.label));
}

export function serializeListFilters(filters: CrmListFilter[] | undefined): string | undefined {
  if (!filters?.length) return undefined;
  return JSON.stringify(
    filters.map((row) => ({
      field: row.field,
      op: row.op,
      value: filterOpNeedsValue(row.op) ? row.value : null,
    })),
  );
}

export function draftsFromApplied(
  fields: CrmListFilterField[],
  applied: CrmListFilter[],
): CrmListFilterDraft[] {
  const byField = new Map(applied.map((row) => [row.field, row]));
  return fields.map((item) => {
    const current = byField.get(item.key);
    return {
      field: item.key,
      enabled: Boolean(current),
      op: current?.op ?? "eq",
      value: current?.value ?? "",
    };
  });
}

export function appliedFromDrafts(drafts: CrmListFilterDraft[]): {
  filters: CrmListFilter[];
  error: string | null;
} {
  const filters: CrmListFilter[] = [];
  for (const draft of drafts) {
    if (!draft.enabled) continue;
    if (filterOpNeedsValue(draft.op) && !draft.value.trim()) {
      return { filters: [], error: "Enter a value for every checked filter" };
    }
    filters.push({
      field: draft.field,
      op: draft.op,
      value: filterOpNeedsValue(draft.op) ? draft.value.trim() : "",
    });
  }
  return { filters, error: null };
}

export function crmListFilterTitle(entity: CrmListEntity): string {
  if (entity === "company") return "Filter Company by";
  if (entity === "lead") return "Filter Lead by";
  return "Filter Opportunity by";
}
