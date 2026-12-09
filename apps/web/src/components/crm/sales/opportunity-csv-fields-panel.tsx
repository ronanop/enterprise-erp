"use client";

import { Briefcase, FormInput } from "lucide-react";

import { CrmSection } from "@/components/crm/crm-ui";
import {
  CrmReadOnlyField,
  CrmReadOnlyTextarea,
  textOrDash,
} from "@/components/crm/sales/crm-readonly-field";
import { formatInr, fullName, type Opportunity, type Option, type SalesLead } from "@/services/sales-crm-service";
import {
  OPPORTUNITY_CSV_FIELDS,
  OPPORTUNITY_CSV_SECTIONS,
  opportunityCsvFieldLabel,
  type OpportunityCsvField,
  type OpportunityCsvValueKind,
} from "@/lib/crm/opportunity-csv-fields";

const META_CUSTOM_KEYS = new Set([
  "zoho_id",
  "import_source",
  "zoho_stub_for",
  "import_note",
  "Deal Owner",
  "Account Name",
  "Contact Name",
  "Created By",
  "Modified By",
  "Assigned",
  "Sales Reps",
  "User",
  "OEM Name",
  "Distributor Name",
  "Vendor Name",
  "Entity Name",
  "Pre-Sales Owner Name",
  "Campaign Source",
  "Quote Number",
  "OVF",
  "PO",
  "Purchase",
  "Connected To",
]);

function formatDate(value: string | null | undefined): string {
  if (!value) return "-";
  const raw = String(value).trim();
  if (!raw) return "-";
  const day = raw.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    const [y, m, d] = day.split("-");
    return `${d}/${m}/${y}`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "-";
  const raw = String(value).trim();
  if (!raw) return "-";
  const parsed = new Date(raw.includes("T") ? raw : raw.replace(" ", "T"));
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMoney(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  if (!Number.isFinite(n)) return textOrDash(String(value));
  return formatInr(n);
}

function formatPercent(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  if (!Number.isFinite(n)) return textOrDash(String(value));
  return `${n}%`;
}

function formatBool(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const s = String(value).trim().toLowerCase();
  if (["true", "yes", "y", "1"].includes(s)) return "Yes";
  if (["false", "no", "n", "0"].includes(s)) return "No";
  return String(value);
}

function rawFromCustom(
  cf: Record<string, unknown>,
  field: OpportunityCsvField,
): unknown {
  if (field.preferKey && cf[field.preferKey] != null && String(cf[field.preferKey]).trim() !== "") {
    return cf[field.preferKey];
  }
  return cf[field.key];
}

/** Overlay first-class opportunity columns onto CSV keys so mapped fields still display. */
function buildCsvValueMap(input: {
  opportunity: Opportunity;
  employees: Option[];
  accountName?: string | null;
  lead?: SalesLead | null;
}): Record<string, unknown> {
  const { opportunity: opp, employees, accountName, lead } = input;
  const cf = { ...(opp.custom_fields ?? {}) } as Record<string, unknown>;

  const ownerLabel = employees.find((e) => e.id === opp.owner_employee_id)?.label;
  if (ownerLabel) {
    cf["Deal Owner"] = ownerLabel;
  }

  if (accountName?.trim()) {
    cf["Account Name"] = accountName.trim();
  }

  if (lead) {
    const contact = fullName(lead);
    if (contact && contact !== "-") cf["Contact Name"] = contact;
    if (lead.email) cf.Email = cf.Email || lead.email;
    if (lead.mobile) cf.Mobile = cf.Mobile || lead.mobile;
  }

  cf["Deal Name"] = cf["Deal Name"] || opp.opportunity_name;
  cf["Record Id"] = cf["Record Id"] || cf.zoho_id || null;
  cf["Expected Revenue"] =
    cf["Expected Revenue"] ?? (opp.expected_revenue != null ? opp.expected_revenue : null);
  cf["Amount"] = cf.Amount ?? cf["Expected Revenue"];
  cf["Probability (%)"] =
    cf["Probability (%)"] ?? (opp.probability_percent != null ? opp.probability_percent : null);
  cf.Stage = cf.Stage || opp.blueprint_state || opp.current_stage || opp.status;
  cf["Closing Date"] = cf["Closing Date"] || opp.expected_close_date || null;
  cf["Expected Closure Date"] =
    cf["Expected Closure Date"] || opp.expected_close_date || null;
  cf["Created Time"] = cf["Created Time"] || opp.created_at || opp.document_date || null;
  cf["Deal Won Amount"] = cf["Deal Won Amount"] ?? opp.deal_won_amount ?? null;
  cf["Purchase Model"] = cf["Purchase Model"] || opp.purchase_model || null;
  cf["Product Type"] = cf["Product Type"] || opp.product_type || null;
  cf["Client's Project Name"] =
    cf["Client's Project Name"] || opp.project_title || null;
  cf["DR Number"] = cf["DR Number"] || opp.deal_reg_number || null;
  cf["Opportunity Auto No."] =
    cf["Opportunity Auto No."] || opp.deal_reg_number || null;
  cf.Description = cf.Description || opp.notes || null;
  cf["Reason - Loss"] = cf["Reason - Loss"] || opp.lost_reason || null;
  cf["Reason For Loss"] = cf["Reason For Loss"] || opp.lost_reason || null;
  cf.Locked = cf.Locked ?? opp.locked;
  cf["Sow recieved yes"] = cf["Sow recieved yes"] ?? (opp.sow_attached ? "yes" : null);
  cf["BOQ recieved yes"] = cf["BOQ recieved yes"] ?? (opp.boq_attached ? "yes" : null);
  cf["OEM Quotation Rec."] =
    cf["OEM Quotation Rec."] ??
    (opp.oem_quotation_received || opp.oem_quote_attached ? "yes" : null);
  cf["Sub Product Category"] =
    cf["Sub Product Category"] || opp.cloud_sub_product || null;

  return cf;
}

function formatByKind(kind: OpportunityCsvValueKind | undefined, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "-";
  switch (kind) {
    case "money":
      return formatMoney(raw);
    case "percent":
      return formatPercent(raw);
    case "date":
      return formatDate(String(raw));
    case "datetime":
      return formatDateTime(String(raw));
    case "bool":
      return formatBool(raw);
    case "stage":
      return textOrDash(String(raw).replaceAll("_", " "));
    default:
      return textOrDash(String(raw));
  }
}

function FieldRow({
  field,
  values,
}: {
  field: OpportunityCsvField;
  values: Record<string, unknown>;
}) {
  const raw = rawFromCustom(values, field);
  const display = formatByKind(field.kind, raw);
  const label = opportunityCsvFieldLabel(field);
  const isLong =
    field.key === "Description" ||
    field.key === "Description ." ||
    field.key === "Entity Address" ||
    field.key === "Detail" ||
    field.key === "Existing IT Infra" ||
    display.length > 160;

  if (isLong) {
    return <CrmReadOnlyTextarea label={label} value={display} />;
  }
  return <CrmReadOnlyField label={label} value={display} />;
}

export function OpportunityCsvFieldsPanel({
  opportunity,
  employees,
  accountName,
  lead,
  /** When false, skip empty fields. Default true = show every CSV column. */
  showEmpty = true,
}: {
  opportunity: Opportunity;
  employees: Option[];
  accountName?: string | null;
  lead?: SalesLead | null;
  showEmpty?: boolean;
}) {
  const values = buildCsvValueMap({ opportunity, employees, accountName, lead });
  const catalogKeys = new Set(OPPORTUNITY_CSV_FIELDS.map((f) => f.key));
  const extraFields: OpportunityCsvField[] = Object.keys(opportunity.custom_fields ?? {})
    .filter((key) => !catalogKeys.has(key) && !META_CUSTOM_KEYS.has(key))
    .filter((key) => {
      const raw = opportunity.custom_fields?.[key];
      return raw !== null && raw !== undefined && String(raw).trim() !== "";
    })
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, label: key.replaceAll("_", " ") }));

  return (
    <div className="space-y-4">
      {OPPORTUNITY_CSV_SECTIONS.map((section) => {
        const fields = showEmpty
          ? section.fields
          : section.fields.filter((field) => {
              const raw = rawFromCustom(values, field);
              return raw !== null && raw !== undefined && String(raw).trim() !== "";
            });
        if (fields.length === 0) return null;
        const Icon = section.id === "overview" ? Briefcase : FormInput;
        return (
          <CrmSection key={section.id} title={section.title} icon={Icon}>
            <div className="grid min-w-0 gap-x-6 gap-y-3 md:grid-cols-2">
              {fields.map((field) => (
                <div
                  key={field.key}
                  className={
                    field.key === "Description" ||
                    field.key === "Description ." ||
                    field.key === "Entity Address" ||
                    field.key === "Detail" ||
                    field.key === "Existing IT Infra"
                      ? "md:col-span-2"
                      : undefined
                  }
                >
                  <FieldRow field={field} values={values} />
                </div>
              ))}
            </div>
          </CrmSection>
        );
      })}

      {extraFields.length > 0 ? (
        <CrmSection title="Other imported fields" icon={FormInput}>
          <div className="grid min-w-0 gap-x-6 gap-y-3 md:grid-cols-2">
            {extraFields.map((field) => (
              <FieldRow key={field.key} field={field} values={values} />
            ))}
          </div>
        </CrmSection>
      ) : null}
    </div>
  );
}
