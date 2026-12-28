/**
 * Typed wrappers for the Sales CRM (Zoho-replacement) API surface - Companies,
 * Contacts, Products, Quotes, OVF, My Jobs, Attachments, and the sales
 * blueprint state machine (lead / opportunity / quote / ovf).
 *
 * All calls go through the shared `apiClient` / `resourceService` - the UI
 * never talks to the database directly (DG-01).
 */
import { ApiClientError, apiClient, contextService, resourceService } from "@/services/api-client";
import { getAccessToken } from "@/lib/auth";
import { getStoredOrgContext } from "@/lib/org-context-storage";
import { isInlineSafeAttachment, triggerBlobDownload } from "@/lib/safe-attachment";
import { loadCrmOverview } from "@/services/crm-service";
import { env } from "@/utils/env";

function asArray<T>(data: T[] | T | null | undefined): T[] {
  if (Array.isArray(data)) return data;
  if (data == null) return [];
  return [data];
}

function unwrap<T>(res: { data: T | null }): T {
  if (res.data == null) {
    throw new ApiClientError("Empty response from server", 500);
  }
  return res.data;
}

/** CRM list APIs default to page_size=25 (max 200). Walk pages until exhausted. */
const CRM_LIST_PAGE_SIZE = 200;
/** Enough for Zoho-scale local imports (products ~58k → ~291 pages). */
const CRM_LIST_MAX_PAGES = 400;

async function listAllCrmPages<T extends { id?: string }>(
  apiPath: string,
  query?: Record<string, string | number | boolean | null | undefined>,
): Promise<T[]> {
  const all: T[] = [];
  const seenFirstIds = new Set<string>();
  for (let page = 1; page <= CRM_LIST_MAX_PAGES; page += 1) {
    const res = await resourceService.list<T>(apiPath, {
      ...query,
      page,
      page_size: CRM_LIST_PAGE_SIZE,
    });
    const chunk = asArray(res.data);
    const firstId = chunk[0]?.id ? String(chunk[0].id) : "";
    // Some endpoints ignore page and return the same first page every time.
    if (page > 1 && firstId && seenFirstIds.has(firstId)) break;
    if (firstId) seenFirstIds.add(firstId);
    all.push(...chunk);
    if (chunk.length < CRM_LIST_PAGE_SIZE) break;
  }
  return all;
}

export function formatInr(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : value ?? 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number.isFinite(n) ? (n as number) : 0);
}

export function formatInrPrecise(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : value ?? 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? (n as number) : 0);
}

/** Markup on cost — matches quote form Margin % (cost × (1 + pct/100) = sell). */
export function quoteLineMarkupPct(
  unitCost: number | string | null | undefined,
  unitSell: number | string | null | undefined,
  fallback: number | string | null | undefined = 0,
): number {
  const cost = Number(unitCost) || 0;
  const sell = Number(unitSell) || 0;
  if (cost <= 0) return Number(fallback) || 0;
  // Preserve up to 10 decimal places for vendor-matched margin %.
  return Number((((sell - cost) / cost) * 100).toFixed(10));
}

/** Format a margin % for inputs without forcing trailing zeros past significant digits. */
export function formatMarginPctInput(
  value: number | string | null | undefined,
  fallback: number | string | null | undefined = 0,
): string {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    const fb = Number(fallback);
    return Number.isFinite(fb) ? String(fb) : "0";
  }
  // Trim floating noise while keeping up to 10 decimal places.
  return Number(n.toFixed(10)).toString();
}

export function truncateId(id?: string | null): string {
  return id ? id.slice(0, 8) : "-";
}

export function fullName(row: { first_name?: string | null; last_name?: string | null }): string {
  return [row.first_name, row.last_name].filter(Boolean).join(" ").trim() || "-";
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const marker = "base64,";
      const idx = result.indexOf(marker);
      resolve(idx >= 0 ? result.slice(idx + marker.length) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------------
// Shared blueprint types
// ---------------------------------------------------------------------------

export type BlueprintEntity = "lead" | "opportunity" | "quote" | "ovf";

export type PoValidationStage = {
  status: "not_required" | "pending" | "approved" | "rejected";
  remark: string | null;
  decided_at: string | null;
};

/** Finance (tax & commercials) → Legal (terms). Legal unlocks Create OVF. */
export type PoValidation = {
  finance: PoValidationStage;
  legal: PoValidationStage;
};

export type BlueprintState = {
  entity_type: string;
  entity_id: string;
  state: string;
  locked: boolean;
  allowed_actions: string[];
  is_sales_blueprint?: boolean | null;
  po_validation?: PoValidation | null;
};

export type AttachmentUploadItem = {
  file_name: string;
  content_base64?: string;
  content_type?: string;
  file_path?: string;
};

export type BlueprintActionPayload = {
  file_name?: string;
  file_path?: string;
  content_base64?: string;
  content_type?: string;
  files?: AttachmentUploadItem[];
  team_role?: string;
  assigned_user_id?: string;
  assigned_user_ids?: string[];
  /** Per-stage approvers for the customer PO validation chain. */
  finance_user_ids?: string[];
  legal_user_ids?: string[];
  management_user_ids?: string[];
  /** Operations owners handed the services scope once the PO is approved. */
  operations_user_ids?: string[];
  remarks?: string;
  remark?: string;
  reason?: string;
  deal_reg_number?: string;
  valid_until?: string;
  deal_won_amount?: number;
  onboarding_date?: string;
  /** send_po_approval: Sales confirms the customer PO T&C were checked. */
  terms_accepted?: boolean;
};

// ---------------------------------------------------------------------------
// Companies
// ---------------------------------------------------------------------------

export const CRM_COMPANIES_API = "/crm/companies";
export const CRM_GLOBAL_SEARCH_API = "/crm/search";

export type CrmGlobalSearchHit = {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  href: string;
  meta?: Record<string, unknown>;
};

export type CrmGlobalSearchResult = {
  query: string;
  companies: CrmGlobalSearchHit[];
  codes: CrmGlobalSearchHit[];
  leads: CrmGlobalSearchHit[];
  opportunities: CrmGlobalSearchHit[];
  quotes: CrmGlobalSearchHit[];
  ovfs: CrmGlobalSearchHit[];
  contacts: CrmGlobalSearchHit[];
  products: CrmGlobalSearchHit[];
  oems: CrmGlobalSearchHit[];
  totals: Record<string, number>;
};

export async function searchCrmGlobal(
  q: string,
  opts?: { limitPerKind?: number },
): Promise<CrmGlobalSearchResult> {
  const res = await apiClient<CrmGlobalSearchResult>(CRM_GLOBAL_SEARCH_API, {
    query: {
      q,
      limit_per_kind: opts?.limitPerKind ?? 40,
    },
  });
  return unwrap(res);
}

export type Company = {
  id: string;
  company_id: string;
  branch_id: string;
  account_number: string;
  customer_name: string;
  account_owner_id: string | null;
  /** Server-resolved name; present even when the owner has no CRM login (e.g. Zoho import). */
  account_owner_name?: string | null;
  account_ownership_name?: string | null;
  account_type: string | null;
  industry: string;
  other_industries: string | null;
  portal_id: string | null;
  source: string;
  partner_names: string | null;
  marketing_event_id?: string | null;
  rating: string | null;
  first_name: string | null;
  last_name: string | null;
  customer_email: string | null;
  phone: string | null;
  website: string | null;
  account_ownership_id: string | null;
  customer_id_ext: string | null;
  role: string | null;
  billing_street: string;
  billing_city: string;
  billing_state: string;
  billing_code: string;
  billing_country: string;
  shipping_street: string | null;
  shipping_city: string | null;
  shipping_state: string | null;
  shipping_code: string | null;
  shipping_country: string | null;
  description: string | null;
  custom_fields?: Record<string, unknown> | null;
  master_customer_id: string | null;
  status: string;
  locked: boolean;
  version: number;
  created_at?: string | null;
  updated_at?: string | null;
  has_access?: boolean;
  access_request_status?: string | null;
};

export type CompanyAccessGrant = {
  id: string;
  company_account_id: string;
  user_id: string;
  display_name: string | null;
  email: string;
  member_role: string | null;
  source: string;
  granted_by: string | null;
  granted_at: string | null;
};

export type CompanyAccessRequestRow = {
  id: string;
  company_account_id: string;
  company_name: string | null;
  requested_by: string;
  status: string;
  note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_remark: string | null;
};

export type CompanyFormInput = {
  branch_id: string;
  customer_name: string;
  account_owner_id?: string | null;
  account_type?: string | null;
  industry: string;
  other_industries?: string | null;
  portal_id?: string | null;
  source: string;
  partner_names?: string | null;
  marketing_event_id?: string | null;
  rating?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  customer_email?: string | null;
  phone?: string | null;
  website?: string | null;
  account_ownership_id?: string | null;
  customer_id_ext?: string | null;
  role?: string | null;
  billing_street: string;
  billing_city: string;
  billing_state: string;
  billing_code: string;
  billing_country: string;
  shipping_street?: string | null;
  shipping_city?: string | null;
  shipping_state?: string | null;
  shipping_code?: string | null;
  shipping_country?: string | null;
  description?: string | null;
  custom_fields?: Record<string, unknown> | null;
};

export async function listCompanies(scope: "mine" | "all" = "mine"): Promise<Company[]> {
  return listAllCrmPages<Company>(CRM_COMPANIES_API, { scope });
}

/** Single-page company directory fetch (list UIs — do not walk all Zoho-scale pages). */
export async function listCompaniesPaged(params?: {
  scope?: "mine" | "all";
  q?: string;
  filters?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: Company[]; hasMore: boolean; page: number }> {
  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, params?.pageSize ?? 100));
  const res = await resourceService.list<Company>(CRM_COMPANIES_API, {
    scope: params?.scope ?? "mine",
    q: params?.q?.trim() || undefined,
    filters: params?.filters || undefined,
    page,
    page_size: pageSize,
  });
  const rows = asArray(res.data);
  return { rows, hasMore: rows.length >= pageSize, page };
}

export async function listCompanyAccess(companyAccountId: string): Promise<CompanyAccessGrant[]> {
  const res = await apiClient<CompanyAccessGrant[]>(
    `${CRM_COMPANIES_API}/${encodeURIComponent(companyAccountId)}/access`,
  );
  return asArray(res.data);
}

export async function grantCompanyAccess(
  companyAccountId: string,
  body: { user_id: string; member_role?: "sales" | "isr" | "other" },
): Promise<CompanyAccessGrant> {
  return unwrap(
    await apiClient<CompanyAccessGrant>(
      `${CRM_COMPANIES_API}/${encodeURIComponent(companyAccountId)}/access`,
      { method: "POST", body },
    ),
  );
}

export async function revokeCompanyAccess(
  companyAccountId: string,
  userId: string,
): Promise<void> {
  await apiClient(
    `${CRM_COMPANIES_API}/${encodeURIComponent(companyAccountId)}/access/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
  );
}

export async function requestCompanyAccess(
  companyAccountId: string,
  note?: string | null,
): Promise<CompanyAccessRequestRow> {
  return unwrap(
    await apiClient<CompanyAccessRequestRow>(
      `${CRM_COMPANIES_API}/${encodeURIComponent(companyAccountId)}/access-requests`,
      { method: "POST", body: { note: note ?? null } },
    ),
  );
}

export async function peekNextCompanyAccountNumber(): Promise<string> {
  const res = await resourceService.get<{ account_number: string }>(
    CRM_COMPANIES_API,
    "next-account-number",
  );
  return unwrap(res).account_number;
}

export async function getCompany(id: string): Promise<Company> {
  return unwrap(await resourceService.get<Company>(CRM_COMPANIES_API, id));
}

export async function createCompany(body: CompanyFormInput): Promise<Company> {
  return unwrap(await resourceService.create<Company>(CRM_COMPANIES_API, body));
}

export async function updateCompany(id: string, body: Partial<CompanyFormInput>): Promise<Company> {
  return unwrap(await resourceService.update<Company>(CRM_COMPANIES_API, id, body));
}

export async function deleteCompany(id: string): Promise<void> {
  await resourceService.delete(CRM_COMPANIES_API, id);
}

export function companyToFormInput(company: Company, customerName?: string): CompanyFormInput {
  const name = customerName ?? company.customer_name;
  return {
    branch_id: company.branch_id,
    customer_name: name,
    account_owner_id: company.account_owner_id,
    account_type: company.account_type ?? "customer",
    industry: company.industry,
    other_industries: company.other_industries,
    portal_id: company.portal_id,
    source: company.source === "partner" ? "multi_tier" : company.source,
    partner_names: company.partner_names,
    marketing_event_id: company.marketing_event_id,
    rating: company.rating,
    first_name: company.first_name?.trim() || name,
    last_name: company.last_name?.trim() || "-",
    customer_email: company.customer_email?.trim() || "noreply@example.com",
    phone: company.phone?.trim() || "-",
    website: company.website,
    account_ownership_id: company.account_ownership_id,
    customer_id_ext: company.customer_id_ext,
    role: company.role ?? "User",
    billing_street: company.billing_street,
    billing_city: company.billing_city,
    billing_state: company.billing_state,
    billing_code: company.billing_code,
    billing_country: company.billing_country,
    shipping_street: company.shipping_street,
    shipping_city: company.shipping_city,
    shipping_state: company.shipping_state,
    shipping_code: company.shipping_code,
    shipping_country: company.shipping_country,
    description: company.description,
    custom_fields: company.custom_fields ?? null,
  };
}

export type LeadCreateFromCompanyInput = {
  branch_id: string;
  first_name?: string | null;
  last_name?: string | null;
  designation?: string | null;
  salutation?: string | null;
  mobile?: string | null;
  email?: string | null;
  lead_source_id: string;
  partner_names?: string | null;
  marketing_event_id?: string | null;
  owner_employee_id?: string | null;
  assign_to_id?: string | null;
  assigned_date?: string | null;
  expected_amount?: number | null;
  committed_amount?: number | null;
  expected_closure_date?: string | null;
  product_type?: string | null;
  sub_product_category?: string | null;
  sub_product?: string | null;
  sub_product_other?: string | null;
  engagement_score?: number | null;
  portal_link?: string | null;
  project_title?: string | null;
  requirement_type?: string | null;
  purchase_model?: string | null;
  dr_number?: string | null;
  new_dr_number?: string | null;
  deal_type?: string | null;
  industry?: string | null;
  territory?: string | null;
  region?: string | null;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
  oem_name: string;
  oem_contact_person?: string | null;
  oem_contact_number?: string | null;
  oem_contact_email?: string | null;
  distributor_name?: string | null;
  distributor_contact?: string | null;
  distributor_contact_person?: string | null;
  distributor_contact_email?: string | null;
  distributor_department?: string | null;
  end_customer_name?: string | null;
  end_customer_location?: string | null;
  /** sell_through | sell_to */
  sale_type?: string | null;
  entity_name?: string | null;
  entity_email?: string | null;
  entity_address?: string | null;
  entity_gst?: string | null;
  entity_contact?: string | null;
  requires_boq?: boolean;
  requires_sow?: boolean;
  notes?: string | null;
  presales_owner_id?: string | null;
  presales_call_aligned?: boolean | null;
  presales_call_contact_name?: string | null;
  /** JSON map of product type → { aligned, contact_name }. */
  presales_call_by_product?: string | null;
  lead_type?: string | null;
  bid_type?: string | null;
  tender_id?: string | null;
  submission_due_date?: string | null;
  emd_amount?: number | null;
  custom_fields?: Record<string, unknown> | null;
};

export async function createLeadFromCompany(
  companyAccountId: string,
  body: LeadCreateFromCompanyInput,
): Promise<SalesLead> {
  return unwrap(
    await apiClient<SalesLead>(`${CRM_COMPANIES_API}/${companyAccountId}/leads`, {
      method: "POST",
      body,
    }),
  );
}

export async function peekNextLeadDrNumber(
  companyId?: string,
  entityName?: string,
): Promise<string> {
  const query: Record<string, string> = {};
  if (companyId) query.company_id = companyId;
  if (entityName?.trim()) query.entity_name = entityName.trim();
  const res = await apiClient<{ dr_number: string }>("/crm/leads/next-dr-number", {
    query: Object.keys(query).length ? query : undefined,
  });
  return unwrap(res).dr_number;
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

export const CRM_CONTACTS_API = "/crm/contacts";

export type Contact = {
  id: string;
  company_account_id: string;
  company_id: string;
  branch_id: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  title: string | null;
  is_primary: boolean;
  owner_id: string | null;
  status: string;
  version: number;
  custom_fields?: Record<string, unknown> | null;
};

export type ContactFormInput = {
  company_account_id: string;
  branch_id: string;
  first_name: string;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  title?: string | null;
  is_primary?: boolean;
  owner_id?: string | null;
  custom_fields?: Record<string, unknown> | null;
};

export async function listContacts(companyAccountId?: string): Promise<Contact[]> {
  return listAllCrmPages<Contact>(CRM_CONTACTS_API, {
    company_account_id: companyAccountId,
  });
}

export async function createContact(body: ContactFormInput): Promise<Contact> {
  return unwrap(await resourceService.create<Contact>(CRM_CONTACTS_API, body));
}

export async function updateContact(id: string, body: Partial<ContactFormInput>): Promise<Contact> {
  return unwrap(await resourceService.update<Contact>(CRM_CONTACTS_API, id, body));
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export const CRM_PRODUCTS_API = "/crm/products";

export type Product = {
  id: string;
  company_id: string;
  product_code: string;
  product_name: string;
  product_type: string;
  hsn_sac: string | null;
  unit_price: number;
  status: string;
  version: number;
};

export type ProductFormInput = {
  product_code?: string | null;
  product_name: string;
  product_type: string;
  hsn_sac?: string | null;
  unit_price?: number;
  status?: string;
};

export async function listProducts(): Promise<Product[]> {
  // Catalog can be large; still walk pages so sidebar / pickers see the full set.
  return listAllCrmPages<Product>(CRM_PRODUCTS_API);
}

export async function createProduct(body: ProductFormInput): Promise<Product> {
  return unwrap(await resourceService.create<Product>(CRM_PRODUCTS_API, body));
}

export async function updateProduct(id: string, body: Partial<ProductFormInput>): Promise<Product> {
  return unwrap(await resourceService.update<Product>(CRM_PRODUCTS_API, id, body));
}

// ---------------------------------------------------------------------------
// OEMs (partner master)
// ---------------------------------------------------------------------------

export const CRM_OEMS_API = "/crm/oems";

export type Oem = {
  id: string;
  company_id: string;
  oem_code: string;
  oem_name: string;
  contact_person: string | null;
  contact_number: string | null;
  contact_email: string | null;
  status: string;
  version: number;
};

export type OemFormInput = {
  oem_code?: string | null;
  oem_name: string;
  contact_person?: string | null;
  contact_number?: string | null;
  contact_email?: string | null;
  status?: string;
};

export async function listOems(options?: {
  companyId?: string | null;
  activeOnly?: boolean;
}): Promise<Oem[]> {
  const res = await resourceService.list<Oem>(CRM_OEMS_API, {
    ...(options?.companyId ? { company_id: options.companyId } : {}),
    ...(options?.activeOnly ? { active_only: true } : {}),
  });
  return asArray(res.data);
}

/** Active OEM names for lead dropdowns (admin-managed master list). */
export async function listOemNames(companyId?: string | null): Promise<string[]> {
  const res = await apiClient<string[]>(`${CRM_OEMS_API}/names`, {
    query: companyId ? { company_id: companyId } : undefined,
  });
  return asArray(res.data);
}

export async function createOem(body: OemFormInput): Promise<Oem> {
  return unwrap(await resourceService.create<Oem>(CRM_OEMS_API, body));
}

export async function updateOem(id: string, body: Partial<OemFormInput>): Promise<Oem> {
  return unwrap(await resourceService.update<Oem>(CRM_OEMS_API, id, body));
}

export async function deleteOem(id: string): Promise<void> {
  await apiClient(`${CRM_OEMS_API}/${id}`, { method: "DELETE" });
}

export async function seedOemStock(names: readonly string[]): Promise<{
  created: number;
  skipped: number;
}> {
  return unwrap(
    await apiClient<{ created: number; skipped: number }>(`${CRM_OEMS_API}/seed-stock`, {
      method: "POST",
      body: { names: [...names] },
    }),
  );
}

// ---------------------------------------------------------------------------
// Selling entities (billing entity master for leads)
// ---------------------------------------------------------------------------

export const CRM_SELLING_ENTITIES_API = "/crm/selling-entities";

export type SellingEntity = {
  id: string;
  company_id: string;
  entity_code: string;
  entity_name: string;
  entity_email: string | null;
  entity_contact: string | null;
  entity_gst: string | null;
  entity_address: string | null;
  status: string;
  version: number;
};

export async function listSellingEntities(companyId?: string | null): Promise<SellingEntity[]> {
  const res = await resourceService.list<SellingEntity>(CRM_SELLING_ENTITIES_API, {
    page_size: 200,
    ...(companyId ? { company_id: companyId } : {}),
  });
  const rows = asArray(res.data);
  // Unscoped admin lists can return one row per org company — keep unique entity codes.
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = (row.entity_code || row.entity_name || row.id).trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function getSellingEntity(id: string): Promise<SellingEntity> {
  return unwrap(await resourceService.get<SellingEntity>(CRM_SELLING_ENTITIES_API, id));
}

// ---------------------------------------------------------------------------
// Sales Leads (legacy /crm/leads endpoints, filtered to sales-blueprint rows)
// ---------------------------------------------------------------------------

export const CRM_LEADS_API = "/crm/leads";

export type SalesLead = {
  id: string;
  company_id: string;
  branch_id: string;
  lead_code: string;
  first_name: string;
  last_name: string | null;
  designation?: string | null;
  salutation?: string | null;
  mobile: string;
  email: string | null;
  lead_source_id: string;
  partner_names?: string | null;
  marketing_event_id?: string | null;
  status: string;
  blueprint_state: string;
  locked: boolean;
  company_account_id: string | null;
  owner_employee_id: string;
  assign_to_id: string | null;
  assigned_date?: string | null;
  expected_amount: number | null;
  committed_amount?: number | null;
  expected_closure_date: string | null;
  project_title: string | null;
  product_type: string | null;
  sub_product_category: string | null;
  sub_product: string | null;
  sub_product_other: string | null;
  engagement_score?: number | null;
  portal_link?: string | null;
  requirement_type?: string | null;
  purchase_model?: string | null;
  dr_number?: string | null;
  new_dr_number?: string | null;
  deal_type?: string | null;
  industry?: string | null;
  territory?: string | null;
  region?: string | null;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  country?: string | null;
  entity_name: string | null;
  entity_email: string | null;
  entity_address: string | null;
  entity_gst: string | null;
  entity_contact: string | null;
  requires_boq?: boolean;
  requires_sow?: boolean;
  boq_attached?: boolean;
  sow_attached?: boolean;
  presales_call_aligned?: boolean | null;
  presales_call_contact_name?: string | null;
  /** JSON map of product type → { aligned, contact_name }. */
  presales_call_by_product?: string | null;
  oem_name?: string | null;
  oem_contact_person?: string | null;
  oem_contact_number?: string | null;
  oem_contact_email?: string | null;
  distributor_name?: string | null;
  distributor_contact?: string | null;
  distributor_contact_person?: string | null;
  distributor_contact_email?: string | null;
  distributor_department?: string | null;
  end_customer_name?: string | null;
  end_customer_location?: string | null;
  /** sell_through | sell_to */
  sale_type?: string | null;
  notes: string | null;
  convert_remark?: string | null;
  lost_reason?: string | null;
  converted_opportunity_id: string | null;
  presales_owner_id?: string | null;
  lead_type?: string | null;
  bid_type?: string | null;
  tender_id?: string | null;
  submission_due_date?: string | null;
  emd_amount?: number | null;
  custom_fields?: Record<string, unknown> | null;
  version: number;
};

export async function listSalesLeads(companyAccountId?: string): Promise<SalesLead[]> {
  const rows = await listAllCrmPages<SalesLead>(CRM_LEADS_API, {
    company_account_id: companyAccountId,
  });
  return rows.filter((row) => {
    // When scoped to a company account, keep only that account's leads.
    if (companyAccountId && row.company_account_id !== companyAccountId) return false;
    // Hide converted leads from the open-leads directory.
    if (row.blueprint_state === "converted" || row.converted_opportunity_id) return false;
    // Zoho-imported leads may have no company_account_id — still show them.
    return true;
  });
}

/** Single-page leads fetch for directory UIs (server `q` + DB pagination). */
export async function listSalesLeadsPaged(params?: {
  companyAccountId?: string;
  q?: string;
  filters?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: SalesLead[]; hasMore: boolean; page: number }> {
  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, params?.pageSize ?? 100));
  const res = await resourceService.list<SalesLead>(CRM_LEADS_API, {
    company_account_id: params?.companyAccountId,
    q: params?.q?.trim() || undefined,
    filters: params?.filters || undefined,
    page,
    page_size: pageSize,
  });
  const rows = asArray(res.data).filter((row) => {
    if (params?.companyAccountId && row.company_account_id !== params.companyAccountId) {
      return false;
    }
    if (row.blueprint_state === "converted" || row.converted_opportunity_id) return false;
    return true;
  });
  return { rows, hasMore: asArray(res.data).length >= pageSize, page };
}

export async function getSalesLead(id: string): Promise<SalesLead> {
  return unwrap(await resourceService.get<SalesLead>(CRM_LEADS_API, id));
}

export type SalesLeadUpdateInput = Partial<Omit<LeadCreateFromCompanyInput, "branch_id">> & {
  version: number;
};

export async function updateSalesLead(
  id: string,
  body: SalesLeadUpdateInput,
): Promise<SalesLead> {
  return unwrap(
    await apiClient<SalesLead>(`${CRM_LEADS_API}/${id}/sales`, { method: "PATCH", body }),
  );
}

export async function deleteLead(id: string): Promise<void> {
  await apiClient(`${CRM_LEADS_API}/${id}`, { method: "DELETE" });
}

export async function getLeadBlueprint(id: string): Promise<BlueprintState> {
  return unwrap(await apiClient<BlueprintState>(`${CRM_LEADS_API}/${id}/blueprint`));
}

export async function markLeadLost(id: string, reason?: string): Promise<SalesLead> {
  return unwrap(
    await apiClient<SalesLead>(`${CRM_LEADS_API}/${id}/lost`, { method: "POST", body: { reason } }),
  );
}

export type LeadConvertInput = {
  pipeline_id?: string | null;
  opportunity_name?: string | null;
  expected_revenue?: number | null;
  existing_customer_id?: string | null;
  create_customer?: boolean;
  remark?: string | null;
};

/** Converts using lead defaults when body fields are omitted. */
export async function convertLead(id: string, body: LeadConvertInput = {}): Promise<Opportunity> {
  return unwrap(
    await apiClient<Opportunity>(`${CRM_LEADS_API}/${id}/convert`, { method: "POST", body }),
  );
}

// ---------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------

export const CRM_OPPORTUNITIES_API = "/crm/opportunities";

export type Opportunity = {
  id: string;
  company_id: string;
  branch_id: string;
  lead_id: string | null;
  company_account_id: string | null;
  opportunity_code: string;
  opportunity_name: string;
  project_title: string | null;
  owner_employee_id: string;
  status: string;
  current_stage: string;
  document_date?: string | null;
  expected_close_date?: string | null;
  expected_revenue: number;
  probability_percent: number;
  forecast_amount: number | null;
  deal_won_amount?: number | null;
  customer_id: string | null;
  sales_quotation_id: string | null;
  sales_order_id: string | null;
  blueprint_state?: string | null;
  locked?: boolean;
  boq_attached?: boolean;
  sow_attached?: boolean;
  boq_approved?: boolean;
  sow_approved?: boolean;
  sow_skipped?: boolean;
  oem_quote_attached?: boolean;
  oem_quotation_received?: boolean;
  customer_po_attached?: boolean;
  customer_po_approved?: boolean;
  po_finance_status?: string | null;
  po_finance_remark?: string | null;
  po_finance_at?: string | null;
  po_terms_status?: string | null;
  po_terms_remark?: string | null;
  po_terms_at?: string | null;
  cloud_blueprint_variant?: string | null;
  product_type?: string | null;
  has_hardware?: boolean;
  has_software?: boolean;
  has_services?: boolean;
  /** Outsourced | Cache Service — copied from lead Service Sourcing Channel. */
  service_sourcing_channel?: string | null;
  cloud_sub_product?: string | null;
  customer_mrr?: number | null;
  customer_arr?: number | null;
  customer_discount_percent?: number | null;
  distributor_discount_percent?: number | null;
  profitability_percent?: number | null;
  distributor_discount_locked?: boolean;
  assessment_type?: string | null;
  migration_credit_phase1?: number | null;
  migration_credit_phase2?: number | null;
  migration_credit_phase3?: number | null;
  contract_attached?: boolean;
  onboarding_done?: boolean;
  onboarding_date?: string | null;
  deal_reg_number?: string | null;
  sales_terms_accepted?: boolean;
  sales_terms_accepted_at?: string | null;
  marketing_event_id?: string | null;
  purchase_model?: "capex" | "opex" | null;
  lease_type?: "finance" | "operating" | null;
  lease_partner?: string | null;
  lease_interest_rate_pct?: number | null;
  lease_tenure_months?: number | null;
  lease_monthly_rental?: number | null;
  custom_fields?: Record<string, unknown> | null;
  version: number;
  created_at?: string | null;
  notes?: string | null;
  won_at?: string | null;
  lost_at?: string | null;
  lost_reason?: string | null;
};

export async function listOpportunities(params?: {
  company_account_id?: string;
}): Promise<Opportunity[]> {
  const rows = await listAllCrmPages<Opportunity>(CRM_OPPORTUNITIES_API, {
    company_account_id: params?.company_account_id,
  });
  if (params?.company_account_id) {
    return rows.filter((row) => row.company_account_id === params.company_account_id);
  }
  return rows;
}

/** Single-page opportunities fetch for directory UIs (server `q` + DB pagination). */
export async function listOpportunitiesPaged(params?: {
  company_account_id?: string;
  q?: string;
  filters?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: Opportunity[]; hasMore: boolean; page: number }> {
  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, params?.pageSize ?? 100));
  const res = await resourceService.list<Opportunity>(CRM_OPPORTUNITIES_API, {
    company_account_id: params?.company_account_id,
    q: params?.q?.trim() || undefined,
    filters: params?.filters || undefined,
    page,
    page_size: pageSize,
  });
  const rows = asArray(res.data);
  return { rows, hasMore: rows.length >= pageSize, page };
}

export async function getOpportunity(id: string): Promise<Opportunity> {
  return unwrap(await resourceService.get<Opportunity>(CRM_OPPORTUNITIES_API, id));
}

export type OpportunityCreateInput = {
  branch_id: string;
  opportunity_name: string;
  pipeline_id: string;
  owner_employee_id: string;
  lead_id?: string | null;
  customer_id?: string | null;
  expected_revenue?: number;
  probability_percent?: number;
  expected_close_date?: string | null;
  current_stage?: string;
};

export async function createOpportunity(body: OpportunityCreateInput): Promise<Opportunity> {
  return unwrap(await resourceService.create<Opportunity>(CRM_OPPORTUNITIES_API, body));
}

export type Pipeline = {
  id: string;
  company_id: string;
  pipeline_code: string;
  pipeline_name: string;
  is_default: boolean;
};

export const CRM_PIPELINES_API = "/crm/pipelines";

export async function listPipelines(): Promise<Pipeline[]> {
  const res = await apiClient<Pipeline[]>(CRM_PIPELINES_API);
  return asArray(res.data);
}

export type OpportunityUpdateInput = {
  version: number;
  opportunity_name?: string;
  current_stage?: string;
  expected_revenue?: number;
  probability_percent?: number;
  expected_close_date?: string | null;
  customer_mrr?: number | null;
  customer_arr?: number | null;
  customer_discount_percent?: number | null;
  distributor_discount_percent?: number | null;
  assessment_type?: string | null;
  migration_credit_phase1?: number | null;
  migration_credit_phase2?: number | null;
  migration_credit_phase3?: number | null;
  marketing_event_id?: string | null;
  purchase_model?: "capex" | "opex" | null;
  lease_type?: "finance" | "operating" | null;
  lease_partner?: string | null;
  lease_interest_rate_pct?: number | null;
  lease_tenure_months?: number | null;
  lease_monthly_rental?: number | null;
};

export async function updateOpportunity(id: string, body: OpportunityUpdateInput): Promise<Opportunity> {
  return unwrap(
    await apiClient<Opportunity>(`${CRM_OPPORTUNITIES_API}/${id}`, { method: "PATCH", body }),
  );
}

export async function deleteOpportunity(id: string): Promise<void> {
  await apiClient(`${CRM_OPPORTUNITIES_API}/${id}`, { method: "DELETE" });
}

export async function getOpportunityBlueprint(id: string): Promise<BlueprintState> {
  return unwrap(await apiClient<BlueprintState>(`${CRM_OPPORTUNITIES_API}/${id}/blueprint`));
}

export async function getNextDealRegNumber(opportunityId: string): Promise<string> {
  const data = await unwrap(
    await apiClient<{ deal_reg_number: string }>(
      `${CRM_OPPORTUNITIES_API}/${opportunityId}/next-deal-reg-number`,
    ),
  );
  return data.deal_reg_number;
}

export type OpportunityTimelineEvent = {
  id: string;
  occurred_at: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  entity_label: string | null;
  title: string;
  summary: string | null;
  action: string | null;
  from_state: string | null;
  to_state: string | null;
  actor_id: string | null;
  actor_name: string | null;
  requested_by_id: string | null;
  requested_by_name: string | null;
  decided_by_id: string | null;
  decided_by_name: string | null;
  assignee_names?: string[];
  decision: string | null;
  team_role: string | null;
  remark: string | null;
  version: number | null;
};

export type OpportunityTimeline = {
  opportunity_id: string;
  opportunity_code: string | null;
  opportunity_name: string | null;
  events: OpportunityTimelineEvent[];
};

export async function getOpportunityTimeline(id: string): Promise<OpportunityTimeline> {
  return unwrap(await apiClient<OpportunityTimeline>(`${CRM_OPPORTUNITIES_API}/${id}/timeline`));
}

// ── Unified deal timeline (lead → OVF → SCM → PO → delivery → project) ──

const CRM_DEAL_TIMELINE_API = "/crm/deal-timeline";

export type DealTimelinePhase =
  | "crm"
  | "ovf"
  | "scm"
  | "delivery"
  | "project"
  | "completed"
  | "lost";

export type DealTimelineListItem = {
  opportunity_id: string;
  opportunity_code: string | null;
  opportunity_name: string | null;
  customer_name: string | null;
  account_name: string | null;
  stage: string | null;
  status: string | null;
  phase: DealTimelinePhase;
  timeline_status: string;
  deal_won: boolean;
  updated_at: string | null;
};

export type DealTimeline = {
  opportunity_id: string;
  opportunity_code: string | null;
  opportunity_name: string | null;
  customer_name: string | null;
  timeline_status: string;
  events: OpportunityTimelineEvent[];
};

export async function listDealTimelines(params?: {
  company_id?: string;
}): Promise<DealTimelineListItem[]> {
  const res = await apiClient<DealTimelineListItem[]>(CRM_DEAL_TIMELINE_API, { query: params });
  return asArray(res.data);
}

export async function getDealTimeline(opportunityId: string): Promise<DealTimeline> {
  return unwrap(
    await apiClient<DealTimeline>(`${CRM_DEAL_TIMELINE_API}/${opportunityId}`),
  );
}


export async function applyOpportunityAction(
  id: string,
  action: string,
  payload: BlueprintActionPayload,
): Promise<{ id: string; blueprint_state: string; locked: boolean; status: string }> {
  return unwrap(
    await apiClient(`${CRM_OPPORTUNITIES_API}/${id}/actions/${action}`, {
      method: "POST",
      body: payload,
    }),
  );
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

export const CRM_QUOTES_API = "/crm/quotes";

export type Quote = {
  id: string;
  company_id: string;
  branch_id: string;
  opportunity_id: string;
  company_account_id: string | null;
  contact_id: string | null;
  subject: string | null;
  project_title?: string | null;
  account_name?: string | null;
  service_type?: string | null;
  owner_name?: string | null;
  entity_name: string | null;
  entity_email: string | null;
  entity_address: string | null;
  entity_gst: string | null;
  entity_contact: string | null;
  amc_warranty?: string | null;
  amc_start_date?: string | null;
  amc_end_date?: string | null;
  warranty?: string | null;
  warranty_end_date?: string | null;
  billing_street?: string | null;
  billing_city?: string | null;
  billing_state?: string | null;
  billing_zip?: string | null;
  billing_country: string | null;
  shipping_street?: string | null;
  shipping_city?: string | null;
  shipping_state?: string | null;
  shipping_zip?: string | null;
  shipping_country: string | null;
  quote_no: string;
  quote_revision: number;
  quote_stage: string;
  approval_status: string;
  locked: boolean;
  valid_until: string | null;
  freight: number;
  grand_total: number;
  avg_margin_pct: number;
  total_margin_amount: number;
  reason_for_discount: string | null;
  terms?: string | null;
  description?: string | null;
  sales_order_id: string | null;
  parent_quote_id?: string | null;
  custom_fields?: Record<string, unknown> | null;
  version: number;
  created_at?: string | null;
  /** When the current version (Vn) was opened; PDF Date uses this over created_at. */
  revision_date?: string | null;
};

export type QuoteFormInput = {
  opportunity_id: string;
  branch_id: string;
  contact_id?: string | null;
  subject?: string | null;
  project_title?: string | null;
  account_name?: string | null;
  service_type?: string | null;
  owner_name?: string | null;
  valid_until?: string | null;
  entity_name?: string | null;
  entity_email?: string | null;
  entity_address?: string | null;
  entity_gst?: string | null;
  entity_contact?: string | null;
  amc_warranty?: string | null;
  amc_start_date?: string | null;
  amc_end_date?: string | null;
  warranty?: string | null;
  warranty_end_date?: string | null;
  billing_street?: string | null;
  billing_city?: string | null;
  billing_state?: string | null;
  billing_zip?: string | null;
  billing_country?: string | null;
  shipping_street?: string | null;
  shipping_city?: string | null;
  shipping_state?: string | null;
  shipping_zip?: string | null;
  shipping_country?: string | null;
  freight?: number;
  terms?: string | null;
  description?: string | null;
  reason_for_discount?: string | null;
  custom_fields?: Record<string, unknown> | null;
};

export type QuoteLine = {
  id: string;
  quote_id: string;
  line_no: number;
  product_id: string | null;
  product_name: string;
  item_code?: string | null;
  hsn_sac: string | null;
  description?: string | null;
  sub_product_category?: string | null;
  line_type: string;
  qty: number;
  unit_cost: number;
  unit_sell: number;
  margin_pct: number;
  margin_amount: number;
  gst_pct: number;
  gst_amount: number;
  line_total: number;
  source_line_id?: string | null;
  version: number;
};

export type QuoteLineFormInput = {
  product_id?: string | null;
  product_name: string;
  item_code?: string | null;
  hsn_sac?: string | null;
  description?: string | null;
  sub_product_category?: string | null;
  line_type?: string;
  qty?: number;
  unit_cost?: number;
  unit_sell?: number;
  margin_pct?: number;
  gst_pct?: number;
};

export type QuoteMarginSummary = {
  quote_id: string;
  avg_margin_pct: number;
  total_margin_amount: number;
  total_sell_amount: number;
  required_threshold_pct: number;
  requires_management_approval: boolean;
  line_types_present: string[];
};

export async function listQuotes(params?: {
  opportunity_id?: string;
  company_account_id?: string;
}): Promise<Quote[]> {
  const rows = await listAllCrmPages<Quote>(CRM_QUOTES_API, {
    opportunity_id: params?.opportunity_id,
    company_account_id: params?.company_account_id,
  });
  if (params?.company_account_id) {
    return rows.filter((row) => row.company_account_id === params.company_account_id);
  }
  if (params?.opportunity_id) {
    return rows.filter((row) => row.opportunity_id === params.opportunity_id);
  }
  return rows;
}

export async function getQuote(id: string): Promise<Quote> {
  return unwrap(await resourceService.get<Quote>(CRM_QUOTES_API, id));
}

export async function peekNextQuoteNumber(opportunityId?: string): Promise<string> {
  const res = await apiClient<{ quote_no: string }>(`${CRM_QUOTES_API}/next-quote-number`, {
    query: opportunityId ? { opportunity_id: opportunityId } : undefined,
  });
  return unwrap(res).quote_no;
}

export async function createQuote(body: QuoteFormInput): Promise<Quote> {
  return unwrap(await resourceService.create<Quote>(CRM_QUOTES_API, body));
}

export async function updateQuote(id: string, body: Partial<QuoteFormInput>): Promise<Quote> {
  return unwrap(await resourceService.update<Quote>(CRM_QUOTES_API, id, body));
}

export async function deleteQuote(id: string): Promise<void> {
  await apiClient(`${CRM_QUOTES_API}/${id}`, { method: "DELETE" });
}

export async function listQuoteLines(quoteId: string): Promise<QuoteLine[]> {
  const res = await apiClient<QuoteLine[]>(`${CRM_QUOTES_API}/${quoteId}/lines`);
  return asArray(res.data);
}

export async function addQuoteLine(quoteId: string, body: QuoteLineFormInput): Promise<QuoteLine> {
  return unwrap(
    await apiClient<QuoteLine>(`${CRM_QUOTES_API}/${quoteId}/lines`, { method: "POST", body }),
  );
}

export async function updateQuoteLine(
  lineId: string,
  body: Partial<QuoteLineFormInput>,
): Promise<QuoteLine> {
  return unwrap(
    await apiClient<QuoteLine>(`${CRM_QUOTES_API}/lines/${lineId}`, { method: "PATCH", body }),
  );
}

export async function deleteQuoteLine(lineId: string): Promise<void> {
  await apiClient(`${CRM_QUOTES_API}/lines/${lineId}`, { method: "DELETE" });
}

export async function getQuoteMargin(quoteId: string): Promise<QuoteMarginSummary> {
  return unwrap(await apiClient<QuoteMarginSummary>(`${CRM_QUOTES_API}/${quoteId}/margin`));
}

export type QuoteRevisionRow = {
  revision_no: number;
  avg_margin_pct: number;
  grand_total: number;
  total_margin_amount: number;
  negotiation_pct: number;
  is_current: boolean;
  snapshotted_at?: string | null;
  remark?: string | null;
  has_print_payload?: boolean;
  is_rejected?: boolean;
};

export type QuoteRevisionPrintPayload = {
  revision_no: number;
  is_current: boolean;
  quote: Quote;
  lines: QuoteLine[];
};

export async function listQuoteRevisions(quoteId: string): Promise<QuoteRevisionRow[]> {
  const res = await apiClient<QuoteRevisionRow[]>(`${CRM_QUOTES_API}/${quoteId}/revisions`);
  return asArray(res.data);
}

export async function getQuoteRevisionPrintPayload(
  quoteId: string,
  revisionNo: number,
): Promise<QuoteRevisionPrintPayload> {
  return unwrap(
    await apiClient<QuoteRevisionPrintPayload>(
      `${CRM_QUOTES_API}/${quoteId}/revisions/${revisionNo}/print-payload`,
    ),
  );
}

/** Remove unapproved current revision and restore the prior approved version. */
export async function discardQuoteCurrentRevision(quoteId: string): Promise<Quote> {
  return unwrap(
    await apiClient<Quote>(`${CRM_QUOTES_API}/${quoteId}/revisions/current/discard`, {
      method: "POST",
    }),
  );
}

export async function getQuoteBlueprint(quoteId: string): Promise<BlueprintState> {
  return unwrap(await apiClient<BlueprintState>(`${CRM_QUOTES_API}/${quoteId}/blueprint`));
}

export async function sendQuoteForApproval(
  quoteId: string,
  body: {
    team_role?: string;
    assigned_user_id: string;
    assigned_user_ids?: string[];
    remarks?: string | null;
    quotation_pdf_base64?: string | null;
    quotation_pdf_filename?: string | null;
  },
): Promise<Quote> {
  return unwrap(
    await apiClient<Quote>(`${CRM_QUOTES_API}/${quoteId}/send-for-approval`, {
      method: "POST",
      body,
    }),
  );
}

export async function approveQuoteInternally(
  quoteId: string,
  body: { remark?: string | null },
): Promise<Quote> {
  return unwrap(
    await apiClient<Quote>(`${CRM_QUOTES_API}/${quoteId}/approve-internally`, {
      method: "POST",
      body,
    }),
  );
}

export async function applyQuoteAction(
  quoteId: string,
  action: string,
  payload: BlueprintActionPayload,
): Promise<Quote> {
  return unwrap(
    await apiClient<Quote>(`${CRM_QUOTES_API}/${quoteId}/actions/${action}`, {
      method: "POST",
      body: payload,
    }),
  );
}

// ---------------------------------------------------------------------------
// OVF (Order Value Form)
// ---------------------------------------------------------------------------

export const CRM_OVF_API = "/crm/ovf";

export type OvfDistributorMarginRow = {
  name: string;
  margin_pct?: number | null;
  margin_amount?: number | null;
  notes?: string | null;
};

export type Ovf = {
  id: string;
  company_id: string;
  branch_id: string;
  ovf_no: string;
  quote_id: string;
  opportunity_id: string;
  company_account_id: string | null;
  po_number: string | null;
  po_date: string | null;
  delivery_period: string | null;
  customer_name: string | null;
  quote_name: string | null;
  billing_address: string | null;
  billing_state: string | null;
  billing_country: string | null;
  owner_name: string | null;
  billing_contact_person: string | null;
  shipping_address: string | null;
  shipping_state: string | null;
  shipping_country: string | null;
  shipping_contact_person: string | null;
  account_name: string | null;
  technology_segment: string | null;
  sub_technology_segment: string | null;
  installation_details: string | null;
  approval_status: string;
  blueprint_state: string;
  locked: boolean;
  shared_to_scm: boolean;
  scm_rejected_at?: string | null;
  scm_rejected_by?: string | null;
  scm_reject_reason?: string | null;
  cloned_from_ovf_id?: string | null;
  deal_won: boolean;
  deal_won_amount: number | null;
  vendor_payment_days: number;
  customer_payment_days: number;
  finance_cost_pct: number;
  additional_charges: number;
  freight: number;
  total_margin_pct: number;
  total_margin_amount: number;
  invoice_channel: "portal" | "physical" | "mixed" | null;
  invoice_submitted_portal: boolean;
  invoice_submitted_at: string | null;
  invoice_reference: string | null;
  payment_due_date: string | null;
  payment_received_date: string | null;
  payment_delay_reason: string | null;
  margin_at_approval_amount?: number | null;
  margin_at_approval_pct?: number | null;
  execution_expense_total?: number;
  overdue_finance_cost?: number;
  holding_cost?: number;
  early_payment_discount_pct?: number;
  live_margin_amount?: number | null;
  live_margin_pct?: number | null;
  live_margin_as_of?: string | null;
  full_payment_received?: boolean;
  closed_at?: string | null;
  delivery_weeks_min?: number | null;
  delivery_weeks_max?: number | null;
  expected_delivery_date?: string | null;
  actual_delivery_date?: string | null;
  delivery_date_history?: Array<{
    from: string | null;
    to: string;
    reason: string;
    changed_at: string;
  }> | null;
  negotiated_by?: string | null;
  negotiation_remark?: string | null;
  original_vendor_total?: number | null;
  freight_medium?: string | null;
  freight_weight_kg?: number | null;
  freight_insurance?: boolean;
  distributor_margins?: OvfDistributorMarginRow[];
  so_number?: string | null;
  edd_warehouse?: string | null;
  edd_customer?: string | null;
  payment_delay_days?: number | null;
  /** One row per customer PO + ship-to (1:1) under this OVF. */
  customer_pos?: OvfCustomerPo[];
  custom_fields?: Record<string, unknown> | null;
  version: number;
  created_at?: string | null;
  updated_at?: string | null;
};

export type OvfCustomerPo = {
  id: string;
  ovf_id: string;
  seq: number;
  po_number: string | null;
  po_date: string | null;
  shipping_address: string | null;
  shipping_state: string | null;
  shipping_country: string | null;
  shipping_contact_person: string | null;
  notes?: string | null;
  needs_review?: boolean;
  freight_amount?: number | null;
  freight_medium?: string | null;
  freight_weight_kg?: number | null;
  freight_insurance?: boolean;
  freight_requested_at?: string | null;
  freight_provided_at?: string | null;
  version?: number;
};

export type OvfCustomerPoInput = {
  id?: string | null;
  po_number?: string | null;
  po_date?: string | null;
  shipping_address?: string | null;
  shipping_state?: string | null;
  shipping_country?: string | null;
  shipping_contact_person?: string | null;
  notes?: string | null;
};

/**
 * HSN lines ship physically with the invoice; SAC lines are submitted on the
 * customer portal. Drives the AR follow-up on the OVF.
 */
export type OvfInvoiceStatus = {
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  invoice_channel: "portal" | "physical" | "mixed" | null;
  portal_submission_required: boolean;
  physical_delivery_invoice: boolean;
  hsn_line_count: number;
  sac_line_count: number;
  invoice_submitted_portal: boolean;
  invoice_submitted_at: string | null;
  invoice_reference: string | null;
  payment_due_date: string | null;
  payment_received_date: string | null;
  payment_delay_reason: string | null;
  payment_delay_days: number;
  payment_status:
  | "not_invoiced"
  | "awaiting_payment"
  | "overdue"
  | "received"
  | "delayed";
};

/** Supply-chain negotiation savings - Management / SCM only, never Sales. */
export type OvfScmSavings = {
  ovf_id: string;
  ovf_no: string;
  scm_savings_amount: number;
  scm_negotiated_vendor_total: number | null;
};

export type OvfFormInput = {
  quote_id: string;
  branch_id: string;
  customer_pos?: OvfCustomerPoInput[];
  po_number?: string | null;
  delivery_period?: string | null;
  customer_name?: string | null;
  quote_name?: string | null;
  billing_address?: string | null;
  billing_state?: string | null;
  billing_country?: string | null;
  owner_name?: string | null;
  billing_contact_person?: string | null;
  shipping_address?: string | null;
  shipping_state?: string | null;
  shipping_country?: string | null;
  shipping_contact_person?: string | null;
  account_name?: string | null;
  technology_segment?: string | null;
  sub_technology_segment?: string | null;
  installation_details?: string | null;
  vendor_payment_days?: number;
  customer_payment_days?: number;
  additional_charges?: number;
  freight?: number;
  total_margin_amount?: number;
  total_margin_pct?: number;
  finance_cost_pct?: number;
  approval_status?: string;
  delivery_weeks_min?: number | null;
  delivery_weeks_max?: number | null;
  negotiated_by?: string | null;
  negotiation_remark?: string | null;
  early_payment_discount_pct?: number | null;
  custom_fields?: Record<string, unknown> | null;
  distributor_margins?: OvfDistributorMarginRow[];
  so_number?: string | null;
  edd_warehouse?: string | null;
  edd_customer?: string | null;
  invoice_submitted_at?: string | null;
  full_payment_received?: boolean;
  payment_delay_days?: number | null;
};

export type OvfLine = {
  id: string;
  ovf_id: string;
  side: string;
  line_no: number;
  product_name: string;
  item_code?: string | null;
  description?: string | null;
  distributor_name?: string | null;
  contact_person?: string | null;
  contact_number?: string | null;
  qty: number;
  unit_price: number;
  gst_pct?: number | null;
  line_total: number;
  source_line_id?: string | null;
  customer_po_id?: string | null;
  version: number;
};

export type OvfLineFormInput = {
  side?: string;
  source_line_id?: string | null;
  customer_po_id?: string | null;
  product_name: string;
  item_code?: string | null;
  description?: string | null;
  distributor_name?: string | null;
  contact_person?: string | null;
  contact_number?: string | null;
  qty?: number;
  unit_price?: number;
  gst_pct?: number | null;
  line_total?: number | null;
};

export async function listOvfs(params?: {
  opportunity_id?: string;
  company_account_id?: string;
}): Promise<Ovf[]> {
  const rows = await listAllCrmPages<Ovf>(CRM_OVF_API, {
    opportunity_id: params?.opportunity_id,
    company_account_id: params?.company_account_id,
  });
  let out = rows;
  if (params?.company_account_id) {
    out = out.filter((row) => row.company_account_id === params.company_account_id);
  }
  if (params?.opportunity_id) {
    out = out.filter((row) => row.opportunity_id === params.opportunity_id);
  }
  return out;
}

export async function getOvf(id: string): Promise<Ovf> {
  return unwrap(await resourceService.get<Ovf>(CRM_OVF_API, id));
}

export async function getOvfInvoiceStatus(id: string): Promise<OvfInvoiceStatus> {
  return unwrap(await apiClient<OvfInvoiceStatus>(`${CRM_OVF_API}/${id}/invoice-status`));
}

export async function recordOvfInvoiceSubmission(
  id: string,
  body: {
    invoice_reference?: string | null;
    submitted_on_portal?: boolean;
    payment_due_date?: string | null;
  },
): Promise<OvfInvoiceStatus> {
  return unwrap(
    await apiClient<OvfInvoiceStatus>(`${CRM_OVF_API}/${id}/invoice-submission`, {
      method: "POST",
      body,
    }),
  );
}

export async function updateOvfPayment(
  id: string,
  body: {
    payment_received_date?: string | null;
    payment_due_date?: string | null;
    payment_delay_reason?: string | null;
  },
): Promise<OvfInvoiceStatus> {
  return unwrap(
    await apiClient<OvfInvoiceStatus>(`${CRM_OVF_API}/${id}/payment`, {
      method: "PATCH",
      body,
    }),
  );
}

/** Throws for Sales users - savings belong to the supply-chain incentive pool. */
export async function getOvfScmSavings(id: string): Promise<OvfScmSavings> {
  return unwrap(await apiClient<OvfScmSavings>(`${CRM_OVF_API}/${id}/scm-savings`));
}

export async function createOvf(body: OvfFormInput): Promise<Ovf> {
  return unwrap(await resourceService.create<Ovf>(CRM_OVF_API, body));
}

export async function updateOvf(id: string, body: Partial<OvfFormInput>): Promise<Ovf> {
  return unwrap(await resourceService.update<Ovf>(CRM_OVF_API, id, body));
}

export async function deleteOvf(id: string): Promise<void> {
  await apiClient(`${CRM_OVF_API}/${id}`, { method: "DELETE" });
}

export async function listOvfCustomerPos(ovfId: string): Promise<OvfCustomerPo[]> {
  const res = await apiClient<OvfCustomerPo[]>(`${CRM_OVF_API}/${ovfId}/customer-pos`);
  return asArray(res.data);
}

export async function saveOvfCustomerPos(
  ovfId: string,
  customerPos: OvfCustomerPoInput[],
): Promise<OvfCustomerPo[]> {
  const res = await apiClient<OvfCustomerPo[]>(`${CRM_OVF_API}/${ovfId}/customer-pos`, {
    method: "PUT",
    body: { customer_pos: customerPos },
  });
  return asArray(res.data);
}

export async function listOvfLines(ovfId: string): Promise<OvfLine[]> {
  const res = await apiClient<OvfLine[]>(`${CRM_OVF_API}/${ovfId}/lines`);
  return asArray(res.data);
}

export async function addOvfLine(ovfId: string, body: OvfLineFormInput): Promise<OvfLine> {
  return unwrap(
    await apiClient<OvfLine>(`${CRM_OVF_API}/${ovfId}/lines`, { method: "POST", body }),
  );
}

export async function updateOvfLine(lineId: string, body: OvfLineFormInput): Promise<OvfLine> {
  return unwrap(
    await apiClient<OvfLine>(`${CRM_OVF_API}/lines/${lineId}`, { method: "PATCH", body }),
  );
}

export async function getOvfBlueprint(id: string): Promise<BlueprintState> {
  return unwrap(await apiClient<BlueprintState>(`${CRM_OVF_API}/${id}/blueprint`));
}

export async function sendOvfForApproval(
  id: string,
  body: {
    team_role?: string;
    remarks?: string | null;
    assigned_user_id?: string;
    assigned_user_ids?: string[];
    ovf_pdf_base64?: string | null;
    ovf_pdf_filename?: string | null;
  },
): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${id}/send-for-approval`, { method: "POST", body }),
  );
}

export async function shareOvfToScm(id: string): Promise<Ovf> {
  return unwrap(await apiClient<Ovf>(`${CRM_OVF_API}/${id}/share-to-scm`, { method: "POST", body: {} }));
}

export async function cloneOvf(id: string): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${id}/clone`, { method: "POST", body: {} }),
  );
}

export async function markOvfDealWon(id: string, dealWonAmount: number): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${id}/deal-won`, {
      method: "POST",
      body: { deal_won_amount: dealWonAmount },
    }),
  );
}

export async function applyOvfAction(
  id: string,
  action: string,
  payload: BlueprintActionPayload,
): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${id}/actions/${action}`, { method: "POST", body: payload }),
  );
}

// ---------------------------------------------------------------------------
// My Jobs
// ---------------------------------------------------------------------------

export const CRM_MY_JOBS_API = "/crm/my-jobs";

export type CrmApprovalUser = {
  id: string;
  display_name: string;
  email: string;
};

export async function listCrmApprovalUsers(): Promise<CrmApprovalUser[]> {
  const res = await apiClient<CrmApprovalUser[]>(`${CRM_MY_JOBS_API}/approval-users`);
  return asArray(res.data);
}

export type CrmApprovalInboxItem = {
  id: string;
  event_type: string;
  status: string;
  created_at: string | null;
  read_at?: string | null;
  payload_json: Record<string, unknown> | null;
};

export async function listCrmApprovalInbox(): Promise<CrmApprovalInboxItem[]> {
  const res = await apiClient<CrmApprovalInboxItem[]>(`${CRM_MY_JOBS_API}/inbox`);
  return asArray(res.data);
}

export type ApprovalTask = {
  id: string;
  task_code: string;
  title: string;
  entity_type: string;
  entity_id: string;
  team_role: string;
  assigned_role: string | null;
  assigned_user_id: string | null;
  status: string;
  requested_by: string | null;
  remarks: string | null;
  decision_remark: string | null;
  decided_at: string | null;
  decided_by: string | null;
  priority: string;
  due_at: string | null;
  notification_sent: boolean;
  action: string | null;
  /** Child scope under entity_id (OVF customer PO for per-ship-to freight). */
  sub_entity_id?: string | null;
  company_id: string;
  branch_id: string;
  response_due_at?: string | null;
  responded_at?: string | null;
  response?: "can_submit" | "cannot_submit" | null;
  response_reason?: string | null;
  escalated_at?: string | null;
  escalation_level?: number;
  created_at?: string | null;
  /** Display name of the user who raised the job. */
  requested_by_name?: string | null;
  /** Human label for the linked lead / quote / opportunity / OVF. */
  entity_label?: string | null;
  /** Short “what this job is for” line (action + entity). */
  purpose?: string | null;
  action_label?: string | null;
};

export async function listMyJobs(params?: {
  team_role?: string;
  status?: string;
  mine?: boolean;
  entity_type?: string;
  entity_id?: string;
}): Promise<ApprovalTask[]> {
  const res = await resourceService.list<ApprovalTask>(CRM_MY_JOBS_API, {
    page_size: 200,
    ...params,
  });
  return asArray(res.data);
}

export async function decideMyJob(
  id: string,
  decision: "approved" | "rejected",
  remark?: string,
  extras?: {
    freight?: number;
    freight_medium?: string;
    freight_weight_kg?: number;
    freight_insurance?: boolean;
    supporting_items?: Array<{
      line_id?: string;
      product_name: string;
      qty: number;
      unit_price: number;
      distributor_name?: string | null;
      description?: string | null;
    }>;
    service_plan?: {
      rate_contract_id: string;
      projected_visits: number;
      consumables_amount?: number;
      description?: string | null;
    };
    file_name?: string;
    content_base64?: string;
    content_type?: string;
    files?: AttachmentUploadItem[];
  },
): Promise<ApprovalTask> {
  return unwrap(
    await apiClient<ApprovalTask>(`${CRM_MY_JOBS_API}/${id}/decide`, {
      method: "POST",
      body: { decision, remark, ...extras },
    }),
  );
}

export type ApprovalStepOwnerUser = {
  user_id: string;
  display_name: string;
  email: string;
};

export type ApprovalStepOwnersGroup = {
  step_key: string;
  label: string;
  team_role: string;
  owners: ApprovalStepOwnerUser[];
};

export async function listApprovalStepOwners(): Promise<ApprovalStepOwnersGroup[]> {
  const res = await apiClient<ApprovalStepOwnersGroup[]>("/crm/approval-step-owners");
  return asArray(res.data);
}

export type ApprovalStepOwnerCandidate = {
  id: string;
  display_name: string;
  email: string;
};

/** Active org users selectable as default My Jobs step owners. */
export async function listApprovalStepOwnerCandidates(): Promise<ApprovalStepOwnerCandidate[]> {
  const res = await apiClient<ApprovalStepOwnerCandidate[]>("/crm/approval-step-owners/candidates");
  return asArray(res.data);
}

export async function replaceApprovalStepOwners(
  stepKey: string,
  userIds: string[],
): Promise<ApprovalStepOwnersGroup> {
  return unwrap(
    await apiClient<ApprovalStepOwnersGroup>(`/crm/approval-step-owners/${stepKey}`, {
      method: "PUT",
      body: { user_ids: userIds },
    }),
  );
}

export type CrmTeamGroupMember = {
  id: string;
  group_id: string;
  user_id: string;
  employee_id?: string | null;
  role: string;
};

export type CrmTeamGroup = {
  id: string;
  code: string;
  name: string;
  lead_user_id?: string | null;
  is_active: boolean;
  members: CrmTeamGroupMember[];
};

export async function listCrmTeamGroups(): Promise<CrmTeamGroup[]> {
  const res = await apiClient<CrmTeamGroup[]>("/crm/team-groups");
  return asArray(res.data);
}

export async function ensureCrmTeamGroups(): Promise<CrmTeamGroup[]> {
  return unwrap(
    await apiClient<CrmTeamGroup[]>("/crm/team-groups/ensure-defaults", { method: "POST" }),
  );
}

export async function addCrmTeamGroupMember(
  groupId: string,
  body: { user_id: string; employee_id?: string | null; role?: string },
): Promise<CrmTeamGroupMember> {
  return unwrap(
    await apiClient<CrmTeamGroupMember>(`/crm/team-groups/${groupId}/members`, {
      method: "POST",
      body,
    }),
  );
}

export async function removeCrmTeamGroupMember(groupId: string, memberId: string): Promise<void> {
  await apiClient(`/crm/team-groups/${groupId}/members/${memberId}`, { method: "DELETE" });
}

export type OvfFreightRequestInput = {
  medium?: "air" | "road" | "sea" | "courier" | null;
  weight_kg?: number | null;
  insurance?: boolean | null;
  remarks?: string | null;
  /** Limit to these customer POs / ship-tos (default: every PO without a pending request). */
  customer_po_ids?: string[] | null;
};

export async function requestOvfFreight(ovfId: string, body: OvfFreightRequestInput = {}): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${ovfId}/request-freight`, {
      method: "POST",
      body,
    }),
  );
}

export type OvfSupportingItemsRequestInput = {
  remarks?: string | null;
};

export async function requestOvfSupportingItems(
  ovfId: string,
  body: OvfSupportingItemsRequestInput = {},
): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${ovfId}/request-supporting-items`, {
      method: "POST",
      body,
    }),
  );
}

export async function requestOvfSupportingItemPrices(
  ovfId: string,
  body: OvfSupportingItemsRequestInput = {},
): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${ovfId}/request-supporting-item-prices`, {
      method: "POST",
      body,
    }),
  );
}

export type OvfServiceVisitsRequestInput = {
  remarks?: string | null;
};

export async function requestOvfServiceVisits(
  ovfId: string,
  body: OvfServiceVisitsRequestInput = {},
): Promise<Ovf> {
  return unwrap(
    await apiClient<Ovf>(`${CRM_OVF_API}/${ovfId}/request-service-visits`, {
      method: "POST",
      body,
    }),
  );
}

/** Build the detail-page href for a My Jobs task's underlying entity. */
export function myJobEntityHref(entityType: string, entityId: string): string {
  switch (entityType) {
    case "lead":
      return `/crm/leads/${entityId}`;
    case "opportunity":
      return `/crm/opportunities/${entityId}`;
    case "quote":
      return `/crm/quotes/${entityId}`;
    case "ovf":
      return `/crm/ovf/${entityId}`;
    default:
      return "/crm/job-workspace";
  }
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

export const CRM_ATTACHMENTS_API = "/crm/attachments";

export type Attachment = {
  id: string;
  entity_type: string;
  entity_id: string;
  file_name: string;
  file_path: string;
  content_type: string | null;
  size: number | null;
  category: string;
  source?: "upload" | "link" | "google_drive" | "onedrive" | "dropbox" | "box";
  uploaded_by: string | null;
  company_id: string;
  branch_id: string;
  created_at?: string | null;
};

export type AttachmentFormInput = {
  entity_type: string;
  entity_id: string;
  branch_id: string;
  company_id?: string | null;
  file_name: string;
  category?: string;
  source?: "upload" | "link" | "google_drive" | "onedrive" | "dropbox" | "box";
  file_path?: string | null;
  content_base64?: string | null;
  content_type?: string | null;
};

export async function listAttachments(
  entityType?: string,
  entityId?: string,
  category?: string,
): Promise<Attachment[]> {
  return listAllCrmPages<Attachment>(CRM_ATTACHMENTS_API, {
    entity_type: entityType,
    entity_id: entityId,
    category,
  });
}

export async function listAttachmentsByCategory(category: string): Promise<Attachment[]> {
  return listAttachments(undefined, undefined, category);
}

export async function createAttachment(body: AttachmentFormInput): Promise<Attachment> {
  return unwrap(await resourceService.create<Attachment>(CRM_ATTACHMENTS_API, body));
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  await unwrap(await resourceService.delete(CRM_ATTACHMENTS_API, attachmentId));
}

/** Fetch attachment bytes as base64 (for re-extract / copy flows). */
export async function fetchAttachmentContentBase64(
  attachmentId: string,
): Promise<{ content_base64: string; content_type: string; file_name?: string }> {
  const token = getAccessToken();
  const response = await fetch(`${env.apiUrl}${CRM_ATTACHMENTS_API}/${attachmentId}/content`, {
    headers: {
      Accept: "*/*",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Failed to read attachment (${response.status})`);
  }
  const blob = await response.blob();
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return {
    content_base64: btoa(binary),
    content_type: blob.type || "application/octet-stream",
  };
}

/** Open an attachment in the in-app preview dialog (download stays a separate action). */
export async function openAttachmentInNewTab(
  attachment: Attachment | string,
  options?: { fileName?: string },
): Promise<void> {
  const { requestAttachmentPreview } = await import("@/lib/crm/attachment-preview");

  if (typeof attachment !== "string") {
    const handled = requestAttachmentPreview({
      fileName: options?.fileName || attachment.file_name || "document",
      attachmentId: attachment.id,
      attachment,
    });
    if (handled) return;

    const source = attachment.source ?? "upload";
    const path = attachment.file_path?.trim() ?? "";
    if (source !== "upload" || /^https?:\/\//i.test(path)) {
      window.open(path, "_blank", "noopener,noreferrer");
      return;
    }
  } else {
    const handled = requestAttachmentPreview({
      fileName: options?.fileName || "document",
      attachmentId: attachment,
    });
    if (handled) return;
  }

  const attachmentId = typeof attachment === "string" ? attachment : attachment.id;
  const knownName =
    options?.fileName ||
    (typeof attachment === "string" ? "download" : attachment.file_name || "download");
  const token = getAccessToken();
  const response = await fetch(`${env.apiUrl}${CRM_ATTACHMENTS_API}/${attachmentId}/content`, {
    headers: {
      Accept: "*/*",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Failed to open attachment (${response.status})`);
  }
  const blob = await response.blob();
  // Fallback when preview host is not mounted: still prefer inline open over silent download.
  if (isInlineSafeAttachment(knownName, blob.type)) {
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener,noreferrer");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }
  // Last resort — keep download available but do not auto-trigger for unsafe types
  // without a preview shell (host should normally handle this).
  triggerBlobDownload(blob, knownName);
}

/** Preview a local File (e.g. Outlook export before upload) in the attachment dialog. */
export async function openLocalFilePreview(file: File): Promise<void> {
  const { requestAttachmentPreview } = await import("@/lib/crm/attachment-preview");
  const handled = requestAttachmentPreview({
    fileName: file.name || "document",
    mimeType: file.type || undefined,
    blob: file,
  });
  if (handled) return;
  const url = URL.createObjectURL(file);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Download attachment bytes with the original file name. */
export async function downloadAttachment(
  attachmentId: string,
  fileName: string,
  attachment?: Pick<Attachment, "source" | "file_path">,
): Promise<void> {
  if (attachment) {
    const source = attachment.source ?? "upload";
    const path = attachment.file_path?.trim() ?? "";
    if (source !== "upload" || /^https?:\/\//i.test(path)) {
      const a = document.createElement("a");
      a.href = path;
      a.download = fileName;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.click();
      return;
    }
  }

  const token = getAccessToken();
  const response = await fetch(`${env.apiUrl}${CRM_ATTACHMENTS_API}/${attachmentId}/content`, {
    headers: {
      Accept: "*/*",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Failed to download attachment (${response.status})`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName || "download";
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Meetings
// ---------------------------------------------------------------------------

const CRM_MEETINGS_API = "/crm/meetings";

export type CrmMeeting = {
  id: string;
  meeting_code: string;
  title: string;
  meeting_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  all_day?: boolean;
  location?: string | null;
  meeting_mode?: string | null;
  related_to?: string | null;
  repeat_rule?: string | null;
  participants_reminder?: string | null;
  reminder_primary?: string | null;
  reminder_secondary?: string | null;
  lead_id?: string | null;
  opportunity_id?: string | null;
  customer_id?: string | null;
  company_account_id?: string | null;
  oem_id?: string | null;
  organizer_employee_id: string;
  tagged_employee_id?: string | null;
  participants_text?: string | null;
  notes?: string | null;
  outcome?: string | null;
  status: string;
  company_id: string;
  branch_id: string;
  version: number;
};

export type MeetingFormInput = {
  branch_id: string;
  title: string;
  meeting_date: string;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  all_day?: boolean;
  location?: string | null;
  meeting_mode?: string | null;
  related_to?: string | null;
  repeat_rule?: string | null;
  participants_reminder?: string | null;
  reminder_primary?: string | null;
  reminder_secondary?: string | null;
  lead_id?: string | null;
  opportunity_id?: string | null;
  company_account_id?: string | null;
  oem_id?: string | null;
  organizer_employee_id: string;
  tagged_employee_id?: string | null;
  participants_text?: string | null;
  notes?: string | null;
  outcome?: string | null;
};

export async function listMeetings(companyAccountId?: string): Promise<CrmMeeting[]> {
  return listAllCrmPages<CrmMeeting>(CRM_MEETINGS_API, {
    company_account_id: companyAccountId,
  });
}

export async function createMeeting(body: MeetingFormInput): Promise<CrmMeeting> {
  return unwrap(await resourceService.create<CrmMeeting>(CRM_MEETINGS_API, body));
}

// ---------------------------------------------------------------------------
// Follow-ups
// ---------------------------------------------------------------------------

const CRM_FOLLOWUPS_API = "/crm/followups";

export type CrmFollowup = {
  id: string;
  followup_code: string;
  lead_id?: string | null;
  opportunity_id?: string | null;
  company_account_id?: string | null;
  customer_name?: string | null;
  owner_employee_id: string;
  followup_at: string;
  followup_type: string;
  notes?: string | null;
  outcome?: string | null;
  status: string;
  related_task_id?: string | null;
  company_id: string;
  branch_id: string;
  version: number;
};

export type FollowupFormInput = {
  branch_id: string;
  owner_employee_id: string;
  followup_at: string;
  followup_type?: string;
  company_account_id?: string | null;
  customer_name?: string | null;
  notes?: string | null;
  lead_id?: string | null;
  opportunity_id?: string | null;
};

export async function listFollowups(companyAccountId?: string): Promise<CrmFollowup[]> {
  return listAllCrmPages<CrmFollowup>(CRM_FOLLOWUPS_API, {
    company_account_id: companyAccountId,
  });
}

export async function createFollowup(body: FollowupFormInput): Promise<CrmFollowup> {
  return unwrap(await resourceService.create<CrmFollowup>(CRM_FOLLOWUPS_API, body));
}

// ---------------------------------------------------------------------------
// Tasks (internal team assignment)
// ---------------------------------------------------------------------------

const CRM_TASKS_API = "/crm/tasks";

export type CrmTask = {
  id: string;
  task_code: string;
  title: string;
  description?: string | null;
  lead_id?: string | null;
  opportunity_id?: string | null;
  customer_id?: string | null;
  owner_employee_id: string;
  assigned_to_employee_id?: string | null;
  account_name?: string | null;
  opportunity_name?: string | null;
  due_at?: string | null;
  reminder_date?: string | null;
  reminder_time?: string | null;
  email?: string | null;
  repeat_rule?: string | null;
  priority: string;
  status: string;
  completed_at?: string | null;
  company_id: string;
  branch_id: string;
  version: number;
};

export type TaskFormInput = {
  branch_id: string;
  title: string;
  owner_employee_id: string;
  assigned_to_employee_id?: string | null;
  due_at?: string | null;
  priority?: "highest" | "high" | "medium" | "low";
  opportunity_id?: string | null;
  customer_id?: string | null;
  account_name?: string | null;
  opportunity_name?: string | null;
  reminder_date?: string | null;
  reminder_time?: string | null;
  email?: string | null;
  repeat_rule?: string | null;
  description?: string | null;
};

export async function listTasks(params?: {
  opportunity_id?: string;
}): Promise<CrmTask[]> {
  return listAllCrmPages<CrmTask>(CRM_TASKS_API, {
    opportunity_id: params?.opportunity_id,
  });
}

export async function createTask(body: TaskFormInput): Promise<CrmTask> {
  return unwrap(await resourceService.create<CrmTask>(CRM_TASKS_API, body));
}

// ---------------------------------------------------------------------------
// Lookups shared by sales CRM forms
// ---------------------------------------------------------------------------

export type Option = { id: string; label: string; email?: string; userId?: string };

export async function listLeadSourceOptions(companyId?: string | null): Promise<Option[]> {
  const res = await resourceService.list("/crm/lead-sources", {
    page_size: 200,
    ...(companyId ? { company_id: companyId } : {}),
  });
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  const options = rows.map((r) => ({
    id: String(r.id),
    label: String(r.source_name ?? r.source_code ?? r.id),
    code: String(r.source_code ?? r.source_name ?? r.id),
  }));
  // Unscoped admin lists can return one row per org company — keep unique source codes.
  const seen = new Set<string>();
  return options.filter((opt) => {
    const key = opt.code.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({ id, label }) => ({ id, label }));
}

/** Marketing campaigns with TYPE = Event (for Source / Lead Source = Event). */
export async function listMarketingEventOptions(): Promise<Option[]> {
  const res = await resourceService.list("/crm/lookups/marketing-events");
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label ?? r.code ?? r.id),
  }));
}

export async function listPipelineOptions(): Promise<Option[]> {
  const res = await resourceService.list("/crm/pipelines");
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.pipeline_name ?? r.pipeline_code ?? r.id),
  }));
}

/**
 * Branches the signed-in user can access for their active company.
 * Uses `/auth/context/branches` so CRM sales users do not need
 * `organization.branch:read` (that permission is for Org Setup only).
 */
export async function listBranchOptions(): Promise<Option[]> {
  const stored = getStoredOrgContext();
  let companyId = stored?.companyId ?? null;
  if (!companyId) {
    const ctx = await contextService.getContext();
    companyId = ctx.data?.company_id ?? null;
  }
  if (!companyId) {
    const companies = await contextService.listCompanies();
    const first = asArray(companies.data)[0];
    companyId = first?.id ? String(first.id) : null;
  }
  if (!companyId) return [];

  const res = await contextService.listBranches(companyId);
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.branch_name ?? r.name ?? r.id),
  }));
}

export async function listEmployeeOptions(): Promise<Option[]> {
  const res = await resourceService.list("/employees");
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  return rows.map((r) => ({
    id: String(r.id),
    label: `${[r.first_name, r.last_name].filter(Boolean).join(" ")}${r.employee_code ? ` (${r.employee_code})` : ""
      }`.trim(),
    email: r.email ? String(r.email) : undefined,
  }));
}

/** All active tenant users with linked employee records (for owner/assignee/PreSales pickers). */
export async function listCrmMemberOptions(): Promise<Option[]> {
  const res = await resourceService.list("/crm/members");
  const rows = asArray(res.data as Record<string, unknown>[] | Record<string, unknown> | null);
  return rows.map((r) => ({
    id: String(r.id),
    label: String(r.label ?? r.id),
    email: r.email ? String(r.email) : undefined,
    userId: r.user_id ? String(r.user_id) : undefined,
  }));
}

// ---------------------------------------------------------------------------
// KYC records
// ---------------------------------------------------------------------------

const CRM_KYC_API = "/crm/kyc-records";

export type CrmKycRecord = {
  id: string;
  kyc_code: string;
  company_account_id: string;
  owner_employee_id: string;
  quote_id?: string | null;
  form_data: Record<string, unknown>;
  status: string;
  company_id: string;
  branch_id: string;
  version: number;
};

export type KycRecordFormInput = {
  branch_id: string;
  company_account_id: string;
  owner_employee_id: string;
  quote_id?: string | null;
  form_data: Record<string, unknown>;
};

export async function listKycRecords(companyAccountId?: string): Promise<CrmKycRecord[]> {
  const res = await resourceService.list<CrmKycRecord>(CRM_KYC_API, {
    company_account_id: companyAccountId,
  });
  return asArray(res.data);
}

export async function getKycRecord(kycId: string): Promise<CrmKycRecord> {
  return unwrap(await resourceService.get<CrmKycRecord>(CRM_KYC_API, kycId));
}

export async function createKycRecord(body: KycRecordFormInput): Promise<CrmKycRecord> {
  return unwrap(await resourceService.create<CrmKycRecord>(CRM_KYC_API, body));
}

export async function updateKycRecord(
  kycId: string,
  body: Partial<KycRecordFormInput>,
): Promise<CrmKycRecord> {
  return unwrap(await resourceService.update<CrmKycRecord>(CRM_KYC_API, kycId, body));
}

function prefetchQuiet(promise: Promise<unknown>): void {
  void promise.catch(() => {
    /* Prefetch only; destination pages surface errors when they await the same cache key. */
  });
}

/** Warm list APIs before CRM tab navigation (hover / layout idle). */
export function prefetchCrmTab(href: string): void {
  const path = (href.split("?")[0] ?? href).replace(/\/$/, "") || "/";

  switch (path) {
    case "/crm":
      prefetchQuiet(loadCrmOverview());
      return;
    case "/crm/my-jobs":
      prefetchQuiet(listMyJobs({ mine: true, status: "pending" }));
      return;
    case "/crm/companies":
      prefetchQuiet(listCompaniesPaged({ scope: "mine", page: 1, pageSize: 100 }));
      return;
    case "/crm/kyc-account-mapping":
      prefetchQuiet(listCompanies());
      return;
    case "/crm/leads":
      prefetchQuiet(listSalesLeadsPaged({ page: 1, pageSize: 100 }));
      return;
    case "/crm/opportunities":
      prefetchQuiet(listOpportunitiesPaged({ page: 1, pageSize: 100 }));
      return;
    case "/crm/oem-quotes":
      prefetchQuiet(listAttachmentsByCategory("oem_quote"));
      prefetchQuiet(listOpportunities());
      return;
    case "/crm/quotes":
      prefetchQuiet(listQuotes());
      return;
    case "/crm/purchase-orders":
      prefetchQuiet(listAttachmentsByCategory("customer_po"));
      prefetchQuiet(listOpportunities());
      return;
    case "/crm/ovf":
      prefetchQuiet(listOvfs());
      return;
    case "/crm/contacts":
      prefetchQuiet(listContacts());
      prefetchQuiet(listCompanies());
      return;
    case "/crm/products":
      prefetchQuiet(listProducts());
      return;
    case "/crm/meetings":
      prefetchQuiet(listMeetings());
      return;
    case "/crm/customer-followups":
      prefetchQuiet(listFollowups());
      return;
    case "/crm/oem":
      prefetchQuiet(listSalesLeads());
      prefetchQuiet(listOems());
      return;
    case "/crm/distributors":
    case "/crm/entities":
    case "/crm/end-customers":
      prefetchQuiet(listSalesLeads());
      return;
    case "/crm/boq":
      prefetchQuiet(listAttachmentsByCategory("boq"));
      prefetchQuiet(listOpportunities());
      return;
    case "/crm/sow":
      prefetchQuiet(listAttachmentsByCategory("sow"));
      prefetchQuiet(listOpportunities());
      return;
    default:
      break;
  }
}
