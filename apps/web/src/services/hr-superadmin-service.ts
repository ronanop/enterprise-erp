import { apiClient } from "@/services/api-client";

export type HrAdminRecord = {
  employee_id: string;
  employee_code: string;
  display_name: string;
  email: string;
  designation: string;
  user_id: string;
  login_created: boolean;
  temporary_password: string | null;
  email_sent?: boolean;
  company_ids: string[];
  nav_keys: string[];
  nav_unrestricted: boolean;
  access_role_id?: string | null;
  access_role_name?: string | null;
  /** MODULE_ROLE_ADMIN from Organization → Users */
  is_org_module_admin: boolean;
};

export type HrAccessAreaActions = { view: boolean; edit: boolean; delete: boolean };

export type HrAccessRoleRecord = {
  id: string;
  role_code: string;
  role_name: string;
  description?: string | null;
  area_actions: Record<string, HrAccessAreaActions>;
  nav_keys: string[];
  is_system: boolean;
  sec_role_id?: string | null;
};

export type HrAccessAreaCatalogItem = {
  id: string;
  label: string;
  description: string;
  nav_keys: string[];
  supports_delete: boolean;
};

export type HrAccessRoleCatalog = {
  areas: HrAccessAreaCatalogItem[];
  nav_keys: string[];
};

export type HrNavAccessRecord = {
  unrestricted: boolean;
  nav_keys: string[];
};

export type HrAdminEntityOption = {
  id: string;
  company_code: string;
  company_name: string;
  legal_name: string;
  status: string;
};

export type HrAdminPasswordResponse = {
  employee_id: string;
  display_name: string;
  email: string;
  temporary_password: string | null;
  email_sent: boolean;
};

export type HrActivityLogRecord = {
  id: string;
  occurred_at: string;
  kind: string;
  action: string;
  entity_name: string | null;
  actor_name: string | null;
  actor_email: string | null;
  summary: string;
};

function mapAdmin(row: HrAdminRecord): HrAdminRecord {
  return {
    ...row,
    company_ids: Array.isArray(row.company_ids) ? row.company_ids.map(String) : [],
    nav_keys: Array.isArray(row.nav_keys) ? row.nav_keys.map(String) : [],
    nav_unrestricted: Boolean(row.nav_unrestricted),
    access_role_id: row.access_role_id ? String(row.access_role_id) : null,
    access_role_name: row.access_role_name ?? null,
    is_org_module_admin: Boolean(row.is_org_module_admin),
  };
}

function mapAccessRole(row: HrAccessRoleRecord): HrAccessRoleRecord {
  return {
    ...row,
    id: String(row.id),
    role_code: String(row.role_code),
    role_name: String(row.role_name),
    description: row.description ?? null,
    area_actions: row.area_actions && typeof row.area_actions === "object" ? row.area_actions : {},
    nav_keys: Array.isArray(row.nav_keys) ? row.nav_keys.map(String) : [],
    is_system: Boolean(row.is_system),
    sec_role_id: row.sec_role_id ? String(row.sec_role_id) : null,
  };
}

export async function listHrAdmins(): Promise<HrAdminRecord[]> {
  const res = await apiClient<HrAdminRecord[]>("/hr/superadmin/admins");
  return (res.data ?? []).map(mapAdmin);
}

/** HR module admins from Organization → Users (not grantable in this panel). */
export async function listOrgHrModuleAdmins(): Promise<HrAdminRecord[]> {
  const res = await apiClient<HrAdminRecord[]>("/hr/superadmin/org-module-admins");
  return (res.data ?? []).map(mapAdmin);
}

export async function listHrEntities(): Promise<HrAdminEntityOption[]> {
  const res = await apiClient<HrAdminEntityOption[]>("/hr/superadmin/entities");
  return res.data ?? [];
}

export async function assignHrAdmin(
  employeeId: string,
  companyIds: string[] = [],
  accessRoleId?: string | null,
): Promise<HrAdminRecord> {
  const res = await apiClient<HrAdminRecord>("/hr/superadmin/admins", {
    method: "POST",
    body: {
      employee_id: employeeId,
      company_ids: companyIds,
      access_role_id: accessRoleId || null,
    },
  });
  if (!res.data) throw new Error(res.message || "Assign failed");
  return mapAdmin(res.data);
}

export async function listAccessRoles(): Promise<HrAccessRoleRecord[]> {
  const res = await apiClient<HrAccessRoleRecord[]>("/hr/superadmin/access-roles");
  return (res.data ?? []).map(mapAccessRole);
}

export async function getAccessRoleCatalog(): Promise<HrAccessRoleCatalog> {
  const res = await apiClient<HrAccessRoleCatalog>("/hr/superadmin/access-roles/catalog");
  return {
    areas: Array.isArray(res.data?.areas) ? res.data.areas : [],
    nav_keys: Array.isArray(res.data?.nav_keys) ? res.data.nav_keys.map(String) : [],
  };
}

export async function createAccessRole(body: {
  role_name: string;
  description?: string | null;
  area_actions: Record<string, HrAccessAreaActions>;
  nav_keys?: string[] | null;
}): Promise<HrAccessRoleRecord> {
  const res = await apiClient<HrAccessRoleRecord>("/hr/superadmin/access-roles", {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error(res.message || "Create role failed");
  return mapAccessRole(res.data);
}

export async function updateAccessRole(
  roleId: string,
  body: {
    role_name?: string | null;
    description?: string | null;
    area_actions?: Record<string, HrAccessAreaActions> | null;
    nav_keys?: string[] | null;
  },
): Promise<HrAccessRoleRecord> {
  const res = await apiClient<HrAccessRoleRecord>(`/hr/superadmin/access-roles/${roleId}`, {
    method: "PATCH",
    body,
  });
  if (!res.data) throw new Error(res.message || "Update role failed");
  return mapAccessRole(res.data);
}

export async function deleteAccessRole(roleId: string): Promise<void> {
  await apiClient<null>(`/hr/superadmin/access-roles/${roleId}`, { method: "DELETE" });
}

export async function setHrAdminAccessRole(
  employeeId: string,
  accessRoleId: string,
): Promise<HrAdminRecord> {
  const res = await apiClient<HrAdminRecord>(`/hr/superadmin/admins/${employeeId}/access-role`, {
    method: "PATCH",
    body: { access_role_id: accessRoleId },
  });
  if (!res.data) throw new Error(res.message || "Role assign failed");
  return mapAdmin(res.data);
}

export async function setHrAdminEntities(
  employeeId: string,
  companyIds: string[],
): Promise<HrAdminRecord> {
  const res = await apiClient<HrAdminRecord>(`/hr/superadmin/admins/${employeeId}/entities`, {
    method: "PATCH",
    body: { company_ids: companyIds },
  });
  if (!res.data) throw new Error(res.message || "Entity update failed");
  return mapAdmin(res.data);
}

export async function setHrAdminNav(employeeId: string, navKeys: string[]): Promise<HrAdminRecord> {
  const res = await apiClient<HrAdminRecord>(`/hr/superadmin/admins/${employeeId}/nav`, {
    method: "PATCH",
    body: { nav_keys: navKeys },
  });
  if (!res.data) throw new Error(res.message || "Menu update failed");
  return mapAdmin(res.data);
}

export async function getMyHrNavAccess(): Promise<HrNavAccessRecord> {
  const res = await apiClient<HrNavAccessRecord>("/hr/nav-access");
  return {
    unrestricted: Boolean(res.data?.unrestricted),
    nav_keys: Array.isArray(res.data?.nav_keys) ? res.data.nav_keys.map(String) : [],
  };
}

export async function revokeHrAdmin(employeeId: string): Promise<void> {
  await apiClient<null>(`/hr/superadmin/admins/${employeeId}`, { method: "DELETE" });
}

export async function resetHrAdminPassword(employeeId: string): Promise<HrAdminPasswordResponse> {
  const res = await apiClient<HrAdminPasswordResponse>(
    `/hr/superadmin/admins/${employeeId}/reset-password`,
    { method: "POST", body: {} },
  );
  if (!res.data) throw new Error(res.message || "Password reset failed");
  return res.data;
}

export async function listHrActivityLogs(limit = 200): Promise<HrActivityLogRecord[]> {
  const res = await apiClient<HrActivityLogRecord[]>("/hr/superadmin/activity-logs", {
    query: { limit },
  });
  return res.data ?? [];
}

export type HrIntegrationCatalogItem = {
  id: string;
  label: string;
  method?: string;
  path?: string;
  description?: string;
};

export type HrIntegrationCatalog = {
  endpoints: HrIntegrationCatalogItem[];
  fields: HrIntegrationCatalogItem[];
};

export const ATTENDANCE_LIMIT_MIN = 1;
export const ATTENDANCE_LIMIT_MAX = 5000;
export const ATTENDANCE_LIMIT_DEFAULT = 500;

/** Always available in UI even if catalog API is down / API not restarted. */
export const FALLBACK_INTEGRATION_CATALOG: HrIntegrationCatalog = {
  endpoints: [
    {
      id: "employees",
      label: "Employees",
      method: "GET",
      path: "/api/v1/hrms/integration/employees",
      description: "List employees with the selected fields",
    },
    {
      id: "attendance",
      label: "Attendance",
      method: "GET",
      path: "/api/v1/hrms/integration/attendance",
      description: "List attendance rows (date range + row limit)",
    },
    {
      id: "requests",
      label: "ESS Requests",
      method: "GET",
      path: "/api/v1/hrms/integration/requests",
      description: "Leave / OD / WFH / correction / Comp Off status",
    },
    {
      id: "calendar",
      label: "Holiday calendar",
      method: "GET",
      path: "/api/v1/hrms/integration/calendar",
      description: "Published holiday calendars and holiday dates",
    },
    {
      id: "leave_requests_write",
      label: "Leave requests (write)",
      method: "POST",
      path: "/api/v1/hrms/integration/leave-requests",
      description: "ERP hub: create + cancel leave requests",
    },
    {
      id: "on_duty_requests_write",
      label: "On-duty requests (write)",
      method: "POST",
      path: "/api/v1/hrms/integration/on-duty-requests",
      description: "ERP hub: create + cancel on-duty requests",
    },
    {
      id: "wfh_requests_write",
      label: "WFH requests (write)",
      method: "POST",
      path: "/api/v1/hrms/integration/wfh-requests",
      description: "ERP hub: create + cancel WFH requests",
    },
    {
      id: "attendance_corrections_write",
      label: "Attendance corrections (write)",
      method: "POST",
      path: "/api/v1/hrms/integration/attendance-corrections",
      description: "ERP hub: create + cancel attendance corrections",
    },
  ],
  fields: [
    { id: "employee_code", label: "Employee ID" },
    { id: "name", label: "Name" },
    { id: "first_name", label: "First name" },
    { id: "last_name", label: "Last name" },
    { id: "email", label: "Official email" },
    { id: "mobile", label: "Mobile" },
    { id: "designation", label: "Designation" },
    { id: "department", label: "Department" },
    { id: "manager", label: "Reporting manager" },
    { id: "manager_code", label: "Reporting manager ID" },
    { id: "branch", label: "Branch" },
    { id: "company", label: "Entity / Company" },
    { id: "status", label: "Employment status" },
    { id: "date_of_joining", label: "Date of joining" },
    { id: "date_of_leaving", label: "Date of leaving" },
    { id: "gender", label: "Gender" },
    { id: "date_of_birth", label: "Date of birth" },
    { id: "employment_type", label: "Employment type" },
    { id: "work_location", label: "Work location" },
    { id: "is_manager", label: "Is manager" },
    { id: "leave_balances", label: "Leave balances (all types)" },
    { id: "leave_balance_total", label: "Leave balance total" },
    { id: "leave_used_total", label: "Leave used total" },
    { id: "salary", label: "Salary (CTC / gross / structure)" },
    { id: "payroll", label: "Payroll (latest run line)" },
    { id: "payslip", label: "Payslip (latest)" },
    { id: "shift", label: "Shift (current assignment)" },
  ],
};

export type HrIntegrationApiKeyRecord = {
  id: string;
  name: string;
  key_prefix: string;
  endpoints: string[];
  fields: string[];
  company_ids: string[];
  status: string;
  notes: string | null;
  created_at: string | null;
  last_used_at: string | null;
  expires_at: string | null;
  attendance_limit?: number | null;
  api_key?: string;
};

function mergeCatalogItems(
  primary: HrIntegrationCatalogItem[],
  fallback: HrIntegrationCatalogItem[],
): HrIntegrationCatalogItem[] {
  const byId = new Map<string, HrIntegrationCatalogItem>();
  // Keep fallback order as the baseline, then overlay / append API items.
  for (const item of fallback) byId.set(item.id, item);
  for (const item of primary) {
    if (!item?.id) continue;
    byId.set(item.id, { ...byId.get(item.id), ...item });
  }
  const ordered: HrIntegrationCatalogItem[] = [];
  const seen = new Set<string>();
  for (const item of fallback) {
    const merged = byId.get(item.id);
    if (merged && !seen.has(merged.id)) {
      ordered.push(merged);
      seen.add(merged.id);
    }
  }
  for (const item of primary) {
    if (item?.id && !seen.has(item.id)) {
      ordered.push(item);
      seen.add(item.id);
    }
  }
  return ordered;
}

export async function getIntegrationApiKeyCatalog(): Promise<HrIntegrationCatalog> {
  try {
    const res = await apiClient<HrIntegrationCatalog>("/hr/superadmin/api-keys/catalog");
    return {
      endpoints: mergeCatalogItems(
        res.data?.endpoints ?? [],
        FALLBACK_INTEGRATION_CATALOG.endpoints,
      ),
      fields: mergeCatalogItems(
        res.data?.fields ?? [],
        FALLBACK_INTEGRATION_CATALOG.fields,
      ),
    };
  } catch {
    return FALLBACK_INTEGRATION_CATALOG;
  }
}

export async function listIntegrationApiKeys(): Promise<HrIntegrationApiKeyRecord[]> {
  const res = await apiClient<HrIntegrationApiKeyRecord[]>("/hr/superadmin/api-keys");
  return (res.data ?? []).map((row) => ({
    ...row,
    id: String(row.id),
    endpoints: Array.isArray(row.endpoints) ? row.endpoints.map(String) : [],
    fields: Array.isArray(row.fields) ? row.fields.map(String) : [],
    company_ids: Array.isArray(row.company_ids) ? row.company_ids.map(String) : [],
    attendance_limit:
      row.attendance_limit != null ? Number(row.attendance_limit) : null,
  }));
}

export async function createIntegrationApiKey(input: {
  name: string;
  endpoints: string[];
  fields: string[];
  companyIds?: string[];
  notes?: string;
  expiresAt?: string | null;
  ttlDays?: number | null;
  attendanceLimit?: number | null;
}): Promise<HrIntegrationApiKeyRecord> {
  const body: Record<string, unknown> = {
    name: input.name,
    endpoints: input.endpoints,
    fields: input.fields,
    company_ids: input.companyIds ?? [],
    notes: input.notes || null,
  };
  if (input.expiresAt) body.expires_at = input.expiresAt;
  else if (input.ttlDays != null && input.ttlDays > 0) body.ttl_days = input.ttlDays;
  if (input.attendanceLimit != null) body.attendance_limit = input.attendanceLimit;

  const res = await apiClient<HrIntegrationApiKeyRecord>("/hr/superadmin/api-keys", {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error(res.message || "Could not create API key");
  return {
    ...res.data,
    id: String(res.data.id),
    endpoints: Array.isArray(res.data.endpoints) ? res.data.endpoints.map(String) : [],
    fields: Array.isArray(res.data.fields) ? res.data.fields.map(String) : [],
    company_ids: Array.isArray(res.data.company_ids) ? res.data.company_ids.map(String) : [],
    attendance_limit:
      res.data.attendance_limit != null ? Number(res.data.attendance_limit) : null,
  };
}

export async function revokeIntegrationApiKey(keyId: string): Promise<void> {
  await apiClient<null>(`/hr/superadmin/api-keys/${keyId}`, { method: "DELETE" });
}

export type HrDataSourceStatusCode = "ok" | "down" | "disabled" | "degraded";

export type HrDataSourceCard = {
  id: string;
  label: string;
  ok: boolean;
  status: HrDataSourceStatusCode | string;
  detail: string;
  target: string;
  enabled?: boolean | null;
  host?: string | null;
  resources?: string[] | null;
  interval_seconds?: number | null;
  cursors?: Record<string, string | null> | null;
  error?: string | null;
};

export type HrEssSyncMeta = {
  enabled: boolean;
  host: string | null;
  resources: string[];
  interval_seconds: number | null;
  cursors: Record<string, string | null>;
  error: string | null;
  status: string;
  can_pull: boolean;
};

export type HrBiometricBridgeSyncMeta = {
  enabled: boolean;
  host: string | null;
  live_path: string | null;
  interval_seconds: number | null;
  cursors: Record<string, string | null>;
  error: string | null;
  status: string;
  can_pull: boolean;
  live_items: number | null;
};

export type HrDataSourcesStatus = {
  checked_at: string;
  infra_source: string | null;
  overall_ok: boolean;
  sources: HrDataSourceCard[];
  ess: HrEssSyncMeta;
  biometric_bridge: HrBiometricBridgeSyncMeta;
};

function mapEssMeta(raw: HrDataSourcesStatus["ess"] | undefined): HrEssSyncMeta {
  return {
    enabled: Boolean(raw?.enabled),
    host: raw?.host ?? null,
    resources: Array.isArray(raw?.resources) ? raw.resources.map(String) : [],
    interval_seconds: raw?.interval_seconds != null ? Number(raw.interval_seconds) : null,
    cursors: raw?.cursors && typeof raw.cursors === "object" ? raw.cursors : {},
    error: raw?.error ?? null,
    status: String(raw?.status ?? "disabled"),
    can_pull: Boolean(raw?.can_pull),
  };
}

function mapBridgeMeta(
  raw: HrDataSourcesStatus["biometric_bridge"] | undefined,
): HrBiometricBridgeSyncMeta {
  return {
    enabled: Boolean(raw?.enabled),
    host: raw?.host ?? null,
    live_path: raw?.live_path ?? null,
    interval_seconds: raw?.interval_seconds != null ? Number(raw.interval_seconds) : null,
    cursors: raw?.cursors && typeof raw.cursors === "object" ? raw.cursors : {},
    error: raw?.error ?? null,
    status: String(raw?.status ?? "disabled"),
    can_pull: Boolean(raw?.can_pull),
    live_items: raw?.live_items != null ? Number(raw.live_items) : null,
  };
}

export async function loadDataSourcesStatus(): Promise<HrDataSourcesStatus> {
  const res = await apiClient<HrDataSourcesStatus>("/hr/superadmin/data-sources/status");
  if (!res.data) throw new Error(res.message || "Could not load data sources status");
  return {
    checked_at: String(res.data.checked_at ?? ""),
    infra_source: res.data.infra_source ?? null,
    overall_ok: Boolean(res.data.overall_ok),
    sources: Array.isArray(res.data.sources) ? res.data.sources : [],
    ess: mapEssMeta(res.data.ess),
    biometric_bridge: mapBridgeMeta(res.data.biometric_bridge),
  };
}

export async function pullEssIntegrationNow(forceFull = true): Promise<Record<string, unknown>> {
  const res = await apiClient<Record<string, unknown>>("/ess/integration/jobs/pull-now", {
    method: "POST",
    query: { force_full: forceFull },
  });
  return (res.data as Record<string, unknown>) ?? {};
}

export async function pullBiometricBridgeNow(forceFull = true): Promise<Record<string, unknown>> {
  const res = await apiClient<Record<string, unknown>>(
    "/hr/superadmin/data-sources/biometric-bridge/pull",
    {
      method: "POST",
      query: { force_full: forceFull },
    },
  );
  return (res.data as Record<string, unknown>) ?? {};
}

// ── Asset Data (external Asset API sync) ────────────────────────────

export type HrAssetSyncRun = {
  id: string;
  status: string;
  source_host: string | null;
  fetched_count: number;
  created_count: number;
  updated_count: number;
  removed_count: number;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export type HrAssetDataStatus = {
  configured: boolean;
  source_host: string | null;
  asset_path: string | null;
  status: string;
  total_assets: number;
  employees_covered: number;
  last_run: HrAssetSyncRun | null;
  checked_at: string;
};

export type HrAssetDataItem = {
  id: string;
  employee_code: string;
  asset_name: string;
  serial_number: string | null;
  configuration: string | null;
  is_active: boolean;
  last_seen_at: string | null;
};

export type HrAssetDataList = {
  total: number;
  page: number;
  page_size: number;
  rows: HrAssetDataItem[];
};

export async function loadAssetDataStatus(): Promise<HrAssetDataStatus> {
  const res = await apiClient<HrAssetDataStatus>("/hr/superadmin/asset-data/status");
  if (!res.data) throw new Error(res.message || "Could not load asset data status");
  return res.data;
}

export async function syncAssetData(): Promise<HrAssetSyncRun> {
  const res = await apiClient<HrAssetSyncRun>("/hr/superadmin/asset-data/sync", {
    method: "POST",
  });
  if (!res.data) throw new Error(res.message || "Asset sync failed");
  return res.data;
}

export async function loadAssetDataAssets(params: {
  employee_code?: string;
  search?: string;
  page?: number;
  page_size?: number;
}): Promise<HrAssetDataList> {
  const res = await apiClient<HrAssetDataList>("/hr/superadmin/asset-data/assets", {
    query: {
      employee_code: params.employee_code || undefined,
      search: params.search || undefined,
      page: params.page ?? 1,
      page_size: params.page_size ?? 50,
    },
  });
  if (!res.data) throw new Error(res.message || "Could not load assets");
  return res.data;
}
