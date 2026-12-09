"use client";

import { FormInput } from "lucide-react";

import { CrmSection } from "@/components/crm/crm-ui";
import {
  CrmReadOnlyField,
  CrmReadOnlyTextarea,
  textOrDash,
} from "@/components/crm/sales/crm-readonly-field";
import { formatInr, fullName, type Option, type SalesLead } from "@/services/sales-crm-service";
import {
  LEAD_CSV_SECTIONS,
  leadCsvFieldLabel,
  type LeadCsvField,
} from "@/lib/crm/lead-csv-fields";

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
  return parsed.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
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

function formatBool(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const s = String(value).trim().toLowerCase();
  if (["true", "yes", "y", "1"].includes(s)) return "Yes";
  if (["false", "no", "n", "0"].includes(s)) return "No";
  return String(value);
}

function rawFrom(cf: Record<string, unknown>, field: LeadCsvField): unknown {
  if (field.preferKey && cf[field.preferKey] != null && String(cf[field.preferKey]).trim() !== "") {
    return cf[field.preferKey];
  }
  return cf[field.key];
}

function buildValueMap(lead: SalesLead, employees: Option[], accountName?: string | null) {
  const cf = { ...(lead.custom_fields ?? {}) } as Record<string, unknown>;
  const owner = employees.find((e) => e.id === lead.owner_employee_id)?.label;
  if (owner) cf["Lead Owner"] = owner;
  if (accountName?.trim()) cf["Account Name"] = accountName.trim();
  if (lead.entity_name) cf["Entity Name"] = lead.entity_name;
  if (lead.oem_name) cf["OEM Name"] = lead.oem_name;
  if (lead.distributor_name) cf["Distributor Name"] = lead.distributor_name;
  cf["Full Name"] = cf["Full Name"] || fullName(lead);
  cf["First Name"] = cf["First Name"] || lead.first_name;
  cf["Last Name"] = cf["Last Name"] || lead.last_name;
  cf.Email = cf.Email || lead.email;
  cf.Mobile = cf.Mobile || lead.mobile;
  cf.Company = cf.Company || accountName || lead.company_name;
  cf["Lead Status"] = cf["Lead Status"] || lead.status;
  cf["Product Type"] = cf["Product Type"] || lead.product_type;
  cf["Purchase Model"] = cf["Purchase Model"] || lead.purchase_model;
  cf["DR Number"] = cf["DR Number"] || lead.dr_number;
  cf["Expected Business Amount"] = cf["Expected Business Amount"] ?? lead.expected_amount;
  cf["Expected Closure Date"] = cf["Expected Closure Date"] || lead.expected_closure_date;
  cf["Customer's Project Tittle"] =
    cf["Customer's Project Tittle"] || lead.project_title;
  cf["Client's Project Name"] = cf["Client's Project Name"] || lead.project_title;
  return cf;
}

function formatValue(field: LeadCsvField, raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "-";
  switch (field.kind) {
    case "money":
      return formatMoney(raw);
    case "date":
      return formatDate(String(raw));
    case "datetime":
      return formatDateTime(String(raw));
    case "bool":
      return formatBool(raw);
    default:
      return textOrDash(String(raw));
  }
}

const META_CUSTOM_KEYS = new Set([
  "zoho_id",
  "import_source",
  "Account Name",
  "Entity Name",
  "OEM Name",
  "Distributor Name",
  "Lead Owner",
]);

export function LeadCsvFieldsPanel({
  lead,
  employees,
  accountName,
  showEmpty = true,
}: {
  lead: SalesLead;
  employees: Option[];
  accountName?: string | null;
  showEmpty?: boolean;
}) {
  const values = buildValueMap(lead, employees, accountName);
  const catalogKeys = new Set(LEAD_CSV_SECTIONS.flatMap((s) => s.fields.map((f) => f.key)));
  const extraFields: LeadCsvField[] = Object.keys(lead.custom_fields ?? {})
    .filter((key) => !catalogKeys.has(key) && !META_CUSTOM_KEYS.has(key))
    .filter((key) => {
      const raw = lead.custom_fields?.[key];
      return raw !== null && raw !== undefined && String(raw).trim() !== "";
    })
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ key, label: key.replaceAll("_", " ") }));

  return (
    <div className="space-y-4">
      {LEAD_CSV_SECTIONS.map((section) => {
        const fields = showEmpty
          ? section.fields
          : section.fields.filter((f) => {
              const raw = rawFrom(values, f);
              return raw !== null && raw !== undefined && String(raw).trim() !== "";
            });
        if (fields.length === 0) return null;
        return (
          <CrmSection key={section.id} title={section.title} icon={FormInput}>
            <div className="grid min-w-0 gap-x-6 gap-y-3 md:grid-cols-2">
              {fields.map((field) => {
                const display = formatValue(field, rawFrom(values, field));
                const label = leadCsvFieldLabel(field);
                const long =
                  field.key === "Description" ||
                  field.key === "Description ." ||
                  field.key === "Detail" ||
                  field.key === "Entity Address" ||
                  field.key === "Existing IT Infra";
                return (
                  <div key={field.key} className={long ? "md:col-span-2" : undefined}>
                    {long ? (
                      <CrmReadOnlyTextarea label={label} value={display} />
                    ) : (
                      <CrmReadOnlyField label={label} value={display} />
                    )}
                  </div>
                );
              })}
            </div>
          </CrmSection>
        );
      })}
      {extraFields.length > 0 ? (
        <CrmSection title="Additional Zoho Fields" icon={FormInput}>
          <div className="grid min-w-0 gap-x-6 gap-y-3 md:grid-cols-2">
            {extraFields.map((field) => (
              <CrmReadOnlyField
                key={field.key}
                label={leadCsvFieldLabel(field)}
                value={formatValue(field, values[field.key])}
              />
            ))}
          </div>
        </CrmSection>
      ) : null}
    </div>
  );
}
