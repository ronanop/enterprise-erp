"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, FileText, MapPin } from "lucide-react";

import { CrmErrorBanner, CrmPage, CrmSection } from "@/components/crm/crm-ui";
import { CrmCustomFieldsSection } from "@/components/crm/sales/crm-custom-fields-section";
import { CrmSessionEmployeeField } from "@/components/crm/sales/crm-session-employee-field";
import { KycContactDesignationField } from "@/components/crm/sales/kyc-contact-designation-field";
import {
  FinanceField,
  FinanceSelect,
  FinanceTextarea,
} from "@/components/finance/journals/finance-form-field";
import {
  RequiredFieldsDialog,
  missingRequiredMessage,
} from "@/components/crm/sales/required-fields-dialog";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { useCrmSettingsEffective } from "@/hooks/use-crm-settings";
import {
  resolveSessionEmployeeId,
  resolveSessionEmployeeLabel,
  stripEmployeeCodeSuffix,
} from "@/lib/crm/session-employee";
import { formFieldsMap, pushRequired } from "@/lib/crm/crm-settings-ui";
import { containsUnsafeMarkup } from "@/lib/text-safety";
import {
  COMPANY_LEAD_SOURCES,
  companyLeadSourceLabel,
  normalizeCompanyLeadSource,
} from "@/lib/crm/company-lead-sources";
import { catalogOptions } from "@/services/crm-settings-service";
import { ApiClientError } from "@/services/api-client";

import {
  createCompanyGst,
  listCompanyGst,
  updateCompanyGst,
} from "@/services/crm-deal-controls-service";
import {
  createCompany,
  getCompany,
  listBranchOptions,
  listCrmMemberOptions,
  listMarketingEventOptions,
  peekNextCompanyAccountNumber,
  updateCompany,
  type Company,
  type CompanyFormInput,
  type Option,
} from "@/services/sales-crm-service";

/** Indian GSTIN: 2-digit state + PAN + entity + Z + check digit. */
const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function normalizeGstin(value: string): string {
  return value.trim().toUpperCase().replaceAll(" ", "");
}

const FALLBACK_INDUSTRIES = [
  "IT & Technology",
  "Manufacturing",
  "Healthcare",
  "BFSI",
  "Retail",
  "Government",
  "Education",
  "Telecom",
  "Others",
];

/** Host from a website URL/value, without protocol/www/path. */
function websiteHost(website: string): string | null {
  const raw = website.trim().toLowerCase();
  if (!raw) return null;
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const host = new URL(withProto).hostname.replace(/^www\./, "");
    return host || null;
  } catch {
    const host = raw
      .replace(/^https?:\/\//i, "")
      .split("/")[0]
      ?.replace(/^www\./, "");
    return host || null;
  }
}

function emailDomain(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at < 0) return null;
  const domain = trimmed.slice(at + 1).replace(/\.$/, "");
  return domain.includes(".") ? domain : null;
}

/** Soft check only — mismatch must not block save. */
function emailMatchesWebsite(email: string, website: string): boolean {
  const domain = emailDomain(email);
  const host = websiteHost(website);
  if (!domain || !host) return true;
  return domain === host || domain.endsWith(`.${host}`);
}

const EMPTY_FORM: CompanyFormInput = {
  branch_id: "",
  customer_name: "",
  account_owner_id: "",
  account_type: "customer",
  industry: "",
  other_industries: "",
  portal_id: "",
  source: "",
  partner_names: "",
  marketing_event_id: "",
  rating: "",
  first_name: "",
  last_name: "",
  customer_email: "",
  phone: "",
  website: "",
  account_ownership_id: "",
  customer_id_ext: "",
  role: "",
  billing_street: "",
  billing_city: "",
  billing_state: "",
  billing_code: "",
  billing_country: "India",
  shipping_street: "",
  shipping_city: "",
  shipping_state: "",
  shipping_code: "",
  shipping_country: "",
  description: "",
};

export function CompanyFormPage({ companyId }: { companyId?: string }) {
  const router = useRouter();
  const isEdit = Boolean(companyId);
  const { user } = useAuthUser();
  const { settings } = useCrmSettingsEffective();
  const companyFields = useMemo(() => formFieldsMap(settings, "company"), [settings]);
  const [company, setCompany] = useState<Company | null>(null);
  const [form, setForm] = useState<CompanyFormInput>(EMPTY_FORM);
  const [otherSource, setOtherSource] = useState("");
  const [employees, setEmployees] = useState<Option[]>([]);
  const [marketingEvents, setMarketingEvents] = useState<Option[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mandateOpen, setMandateOpen] = useState(false);
  const [mandateMessage, setMandateMessage] = useState("");
  const [nextAccountNumber, setNextAccountNumber] = useState("");
  const [sameAsBilling, setSameAsBilling] = useState(false);
  /** Head-office GSTIN for this customer account (branches come from POs). */
  const [headOfficeGstin, setHeadOfficeGstin] = useState("");
  const [customFields, setCustomFields] = useState<Record<string, unknown>>({});

  const industryOptions = useMemo(() => {
    const opts = catalogOptions(settings, "industries");
    if (opts.length > 0) return opts;
    return FALLBACK_INDUSTRIES.map((value, order) => ({
      value,
      label: value,
      enabled: true,
      order,
    }));
  }, [settings]);

  const companySourceOptions = useMemo(() => {
    const opts = catalogOptions(settings, "company_lead_sources");
    if (opts.length > 0) return opts;
    return COMPANY_LEAD_SOURCES.map((value, order) => ({
      value,
      label: companyLeadSourceLabel(value),
      enabled: true,
      order,
    }));
  }, [settings]);

  const knownCompanySourceValues = useMemo(
    () => new Set(companySourceOptions.map((option) => option.value)),
    [companySourceOptions],
  );

  const backHref = isEdit && companyId ? `/crm/companies/${companyId}` : "/crm/companies";
  const backLabel = isEdit ? (company?.customer_name ?? "Company") : "Companies";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [branches, emps, events, companyRow] = await Promise.all([
        listBranchOptions(),
        listCrmMemberOptions(),
        listMarketingEventOptions().catch(() => [] as Option[]),
        companyId ? getCompany(companyId) : Promise.resolve(null),
      ]);
      setEmployees(emps);
      setMarketingEvents(events);
      if (companyRow) {
        const normalizedSource = normalizeCompanyLeadSource(companyRow.source);
        const knownSource = knownCompanySourceValues.has(normalizedSource);
        setCompany(companyRow);
        setCustomFields(
          companyRow.custom_fields && typeof companyRow.custom_fields === "object"
            ? { ...companyRow.custom_fields }
            : {},
        );
        setForm({
          branch_id: companyRow.branch_id,
          customer_name: companyRow.customer_name,
          account_owner_id: companyRow.account_owner_id ?? "",
          account_type: companyRow.account_type || "customer",
          industry: companyRow.industry,
          other_industries: companyRow.other_industries ?? "",
          portal_id: companyRow.portal_id ?? "",
          source: knownSource ? normalizedSource : "other",
          partner_names: companyRow.partner_names ?? "",
          marketing_event_id: companyRow.marketing_event_id ?? "",
          rating: companyRow.rating ?? "",
          first_name: companyRow.first_name ?? "",
          last_name: companyRow.last_name ?? "",
          customer_email: companyRow.customer_email ?? "",
          phone: companyRow.phone ?? "",
          website: companyRow.website ?? "",
          account_ownership_id: companyRow.account_ownership_id ?? "",
          customer_id_ext: companyRow.customer_id_ext ?? "",
          role: companyRow.role ?? "",
          billing_street: companyRow.billing_street,
          billing_city: companyRow.billing_city,
          billing_state: companyRow.billing_state,
          billing_code: companyRow.billing_code,
          billing_country: companyRow.billing_country,
          shipping_street: companyRow.shipping_street ?? "",
          shipping_city: companyRow.shipping_city ?? "",
          shipping_state: companyRow.shipping_state ?? "",
          shipping_code: companyRow.shipping_code ?? "",
          shipping_country: companyRow.shipping_country ?? "",
          description: companyRow.description ?? "",
        });
        setOtherSource(knownSource ? "" : companyRow.source);
        setSameAsBilling(
          Boolean(companyRow.billing_street?.trim()) &&
          (companyRow.shipping_street ?? "") === companyRow.billing_street &&
          (companyRow.shipping_city ?? "") === companyRow.billing_city &&
          (companyRow.shipping_state ?? "") === companyRow.billing_state &&
          (companyRow.shipping_code ?? "") === companyRow.billing_code &&
          (companyRow.shipping_country ?? "") === companyRow.billing_country,
        );
        const gstRows = await listCompanyGst(companyRow.id).catch(() => []);
        const headOffice = gstRows.find((row) => row.is_head_office) ?? gstRows[0] ?? null;
        setHeadOfficeGstin(headOffice?.gstin ?? "");
      } else {
        setCompany(null);
        const sessionOwnerId = resolveSessionEmployeeId(emps, user);
        setForm({
          ...EMPTY_FORM,
          branch_id: branches[0]?.id ?? "",
          account_owner_id: sessionOwnerId,
        });
        setOtherSource("");
        setSameAsBilling(false);
        setHeadOfficeGstin("");
        setCustomFields({});
        const nextNo = await peekNextCompanyAccountNumber().catch(() => "");
        setNextAccountNumber(nextNo);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load company form");
    } finally {
      setLoading(false);
    }
  }, [companyId, user, knownCompanySourceValues]);

  const accountManagerLabel = useMemo(() => {
    if (form.account_owner_id) {
      const fromList = employees.find((e) => e.id === form.account_owner_id)?.label;
      if (fromList) return stripEmployeeCodeSuffix(fromList);
      // Owner may be missing from /crm/members (Zoho import / empty employee name).
      const fromServer =
        form.account_owner_id === company?.account_owner_id
          ? company?.account_owner_name?.trim()
          : "";
      if (fromServer) return fromServer;
      // Only fall back to the session name when this account is actually theirs.
      const sessionId = resolveSessionEmployeeId(employees, user);
      if (sessionId && sessionId === form.account_owner_id) {
        return resolveSessionEmployeeLabel(employees, user);
      }
      if (user?.employeeId && user.employeeId === form.account_owner_id) {
        return user.displayName?.trim() || user.email?.trim() || form.account_owner_id;
      }
      return "-";
    }
    return resolveSessionEmployeeLabel(employees, user);
  }, [company, employees, form.account_owner_id, user]);

  const emailDomainMismatch = useMemo(() => {
    const email = form.customer_email?.trim() ?? "";
    const site = form.website?.trim() ?? "";
    if (!email || !site) return false;
    return !emailMatchesWebsite(email, site);
  }, [form.customer_email, form.website]);

  const normalizedHeadGstin = useMemo(() => normalizeGstin(headOfficeGstin), [headOfficeGstin]);
  const headGstinInvalid =
    normalizedHeadGstin.length > 0 && !GSTIN_PATTERN.test(normalizedHeadGstin);

  useEffect(() => {
    void load();
  }, [load]);

  function set<K extends keyof CompanyFormInput>(key: K, value: CompanyFormInput[K]) {
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (
        sameAsBilling &&
        (key === "billing_street" ||
          key === "billing_city" ||
          key === "billing_state" ||
          key === "billing_code" ||
          key === "billing_country")
      ) {
        next.shipping_street = next.billing_street;
        next.shipping_city = next.billing_city;
        next.shipping_state = next.billing_state;
        next.shipping_code = next.billing_code;
        next.shipping_country = next.billing_country;
      }
      return next;
    });
  }

  function onSameAsBillingChange(checked: boolean) {
    setSameAsBilling(checked);
    if (checked) {
      setForm((f) => ({
        ...f,
        shipping_street: f.billing_street,
        shipping_city: f.billing_city,
        shipping_state: f.billing_state,
        shipping_code: f.billing_code,
        shipping_country: f.billing_country,
      }));
    }
  }

  async function save() {
    const missing: string[] = [];
    pushRequired(missing, companyFields, "customer_name", "Company Name", !form.customer_name.trim(), true);
    pushRequired(missing, companyFields, "industry", "Industry", !form.industry, true);
    pushRequired(missing, companyFields, "source", "Source", !form.source, true);
    if (form.source === "other" && !otherSource.trim()) missing.push("Other Source");
    if (form.source === "multi_tier" && !form.partner_names?.trim()) missing.push("Partner Names");
    if (form.source === "event" && !form.marketing_event_id) missing.push("Event");
    pushRequired(missing, companyFields, "first_name", "First Name", !form.first_name?.trim(), true);
    pushRequired(missing, companyFields, "last_name", "Last Name", !form.last_name?.trim(), true);
    pushRequired(missing, companyFields, "role", "Designation", !form.role?.trim(), true);
    pushRequired(missing, companyFields, "customer_email", "Customer Email", !form.customer_email?.trim(), true);
    pushRequired(missing, companyFields, "phone", "Phone", !form.phone?.trim(), true);
    pushRequired(missing, companyFields, "website", "Website", !form.website?.trim(), true);
    if (!isEdit) {
      pushRequired(missing, companyFields, "branch_id", "Branch", !form.branch_id, true);
    }
    pushRequired(missing, companyFields, "billing_street", "Billing Street", !form.billing_street.trim(), true);
    pushRequired(missing, companyFields, "billing_city", "Billing City", !form.billing_city.trim(), true);
    pushRequired(missing, companyFields, "billing_state", "Billing State", !form.billing_state.trim(), true);
    pushRequired(missing, companyFields, "billing_code", "Billing Code", !form.billing_code.trim(), true);
    pushRequired(missing, companyFields, "billing_country", "Billing Country", !form.billing_country.trim(), true);
    if (missing.length > 0) {
      setMandateMessage(missingRequiredMessage(missing));
      setMandateOpen(true);
      return;
    }

    const unsafeFields: string[] = [];
    const plainTextChecks: Array<[string, string | null | undefined]> = [
      ["Company Name", form.customer_name],
      ["First Name", form.first_name],
      ["Last Name", form.last_name],
      ["Designation", form.role],
      ["Customer Email", form.customer_email],
      ["Phone", form.phone],
      ["Website", form.website],
      ["Partner Names", form.partner_names],
      ["Other Industries", form.other_industries],
      ["Description", form.description],
      ["Billing Street", form.billing_street],
      ["Billing City", form.billing_city],
      ["Billing State", form.billing_state],
      ["Billing Code", form.billing_code],
      ["Billing Country", form.billing_country],
      ["Shipping Street", form.shipping_street],
      ["Shipping City", form.shipping_city],
      ["Shipping State", form.shipping_state],
      ["Shipping Code", form.shipping_code],
      ["Shipping Country", form.shipping_country],
    ];
    if (form.source === "other") {
      plainTextChecks.push(["Other Source", otherSource]);
    }
    for (const [label, value] of plainTextChecks) {
      if (value && containsUnsafeMarkup(value)) unsafeFields.push(label);
    }
    if (unsafeFields.length > 0) {
      setError(
        `${unsafeFields.join(", ")} cannot contain HTML or script content.`,
      );
      return;
    }
    if (headGstinInvalid) {
      setError("GST Number must be a valid 15-character GSTIN (or leave it blank).");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload: CompanyFormInput = {
        ...form,
        account_type: "customer",
        source: form.source === "other" ? otherSource.trim() : form.source,
        partner_names:
          form.source === "multi_tier" ? form.partner_names?.trim() || null : null,
        marketing_event_id: form.source === "event" ? form.marketing_event_id || null : null,
        account_owner_id: form.account_owner_id || null,
        account_ownership_id: form.account_ownership_id || null,
        custom_fields: Object.keys(customFields).length > 0 ? customFields : null,
      };
      const saved = isEdit && companyId
        ? await updateCompany(companyId, payload)
        : await createCompany(payload);

      if (normalizedHeadGstin) {
        const billingAddress = [
          form.billing_street,
          form.billing_city,
          form.billing_state,
          form.billing_code,
          form.billing_country,
        ]
          .map((part) => part.trim())
          .filter(Boolean)
          .join(", ");
        const existing = await listCompanyGst(saved.id).catch(() => []);
        const already = existing.find((row) => row.gstin === normalizedHeadGstin);
        if (already) {
          if (!already.is_head_office) {
            await updateCompanyGst(already.id, { is_head_office: true });
          }
        } else {
          await createCompanyGst(saved.id, {
            gstin: normalizedHeadGstin,
            is_head_office: true,
            location_label: "Head office",
            billing_address: billingAddress || null,
          });
        }
      }

      router.push(`/crm/companies/${saved.id}`);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? `${err.message}${err.errors.length ? `: ${err.errors.join(", ")}` : ""}`
          : "Failed to save company",
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted/60" />
      </div>
    );
  }

  return (
    <CrmPage>
      <Link
        href={backHref}
        className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary transition-opacity duration-200 hover:opacity-80"
      >
        <ArrowLeft className="size-3.5" /> {backLabel}
      </Link>

      <PageHeader
        title={isEdit ? `Edit ${company?.customer_name ?? "Company"}` : "Create Company"}
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer"
              onClick={() => router.push(backHref)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="cursor-pointer"
              onClick={() => void save()}
              disabled={saving}
            >
              {saving ? "Saving…" : isEdit ? "Save changes" : "Save Company"}
            </Button>
          </>
        }
      />

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <CrmSection title="Account Information" icon={Building2}>
        <div className="grid gap-4 lg:grid-cols-2 lg:gap-x-10">
          <div className="space-y-3">
            <CrmSessionEmployeeField
              label="Account Manager Owner"
              value={accountManagerLabel}
            />
            <FinanceField label="First Name *">
              <Input value={form.first_name ?? ""} onChange={(e) => set("first_name", e.target.value)} />
            </FinanceField>
            <FinanceField label="Company ID">
              <Input
                value={
                  isEdit
                    ? (company?.account_number ?? "")
                    : nextAccountNumber || "Assigning…"
                }
                disabled
                aria-readonly="true"
                className="font-mono text-sm"
              />
            </FinanceField>
            <FinanceField
              label="GST Number"
              error={
                headGstinInvalid
                  ? "Enter a valid 15-character GSTIN, or leave blank"
                  : undefined
              }
            >
              <Input
                value={headOfficeGstin}
                maxLength={15}
                onChange={(e) => setHeadOfficeGstin(e.target.value.toUpperCase())}
                aria-invalid={headGstinInvalid || undefined}
                className={
                  headGstinInvalid
                    ? "font-mono text-sm border-destructive/70 text-destructive focus-visible:border-destructive focus-visible:ring-destructive/20"
                    : "font-mono text-sm"
                }
              />
            </FinanceField>
            <FinanceField label="Industry *">
              <FinanceSelect value={form.industry} onChange={(e) => set("industry", e.target.value)}>
                <option value="">None</option>
                {industryOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </FinanceSelect>
            </FinanceField>
            <FinanceField label="Other Industries">
              <Input
                value={form.other_industries ?? ""}
                onChange={(e) => set("other_industries", e.target.value)}
              />
            </FinanceField>
            <FinanceField label="Source *">
              <FinanceSelect
                value={form.source}
                onChange={(e) => {
                  const value = e.target.value;
                  setForm((f) => ({
                    ...f,
                    source: value,
                    partner_names: value === "multi_tier" ? f.partner_names : "",
                    marketing_event_id: value === "event" ? f.marketing_event_id : "",
                  }));
                  if (value !== "other") setOtherSource("");
                }}
              >
                <option value="">None</option>
                {companySourceOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label || companyLeadSourceLabel(option.value)}
                  </option>
                ))}
              </FinanceSelect>
            </FinanceField>
            {form.source === "multi_tier" ? (
              <FinanceField label="Partner Names *">
                <Input
                  value={form.partner_names ?? ""}
                  onChange={(e) => set("partner_names", e.target.value)}
                  placeholder="Enter partner company names"
                />
              </FinanceField>
            ) : null}
            {form.source === "event" ? (
              <FinanceField label="Event *">
                <FinanceSelect
                  value={form.marketing_event_id ?? ""}
                  onChange={(e) => set("marketing_event_id", e.target.value)}
                >
                  <option value="">
                    {marketingEvents.length > 0 ? "None" : "No marketing events found"}
                  </option>
                  {marketingEvents.map((event) => (
                    <option key={event.id} value={event.id}>
                      {event.label}
                    </option>
                  ))}
                </FinanceSelect>
              </FinanceField>
            ) : null}
            {form.source === "other" ? (
              <FinanceField label="Other Source *">
                <Input
                  value={otherSource}
                  onChange={(e) => setOtherSource(e.target.value)}
                  placeholder="Enter source"
                />
              </FinanceField>
            ) : null}
          </div>

          <div className="space-y-3">
            <FinanceField label="Company Name *">
              <Input value={form.customer_name} onChange={(e) => set("customer_name", e.target.value)} />
            </FinanceField>
            <FinanceField label="Last Name *">
              <Input value={form.last_name ?? ""} onChange={(e) => set("last_name", e.target.value)} />
            </FinanceField>
            <FinanceField label="Designation *">
              <KycContactDesignationField
                value={form.role ?? ""}
                onChange={(designation) => set("role", designation)}
              />
            </FinanceField>
            <FinanceField
              label="Customer Email *"
              error={
                emailDomainMismatch ? "Email domain does not match website" : undefined
              }
            >
              <Input
                type="email"
                value={form.customer_email ?? ""}
                onChange={(e) => set("customer_email", e.target.value)}
                aria-invalid={emailDomainMismatch || undefined}
                className={
                  emailDomainMismatch
                    ? "border-destructive/70 text-destructive focus-visible:border-destructive focus-visible:ring-destructive/20"
                    : undefined
                }
              />
            </FinanceField>
            <FinanceField label="Phone *">
              <Input value={form.phone ?? ""} onChange={(e) => set("phone", e.target.value)} />
            </FinanceField>
            <FinanceField label="Website *">
              <Input value={form.website ?? ""} onChange={(e) => set("website", e.target.value)} />
            </FinanceField>
            <FinanceField label="Assigned Ownership">
              <FinanceSelect
                value={form.account_ownership_id ?? ""}
                onChange={(e) => set("account_ownership_id", e.target.value)}
              >
                <option value="">None</option>
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {employee.label}
                  </option>
                ))}
              </FinanceSelect>
            </FinanceField>
          </div>
        </div>
      </CrmSection>

      <CrmSection title="Address Information" icon={MapPin}>
        <div className="grid min-w-0 gap-y-6">
          <div className="grid min-w-0 max-w-xl grid-cols-1 gap-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Billing Address
            </p>
            <FinanceField label="Street *">
              <Input value={form.billing_street} onChange={(e) => set("billing_street", e.target.value)} />
            </FinanceField>
            <FinanceField label="City *">
              <Input value={form.billing_city} onChange={(e) => set("billing_city", e.target.value)} />
            </FinanceField>
            <FinanceField label="State *">
              <Input value={form.billing_state} onChange={(e) => set("billing_state", e.target.value)} />
            </FinanceField>
            <FinanceField label="Code *">
              <Input value={form.billing_code} onChange={(e) => set("billing_code", e.target.value)} />
            </FinanceField>
            <FinanceField label="Country *">
              <Input
                value={form.billing_country}
                onChange={(e) => set("billing_country", e.target.value)}
              />
            </FinanceField>
          </div>

          <div className="grid min-w-0 max-w-xl grid-cols-1 gap-y-3 border-t border-border/60 pt-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Shipping Address
              </p>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-foreground">
                <input
                  type="checkbox"
                  checked={sameAsBilling}
                  onChange={(e) => onSameAsBillingChange(e.target.checked)}
                  className="size-4 cursor-pointer rounded border-input accent-primary transition-colors duration-150"
                />
                Same as Billing
              </label>
            </div>

            {sameAsBilling ? (
              <>
                <FinanceField label="Street">
                  <Input
                    value={form.shipping_street ?? ""}
                    disabled
                    className="cursor-not-allowed opacity-70"
                  />
                </FinanceField>
                <FinanceField label="City">
                  <Input
                    value={form.shipping_city ?? ""}
                    disabled
                    className="cursor-not-allowed opacity-70"
                  />
                </FinanceField>
                <FinanceField label="State">
                  <Input
                    value={form.shipping_state ?? ""}
                    disabled
                    className="cursor-not-allowed opacity-70"
                  />
                </FinanceField>
                <FinanceField label="Code">
                  <Input
                    value={form.shipping_code ?? ""}
                    disabled
                    className="cursor-not-allowed opacity-70"
                  />
                </FinanceField>
                <FinanceField label="Country">
                  <Input
                    value={form.shipping_country ?? ""}
                    disabled
                    className="cursor-not-allowed opacity-70"
                  />
                </FinanceField>
              </>
            ) : (
              <>
                <FinanceField label="Street">
                  <Input
                    value={form.shipping_street ?? ""}
                    onChange={(e) => set("shipping_street", e.target.value)}
                  />
                </FinanceField>
                <FinanceField label="City">
                  <Input
                    value={form.shipping_city ?? ""}
                    onChange={(e) => set("shipping_city", e.target.value)}
                  />
                </FinanceField>
                <FinanceField label="State">
                  <Input
                    value={form.shipping_state ?? ""}
                    onChange={(e) => set("shipping_state", e.target.value)}
                  />
                </FinanceField>
                <FinanceField label="Code">
                  <Input
                    value={form.shipping_code ?? ""}
                    onChange={(e) => set("shipping_code", e.target.value)}
                  />
                </FinanceField>
                <FinanceField label="Country">
                  <Input
                    value={form.shipping_country ?? ""}
                    onChange={(e) => set("shipping_country", e.target.value)}
                  />
                </FinanceField>
              </>
            )}
          </div>
        </div>
      </CrmSection>

      <CrmCustomFieldsSection
        entity="company"
        values={customFields}
        onChange={setCustomFields}
      />

      <CrmSection title="Description Information" icon={FileText}>
        <FinanceField label="Description">
          <FinanceTextarea
            value={form.description ?? ""}
            onChange={(e) => set("description", e.target.value)}
          />
        </FinanceField>
      </CrmSection>

      <RequiredFieldsDialog
        open={mandateOpen}
        message={mandateMessage}
        onClose={() => setMandateOpen(false)}
      />
    </CrmPage>
  );
}
