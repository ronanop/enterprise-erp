import { newUuid } from "@/lib/uuid";
import { apiClient } from "@/services/api-client";
import { resourceService } from "@/services/api-client";
import { employeeDisplayName, type HrRow } from "@/services/hr-service";
import {
  formatEmployeeCode,
  peekNextEmployeeCodeForEntity,
  peekNextEmployeeSequence,
  consumeEmployeeSequenceForEntity,
  syncSequenceFromCodes,
} from "@/config/employee-id";
import {
  buildEmployeeLookupOptions,
  buildReportingManagerOptions,
  type EmployeeMasterRow,
} from "@/lib/hr/reporting-managers";
import {
  uniqueDepartmentOptions,
  uniqueDesignationOptions,
  uniqueLocationOptions,
} from "@/lib/org-options";
import type {
  ActivityEvent,
  AuditEntry,
  EmployeeExtension,
  EmployeeListFilters,
  EmployeeRecord,
  EmployeeWizardDraft,
  PersonalInfo,
  PreviousEmploymentEntry,
} from "@/types/employee-management";
import {
  ensureEmployeeExtensionsLoaded,
  getEmployeeExtensionsSync,
  setEmployeeExtension,
} from "@/lib/employee-extensions-store";
import {
  emptyBank,
  emptyEmployment,
  emptyGovernmentIds,
  emptyPersonal,
  emptySalary,
} from "@/types/employee-management";
import { profilePhotoFromExtension } from "@/lib/onboarding-to-employee";
import { formatDateDdMmYyyy, pickIsoDate, toIsoDate } from "@/lib/format-date";
import {
  formatEmploymentTypeLabel,
  formatRelationshipLabel,
} from "@/config/hr-master-options";
import { downloadXlsx, type SpreadsheetRow } from "@/lib/spreadsheet";
import {
  deployedAtCell,
  entityLabelsMatch,
  excelEntityCell,
  excelOrganisationCell,
  workforceTagLabel,
} from "@/lib/employee-table-columns";
import {
  buildPrefixLabelMap,
  matchPrefixLabel,
  setEmployeeCodePrefixMap,
} from "@/lib/employee-entity-resolve";

const LOCAL_EMP_KEY = "erp_hr_local_employees_v1";

const ACTIVITY_KEY = "erp_employee_activity_v1";
const AUDIT_KEY = "erp_employee_audit_v1";

/** Classic seed / fake demo employee codes (local + seeded API rows). */
const DEMO_EMP_CODE_RE =
  /^(EMP-\d{3}|EMP-T\d{2}|EMP-ESS-\d+|EMP-E\d{2}|EMP-O\d{2}|MGR-ENG|MGR-SAL)$/i;

export function isDemoEmployeeCode(code: string | undefined | null): boolean {
  return DEMO_EMP_CODE_RE.test(String(code || "").trim());
}

/** Drop leftover demo rows from browser local store (EMP-001…, EMP-T0x, etc.). */
function purgeLocalDemoEmployees(): void {
  if (typeof window === "undefined") return;
  const locals = readJson<EmployeeRecord[]>(LOCAL_EMP_KEY, []);
  const kept = locals.filter((r) => !isDemoEmployeeCode(r.employeeCode));
  if (kept.length !== locals.length) writeJson(LOCAL_EMP_KEY, kept);
}

function nowIso(): string {
  return new Date().toISOString();
}

function uuidOrNull(value: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  )
    ? value
    : null;
}

function actorLabel(): string {
  if (typeof window === "undefined") return "System";
  try {
    const raw = localStorage.getItem("erp_user_profile");
    if (raw) {
      const p = JSON.parse(raw) as { email?: string; full_name?: string };
      return p.full_name || p.email || "HR User";
    }
  } catch {
    /* ignore */
  }
  return "HR User";
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    const quota =
      err instanceof DOMException &&
      (err.name === "QuotaExceededError" || err.code === 22);
    if (!quota) throw err;
    if (key === AUDIT_KEY && Array.isArray(value)) {
      localStorage.setItem(key, JSON.stringify((value as unknown[]).slice(0, 500)));
      return;
    }
    if (key === ACTIVITY_KEY && Array.isArray(value)) {
      localStorage.setItem(key, JSON.stringify((value as unknown[]).slice(0, 200)));
      return;
    }
    throw err;
  }
}

function defaultExtension(partial?: Partial<EmployeeExtension>): EmployeeExtension {
  return {
    personal: partial?.personal ?? emptyPersonal(),
    employment: { ...emptyEmployment(), ...(partial?.employment ?? {}) },
    governmentIds: partial?.governmentIds ?? emptyGovernmentIds(),
    bank: partial?.bank ?? emptyBank(),
    companyBank: partial?.companyBank ?? emptyBank(),
    salary: partial?.salary ?? emptySalary(),
    documents: partial?.documents ?? [],
    education: partial?.education ?? [],
    previousEmployment: partial?.previousEmployment ?? [],
    tags: Array.isArray(partial?.tags) ? partial!.tags : [],
    createdBy: partial?.createdBy ?? actorLabel(),
    updatedBy: partial?.updatedBy ?? actorLabel(),
    updatedAt: partial?.updatedAt ?? nowIso(),
  };
}

function normalizeTag(raw: string | undefined | null): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function tagsFromSkillsJson(skills: unknown): string[] {
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return [];
  const raw = (skills as Record<string, unknown>).tags;
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((t) => normalizeTag(String(t))).filter(Boolean))];
  }
  if (typeof raw === "string" && raw.trim()) return [normalizeTag(raw)];
  return [];
}

function deployedAtFromSkillsJson(skills: unknown): string {
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return "";
  return String((skills as Record<string, unknown>).deployed_at ?? "").trim();
}

function personalEmailFromSkillsJson(skills: unknown): string {
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return "";
  const raw = String((skills as Record<string, unknown>).personal_email ?? "").trim();
  if (!raw || !raw.includes("@")) return "";
  return raw;
}

function reportingManagerNameFromSkillsJson(skills: unknown): string {
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return "";
  return String((skills as Record<string, unknown>).reporting_manager_name ?? "").trim();
}

function mergeSkillsJsonWithTags(
  previousEmployment: Array<Record<string, unknown> | PreviousEmploymentEntry>,
  tags: string[],
  deployedAt?: string,
): Record<string, unknown> | null {
  const cleanTags = [...new Set(tags.map(normalizeTag).filter(Boolean))];
  const previous = previousEmployment.map((entry) => {
    const { id: _id, ...rest } = entry as Record<string, unknown>;
    void _id;
    return rest;
  });
  const site = String(deployedAt ?? "").trim();
  if (!previous.length && !cleanTags.length && !site) return null;
  const out: Record<string, unknown> = {};
  if (previous.length) out.previous_employment = previous;
  if (cleanTags.length) out.tags = cleanTags;
  if (site) out.deployed_at = site;
  return out;
}

function loadExtensions(): Record<string, EmployeeExtension> {
  return getEmployeeExtensionsSync();
}

function saveExtension(employeeId: string, ext: EmployeeExtension): void {
  setEmployeeExtension(employeeId, ext);
}

/** Map org companies to Digitech / Technologies style entity labels. */
function entityLabelForCompany(companyName: string, companyCode: string): string {
  const blob = `${companyName} ${companyCode}`.toLowerCase();
  if (blob.includes("digitech")) return "Cache Digitech";
  if (blob.includes("technolog")) return "Cache Technologies";
  return companyName || companyCode || "-";
}

function appendActivity(event: Omit<ActivityEvent, "id" | "at">): void {
  const all = readJson<ActivityEvent[]>(ACTIVITY_KEY, []);
  all.unshift({
    ...event,
    id: newUuid(),
    at: nowIso(),
  });
  writeJson(ACTIVITY_KEY, all.slice(0, 5000));
}

function appendAudit(entry: Omit<AuditEntry, "id" | "changedAt">): void {
  const all = readJson<AuditEntry[]>(AUDIT_KEY, []);
  all.unshift({
    ...entry,
    id: newUuid(),
    changedAt: nowIso(),
  });
  writeJson(AUDIT_KEY, all.slice(0, 10000));
}

function addressToJson(addr: PersonalInfo["currentAddress"]) {
  return {
    line1: addr.line1,
    city: addr.city,
    state: addr.state,
    country_code: addr.country.slice(0, 3).toUpperCase() || "IN",
    postal_code: addr.pincode,
  };
}

function addressFromJson(raw: unknown): PersonalInfo["currentAddress"] | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const line1 = String(o.line1 ?? o.address_line1 ?? "").trim();
  if (!line1 && !String(o.city ?? "").trim()) return null;
  return {
    line1,
    line2: String(o.line2 ?? o.address_line2 ?? "").trim() || undefined,
    city: String(o.city ?? "").trim(),
    state: String(o.state ?? "").trim(),
    country: String(o.country_code ?? o.country ?? "IN").trim() || "IN",
    pincode: String(o.postal_code ?? o.pincode ?? "").trim(),
  };
}

function pickStr(...values: unknown[]): string {
  for (const v of values) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

/** Fill empty extension.personal fields from employee master + HR profile so edit forms are prefilled. */
function hydratePersonalFromMasterProfile(
  ext: EmployeeExtension,
  master: HrRow,
  profile: HrRow | undefined,
): EmployeeExtension {
  const p = ext.personal;
  const currentFromProfile = addressFromJson(profile?.current_address_json);
  const permanentFromProfile = addressFromJson(profile?.permanent_address_json);
  return {
    ...ext,
    personal: {
      ...p,
      firstName: pickStr(p.firstName, master.first_name, profile?.first_name),
      middleName: pickStr(p.middleName, master.middle_name, profile?.middle_name),
      lastName: pickStr(p.lastName, master.last_name, profile?.last_name),
      gender: pickStr(p.gender, profile?.gender, master.gender).toLowerCase(),
      // Prefer HR profile DOB; skip broken local values like "Wednesday," from old slice bug.
      dateOfBirth: pickIsoDate(profile?.date_of_birth, p.dateOfBirth),
      maritalStatus: pickStr(p.maritalStatus, profile?.marital_status).toLowerCase(),
      bloodGroup: pickStr(p.bloodGroup, profile?.blood_group),
      nationality: pickStr(p.nationality, profile?.nationality, "Indian"),
      mobile: pickStr(p.mobile, master.mobile, profile?.mobile),
      officialEmail: pickStr(p.officialEmail, master.email, profile?.email),
      personalEmail: pickStr(
        p.personalEmail,
        profile?.personal_email,
        profile?.alternate_email,
        personalEmailFromSkillsJson(profile?.skills_json),
      ),
      currentAddress: p.currentAddress.line1.trim()
        ? p.currentAddress
        : currentFromProfile ?? p.currentAddress,
      permanentAddress: p.permanentAddress.line1.trim()
        ? p.permanentAddress
        : permanentFromProfile ?? p.permanentAddress,
      emergency: {
        name: pickStr(p.emergency.name, profile?.emergency_contact_name),
        phone: pickStr(p.emergency.phone, profile?.emergency_contact_mobile),
        relationship: pickStr(p.emergency.relationship, profile?.emergency_contact_relationship).toLowerCase(),
      },
      profilePhotoDataUrl: p.profilePhotoDataUrl,
    },
  };
}

function toDateInput(value: unknown): string {
  return toIsoDate(value);
}

function namesFromDisplay(displayName: string): { first: string; last: string } {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0]!, last: "" };
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

function hydratePersonalFromLocalRecord(
  ext: EmployeeExtension,
  loc: EmployeeRecord,
): EmployeeExtension {
  const p = ext.personal;
  const names = namesFromDisplay(loc.displayName);
  return {
    ...ext,
    personal: {
      ...p,
      firstName: pickStr(p.firstName, names.first),
      lastName: pickStr(p.lastName, names.last),
      gender: pickStr(p.gender, loc.gender).toLowerCase(),
      dateOfBirth: toDateInput(p.dateOfBirth),
      maritalStatus: p.maritalStatus.toLowerCase(),
      mobile: pickStr(p.mobile, loc.mobile),
      officialEmail: pickStr(p.officialEmail, loc.officialEmail),
      nationality: pickStr(p.nationality, "Indian"),
      profilePhotoDataUrl: p.profilePhotoDataUrl || loc.profilePhotoDataUrl,
    },
  };
}

function mapLifecycle(
  masterStatus: string,
  profileStatus: string,
  employmentStatus: string | undefined,
  extStatus: string | undefined,
): EmployeeRecord["lifecycleStatus"] {
  // Prefer employment row (HR source of truth), then local extension, then master/profile.
  const raw = (
    employmentStatus ||
    extStatus ||
    masterStatus ||
    profileStatus ||
    "active"
  ).toLowerCase();

  if (raw === "active" || raw === "confirmed") return "active";
  if (raw === "probation") return "probation";
  if (raw === "onboarding" || raw === "draft") return "onboarding";
  if (raw === "notice" || raw === "notice_period") return "notice";
  if (raw === "resigned" || raw === "separated") return "resigned";
  if (raw === "archived") return "archived";
  if (
    raw === "inactive" ||
    raw === "ex_employee" ||
    raw === "ended" ||
    raw === "cancelled" ||
    raw === "terminated"
  ) {
    return "inactive";
  }
  return "inactive";
}

type CompanyInfo = { name: string; code: string; empPrefix?: string };

function publishPrefixMapFromCompanies(
  companies: Iterable<{ label?: string; name?: string; code?: string; empPrefix?: string }>,
): Map<string, string> {
  const map = buildPrefixLabelMap(
    [...companies].map((c) => ({
      label: String(c.label ?? c.name ?? "").trim(),
      empPrefix: c.empPrefix,
      code: c.code,
    })),
  );
  setEmployeeCodePrefixMap(map);
  return map;
}

function companyInfoFromRow(c: HrRow): CompanyInfo {
  const name = String(c.company_name ?? c.name ?? "").trim();
  const code = String(c.company_code ?? "").trim();
  const empPrefix = String(c.employee_code_prefix ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return {
    name,
    code,
    empPrefix: empPrefix || undefined,
  };
}

function mergeRow(
  master: HrRow,
  profile: HrRow | undefined,
  employment: HrRow | undefined,
  deptMap: Map<string, string>,
  branchMap: Map<string, string>,
  managerMap: Map<string, string>,
  companyMap: Map<string, CompanyInfo>,
  locationByName: Map<string, string>,
  ext: EmployeeExtension,
): EmployeeRecord {
  const hydrated = hydratePersonalFromMasterProfile(ext, master, profile);
  const id = String(master.id);
  const first = hydrated.personal.firstName;
  const last = hydrated.personal.lastName;
  const middle = hydrated.personal.middleName?.trim();
  const displayName =
    [first, middle, last].filter(Boolean).join(" ").trim() ||
    employeeDisplayName(profile ?? master);

  const departmentId = String(master.department_id ?? hydrated.employment.departmentId ?? "");
  const branchId = String(
    master.branch_id ?? hydrated.employment.branchId ?? profile?.branch_id ?? "",
  );
  const locationName = String(
    employment?.work_location_text ??
      employment?.work_location ??
      hydrated.employment.location ??
      "",
  ).trim();
  const locationId =
    String(hydrated.employment.locationId ?? "") ||
    (locationName ? locationByName.get(locationName.toLowerCase()) || "" : "");

  const companyId = String(master.company_id ?? "");
  const companyInfo = companyMap.get(companyId);
  const extEntity = (hydrated.employment.entityName || "").trim();
  const empCode = String(master.employee_code ?? hydrated.employment.employeeCode ?? "").toUpperCase();
  // Emp-code prefix → Legal Entity label (VPL/CDPL/CT/… from setup). No hardcoded VPL→Digitech.
  const prefixMap = buildPrefixLabelMap(
    [...companyMap.values()].map((c) => ({
      label: c.name,
      empPrefix: c.empPrefix,
      code: c.code,
    })),
  );
  const entityFromCode = matchPrefixLabel(empCode, prefixMap);
  // Code prefix wins when present — company_id is often mis-tagged across entities.
  const entityName = entityFromCode
    ? entityFromCode
    : /technolog/i.test(extEntity)
      ? "Cache Technologies"
      : /digitech/i.test(extEntity)
        ? "Cache Digitech Private Limited"
        : companyInfo
          ? entityLabelForCompany(companyInfo.name, companyInfo.code)
          : extEntity || "-";
  // Prefer real company name (e.g. Vyuha.AI); only remap known Cache brand aliases.
  const companyName = /technolog/i.test(extEntity) || /technolog/i.test(companyInfo?.name || "")
    ? "Cache Technologies"
    : /digitech/i.test(extEntity) || /digitech/i.test(companyInfo?.name || "")
      ? companyInfo?.name || "Cache Digitech Private Limited"
      : companyInfo?.name || entityFromCode || extEntity || "-";

  const managerId = String(
    master.reporting_manager_id ?? hydrated.employment.reportingManagerId ?? "",
  );
  const managerFromMap = managerId ? managerMap.get(managerId) : undefined;
  const managerFromExt = (hydrated.employment.reportingManagerName || "").trim();
  const managerFromSkills = reportingManagerNameFromSkillsJson(profile?.skills_json);
  const reportingManagerName =
    managerFromMap ||
    (managerFromExt && managerFromExt !== "-" ? managerFromExt : "") ||
    (managerFromSkills && managerFromSkills !== "-" ? managerFromSkills : "") ||
    "-";

  const profileTags = tagsFromSkillsJson(profile?.skills_json);
  const deployedAt =
    deployedAtFromSkillsJson(profile?.skills_json) || hydrated.employment.deployedAt || "";
  // Prefer org department from master.department_id; local extension often still says "General"
  // after import forced SHARED_IMPORT_DEPARTMENT.
  const fromMapDept = departmentId ? String(deptMap.get(departmentId) ?? "").trim() : "";
  const fromExtDept = String(hydrated.employment.departmentName ?? "").trim();
  const departmentName =
    (fromMapDept && fromMapDept !== "-" ? fromMapDept : "") ||
    (fromExtDept && fromExtDept !== "-" ? fromExtDept : "") ||
    "General";
  const nextExt: EmployeeExtension = {
    ...hydrated,
    employment: {
      ...hydrated.employment,
      entityId: companyId || hydrated.employment.entityId,
      entityName,
      location: locationName || hydrated.employment.location,
      locationId: locationId || hydrated.employment.locationId,
      deployedAt,
      departmentId: departmentId || hydrated.employment.departmentId,
      departmentName,
      reportingManagerId: managerId || hydrated.employment.reportingManagerId,
      reportingManagerName:
        reportingManagerName !== "-"
          ? reportingManagerName
          : hydrated.employment.reportingManagerName,
      designationName:
        hydrated.employment.designationName ||
        String(master.designation ?? profile?.designation ?? ""),
    },
    tags: profileTags.length ? profileTags : hydrated.tags ?? [],
  };

  return {
    id,
    tags: nextExt.tags,
    masterVersion: Number(master.version ?? 1),
    profileId: profile?.id ? String(profile.id) : undefined,
    profileVersion: profile?.version ? Number(profile.version) : undefined,
    employmentId: employment?.id ? String(employment.id) : undefined,
    employmentVersion: employment?.version ? Number(employment.version) : undefined,
    employeeCode: String(master.employee_code ?? hydrated.employment.employeeCode ?? ""),
    displayName,
    officialEmail: hydrated.personal.officialEmail,
    mobile: hydrated.personal.mobile,
    departmentId,
    departmentName,
    designationName:
      nextExt.employment.designationName ||
      String(master.designation ?? profile?.designation ?? "-"),
    branchId,
    branchName: hydrated.employment.branchName || branchMap.get(branchId) || "-",
    companyId,
    companyName,
    locationId,
    locationName: locationName || "-",
    reportingManagerId: managerId,
    reportingManagerName,
    employmentType: String(
      employment?.employment_type ?? hydrated.employment.employmentType ?? "-",
    ),
    joiningDate: String(
      employment?.date_of_joining ??
        master.date_of_joining ??
        hydrated.employment.joiningDate ??
        "",
    ),
    lifecycleStatus: mapLifecycle(
      String(master.status ?? ""),
      String(profile?.status ?? ""),
      employment?.status ? String(employment.status) : undefined,
      hydrated.employment.lifecycleStatus,
    ),
    profilePhotoDataUrl: profilePhotoFromExtension(hydrated),
    gender: hydrated.personal.gender,
    isDeleted: Boolean(master.is_deleted),
    extension: nextExt,
  };
}

export type EmployeeDirectoryOptions = {
  branches: { id: string; label: string; headEmployeeId: string }[];
  departments: {
    id: string;
    label: string;
    branchId: string;
    headEmployeeId: string;
    companyId?: string;
  }[];
  locations: { id: string; label: string; branchId: string; code: string; companyId?: string }[];
  designations: { id: string; label: string; companyId?: string }[];
  /** Reporting managers only - for assignment picklists */
  managers: { id: string; label: string }[];
  /** All active employees - for name lookup (branch/dept heads, etc.) */
  employees: { id: string; label: string }[];
  managementGroups: { id: string; label: string; employmentType: string; shiftId: string }[];
  shifts: { id: string; label: string }[];
  companies: { id: string; label: string; code: string; empPrefix?: string }[];
};

export type EmployeeDirectoryResult = {
  records: EmployeeRecord[];
  options: EmployeeDirectoryOptions;
  errors: string[];
};

const DIRECTORY_CACHE_TTL_MS = 5 * 60_000;
let directoryCache: { at: number; value: EmployeeDirectoryResult } | null = null;
let directoryInflight: Promise<EmployeeDirectoryResult> | null = null;

/** API pagination max is `le=200` - larger page_size returns 422. */
const API_PAGE_SIZE = 200;
const API_MAX_PAGES = 25;
export const EMPLOYEE_LIST_PAGE_SIZE = 10;

/** Clear cached HR directory after creates/updates (or wait for TTL in dev). */
export function invalidateEmployeeDirectoryCache(): void {
  directoryCache = null;
}

/** Sync peek — used by attendance to avoid a second full directory fetch. */
export function peekEmployeeDirectoryCache(): EmployeeDirectoryResult | null {
  if (!directoryCache) return null;
  if (Date.now() - directoryCache.at >= DIRECTORY_CACHE_TTL_MS) return null;
  return directoryCache.value;
}

async function listAllPages(apiPath: string): Promise<{ data: HrRow[]; error?: unknown }> {
  const all: HrRow[] = [];
  try {
    const seenFirstIds = new Set<string>();
    for (let page = 1; page <= API_MAX_PAGES; page += 1) {
      const res = await resourceService.list(apiPath, {
        page_size: API_PAGE_SIZE,
        page,
      });
      const chunk = (Array.isArray(res.data) ? res.data : []) as HrRow[];
      const firstId = chunk[0] ? String(chunk[0].id ?? "") : "";
      // Some org endpoints ignore page and return the full list every time.
      if (page > 1 && firstId && seenFirstIds.has(firstId)) break;
      if (firstId) seenFirstIds.add(firstId);
      all.push(...chunk);
      if (chunk.length < API_PAGE_SIZE) break;
    }
    return { data: all };
  } catch (error) {
    return { data: all, error };
  }
}

const EMPTY_LABEL_MAP = new Map<string, string>();
const EMPTY_COMPANY_MAP = new Map<string, CompanyInfo>();

const EMPTY_DIRECTORY_OPTIONS: EmployeeDirectoryOptions = {
  branches: [],
  departments: [],
  locations: [],
  designations: [],
  managers: [],
  employees: [],
  managementGroups: [],
  shifts: [],
  companies: [],
};

/**
 * Detail-page load: one employee (+ profile/employment), not the full directory.
 * Uses directory cache when warm (list → detail); otherwise GET by id.
 */
export async function loadEmployeeRecordById(
  employeeId: string,
): Promise<{ record: EmployeeRecord | null; options: EmployeeDirectoryOptions }> {
  await ensureEmployeeExtensionsLoaded();
  scrubStoredDateOfBirths();

  const cached = peekEmployeeDirectoryCache();
  if (cached) {
    const hit = getEmployeeById(cached.records, employeeId);
    if (hit) return { record: hit, options: cached.options };
  }

  const idOrCode = String(employeeId || "").trim();
  if (!idOrCode) return { record: null, options: EMPTY_DIRECTORY_OPTIONS };

  let master: HrRow | null = null;
  if (uuidOrNull(idOrCode)) {
    try {
      const masterRes = await resourceService.get<HrRow>("/employees", idOrCode);
      master = (masterRes.data as HrRow | undefined) ?? null;
    } catch {
      master = null;
    }
  }

  // Local-only / onboarding rows (not yet on API master).
  if (!master) {
    const locals = readJson<EmployeeRecord[]>(LOCAL_EMP_KEY, []).filter(
      (r) => !isDemoEmployeeCode(r.employeeCode),
    );
    const local =
      locals.find((r) => r.id === idOrCode || r.employeeCode === idOrCode) ?? null;
    if (local) {
      const ext = hydratePersonalFromLocalRecord(
        defaultExtension(loadExtensions()[local.id] ?? local.extension),
        local,
      );
      return {
        record: {
          ...local,
          extension: ext,
          profilePhotoDataUrl: profilePhotoFromExtension(ext) || local.profilePhotoDataUrl,
        },
        options: EMPTY_DIRECTORY_OPTIONS,
      };
    }
  }

  if (!master || master.is_deleted) {
    return { record: null, options: EMPTY_DIRECTORY_OPTIONS };
  }

  const masterId = String(master.id);
  const [employmentRes, profileRes, companiesRes, branchesRes, departmentsRes, locationsRes] =
    await Promise.all([
      resourceService
        .list("/hr/employment", { employee_id: masterId, page_size: 5 })
        .catch(() => ({ data: [] })),
      resourceService
        .list("/hr/employee-profiles", { employee_id: masterId, page_size: 5 })
        .catch(() => ({ data: [] })),
      resourceService.list("/companies", { page_size: 200 }).catch(() => ({ data: [] })),
      resourceService.list("/branches", { page_size: 200 }).catch(() => ({ data: [] })),
      resourceService.list("/departments", { page_size: 200 }).catch(() => ({ data: [] })),
      resourceService.list("/locations", { page_size: 200 }).catch(() => ({ data: [] })),
    ]);

  const employmentRows = asOptionRows(employmentRes.data);
  const profileRows = asOptionRows(profileRes.data);
  const employment = employmentRows[0];
  const profile =
    profileRows.find((p) => String(p.employee_id) === masterId) ?? profileRows[0];

  const companyMap = new Map<string, CompanyInfo>();
  for (const c of asOptionRows(companiesRes.data)) {
    const id = String(c.id ?? "");
    if (id) companyMap.set(id, companyInfoFromRow(c));
  }
  publishPrefixMapFromCompanies(
    [...companyMap.values()].map((c) => ({
      label: c.name,
      empPrefix: c.empPrefix,
      code: c.code,
    })),
  );

  const deptMap = new Map(
    asOptionRows(departmentsRes.data).map((d) => [
      String(d.id),
      String(d.department_name ?? d.name ?? d.department_code ?? d.id),
    ]),
  );
  const branchMap = new Map(
    asOptionRows(branchesRes.data).map((b) => [
      String(b.id),
      String(b.branch_name ?? b.name ?? b.branch_code ?? b.id),
    ]),
  );
  const locationByName = new Map<string, string>();
  for (const loc of asOptionRows(locationsRes.data)) {
    const label = String(loc.location_name ?? loc.name ?? loc.location_code ?? "").trim();
    if (label) locationByName.set(label.toLowerCase(), String(loc.id));
  }

  const managerId = String(master.reporting_manager_id ?? "");
  const managerMap = new Map<string, string>();
  if (managerId && uuidOrNull(managerId)) {
    try {
      const mgrRes = await resourceService.get<HrRow>("/employees", managerId);
      const mgr = mgrRes.data as HrRow | undefined;
      const name = mgr ? employeeDisplayName(mgr) : "";
      if (name) managerMap.set(managerId, name);
    } catch {
      /* optional */
    }
  }

  const extensions = loadExtensions();
  const stored = extensions[masterId];
  const ext = defaultExtension(stored);
  if (profile) {
    ext.governmentIds = {
      ...ext.governmentIds,
      aadhaar: ext.governmentIds.aadhaar || String(profile.aadhaar_number ?? ""),
      pan: ext.governmentIds.pan || String(profile.pan_number ?? ""),
      uan: ext.governmentIds.uan || String(profile.uan_number ?? ""),
    };
    if (!ext.bank.accountNumber && !ext.bank.ifsc) {
      ext.bank = {
        ...ext.bank,
        bankName: String(profile.bank_name ?? ""),
        accountNumber: String(profile.bank_account_number ?? ""),
        confirmAccountNumber: String(profile.bank_account_number ?? ""),
        ifsc: String(profile.bank_ifsc ?? ""),
        accountHolderName: String(profile.bank_account_holder ?? ""),
      };
    }
  }

  const record = mergeRow(
    master,
    profile,
    employment,
    deptMap,
    branchMap,
    managerMap,
    companyMap,
    locationByName,
    ext,
  );

  const prevDob = String(stored?.personal?.dateOfBirth ?? "").trim();
  const nextDob = record.extension.personal.dateOfBirth || "";
  if (nextDob !== prevDob) {
    saveExtension(masterId, record.extension);
  }

  return { record, options: EMPTY_DIRECTORY_OPTIONS };
}

/** First-paint list: one page of employees + companies only (no full profiles dump). */
export async function listEmployeesPage(
  page: number,
  pageSize = EMPLOYEE_LIST_PAGE_SIZE,
): Promise<{ records: EmployeeRecord[]; hasMore: boolean }> {
  await ensureEmployeeExtensionsLoaded();
  const [empRes, companiesRes] = await Promise.all([
    resourceService.list("/employees", {
      page: Math.max(1, page),
      page_size: Math.min(Math.max(1, pageSize), API_PAGE_SIZE),
    }),
    resourceService.list("/companies", { page: 1, page_size: 200 }).catch(() => ({ data: [] })),
  ]);
  const masterRows = (Array.isArray(empRes.data) ? empRes.data : []) as HrRow[];
  const extensions = loadExtensions();

  const companyMap = new Map<string, CompanyInfo>();
  for (const c of (Array.isArray(companiesRes.data) ? companiesRes.data : []) as HrRow[]) {
    const id = String(c.id ?? "");
    if (!id) continue;
    companyMap.set(id, companyInfoFromRow(c));
  }
  publishPrefixMapFromCompanies(
    [...companyMap.values()].map((c) => ({
      label: c.name,
      empPrefix: c.empPrefix,
      code: c.code,
    })),
  );

  const records = masterRows
    .filter((m) => !m.is_deleted)
    .filter((m) => !isDemoEmployeeCode(String(m.employee_code ?? "")))
    .map((m) => {
      const id = String(m.id);
      return mergeRow(
        m,
        undefined,
        undefined,
        EMPTY_LABEL_MAP,
        EMPTY_LABEL_MAP,
        EMPTY_LABEL_MAP,
        companyMap.size ? companyMap : EMPTY_COMPANY_MAP,
        EMPTY_LABEL_MAP,
        defaultExtension(extensions[id]),
      );
    });
  return { records, hasMore: masterRows.length >= pageSize };
}

function asOptionRows(d: unknown): HrRow[] {
  return (Array.isArray(d) ? d : []).filter((r): r is HrRow => !!r && typeof r === "object");
}

function buildDirectoryOptions(
  empRows: EmployeeMasterRow[],
  parts: {
    branches: HrRow[];
    departments: HrRow[];
    locations: HrRow[];
    designations: HrRow[];
    shifts: HrRow[];
    managementGroups: HrRow[];
    companies: HrRow[];
  },
): EmployeeDirectoryOptions {
  const companyNameById = new Map(
    parts.companies.map((c) => [
      String(c.id),
      String(c.company_name ?? c.name ?? c.company_code ?? "").trim(),
    ]),
  );

  return {
    branches: parts.branches.map((r) => ({
      id: String(r.id),
      label: String(r.branch_name ?? r.name ?? r.branch_code ?? r.id),
      headEmployeeId: String(r.head_employee_id ?? ""),
    })),
    departments: uniqueDepartmentOptions(
      parts.departments.map((r) => {
        const companyId = String(r.company_id ?? "");
        return {
          id: String(r.id),
          label: String(r.department_name ?? r.name ?? r.department_code ?? r.id),
          branchId: String(r.branch_id ?? ""),
          headEmployeeId: String(r.head_employee_id ?? ""),
          companyId,
          companyName: companyNameById.get(companyId) || "",
        };
      }),
    ).map(({ id, label, branchId, headEmployeeId, companyId }) => ({
      id,
      label,
      branchId,
      headEmployeeId,
      companyId,
    })),
    locations: uniqueLocationOptions(
      parts.locations.map((r) => {
        const companyId = String(r.company_id ?? "");
        return {
          id: String(r.id),
          label: String(r.location_name ?? r.name ?? r.location_code ?? r.id),
          branchId: String(r.branch_id ?? ""),
          code: String(r.location_code ?? ""),
          companyId,
          companyName: companyNameById.get(companyId) || "",
        };
      }),
    ).map(({ id, label, branchId, code, companyId }) => ({
      id,
      label,
      branchId: branchId || "",
      code: code || "",
      companyId,
    })),
    designations: uniqueDesignationOptions(
      parts.designations.map((r) => {
        const companyId = String(r.company_id ?? "");
        return {
          id: String(r.id),
          label: String(r.designation_name ?? r.designation_code ?? r.id),
          companyId,
          companyName: companyNameById.get(companyId) || "",
        };
      }),
    ).map(({ id, label, companyId }) => ({ id, label, companyId })),
    managers: buildReportingManagerOptions(empRows),
    employees: buildEmployeeLookupOptions(empRows),
    shifts: parts.shifts.map((r) => ({
      id: String(r.id),
      label: String(r.shift_name ?? r.shift_code ?? r.id),
    })),
    managementGroups: parts.managementGroups.map((r) => ({
      id: String(r.id),
      label: String(r.group_name ?? r.group_code ?? r.id),
      employmentType: String(r.employment_type ?? "permanent"),
      shiftId: String(r.default_shift_id ?? ""),
    })),
    companies: parts.companies.map((r) => {
      const info = companyInfoFromRow(r);
      return {
        id: String(r.id),
        label: info.name || String(r.company_code ?? r.id),
        code: info.code,
        empPrefix: info.empPrefix,
      };
    }),
  };
}

export type AttendanceFilterOptions = {
  branches: { id: string; label: string; companyId?: string }[];
  departments: { id: string; label: string }[];
  shifts: { id: string; label: string }[];
  managers: { id: string; label: string }[];
  employees: {
    id: string;
    label: string;
    code: string;
    departmentId: string;
    departmentName?: string;
    designation: string;
    managerId: string;
    branchId?: string;
    companyId?: string;
    tags?: string[];
  }[];
};

function attendanceEmployeesFromMaster(rows: HrRow[]): AttendanceFilterOptions["employees"] {
  return rows
    .filter((m) => !m.is_deleted)
    .filter((m) => !isDemoEmployeeCode(String(m.employee_code ?? "")))
    .map((m) => {
      const name =
        [m.first_name, m.last_name].filter(Boolean).join(" ").trim() ||
        String(m.display_name ?? "").trim() ||
        String(m.employee_code ?? m.id);
      const code = String(m.employee_code ?? "");
      return {
        id: String(m.id),
        label: code ? `${name} (${code})` : name,
        code,
        departmentId: String(m.department_id ?? ""),
        departmentName: "",
        designation: String(m.designation ?? m.job_title ?? ""),
        managerId: String(m.reporting_manager_id ?? ""),
        branchId: String(m.branch_id ?? ""),
        companyId: String(m.company_id ?? ""),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Slim options for Attendance filters — employees + branch/dept/shift only.
 * Skips profiles, employment, locations, designations, management groups.
 */
export async function loadAttendanceFilterOptions(): Promise<AttendanceFilterOptions> {
  const cached = peekEmployeeDirectoryCache();
  if (cached?.records?.length) {
    const deptById = new Map(cached.options.departments.map((d) => [d.id, d.label]));
    return {
      branches: cached.options.branches,
      departments: cached.options.departments,
      shifts: cached.options.shifts,
      managers: cached.options.managers,
      employees: cached.records.map((e) => ({
        id: e.id,
        label: e.displayName,
        code: e.employeeCode,
        departmentId: e.departmentId,
        departmentName: e.departmentName || deptById.get(e.departmentId) || "",
        designation: e.designationName,
        managerId: e.reportingManagerId,
        branchId: e.branchId,
        companyId: e.companyId,
        tags: employeeWorkforceTags(e),
      })),
    };
  }

  const [employees, branches, departments, shifts, companies] = await Promise.all([
    listAllPages("/employees"),
    listAllPages("/branches"),
    listAllPages("/departments"),
    listAllPages("/hr/shifts"),
    listAllPages("/companies"),
  ]);

  const empRows = asOptionRows(employees.data);
  const opts = buildDirectoryOptions(empRows as EmployeeMasterRow[], {
    branches: asOptionRows(branches.data),
    departments: asOptionRows(departments.data),
    locations: [],
    designations: [],
    shifts: asOptionRows(shifts.data),
    managementGroups: [],
    companies: asOptionRows(companies.data),
  });

  const companyByBranch = new Map(
    asOptionRows(branches.data).map((r) => [
      String(r.id),
      r.company_id ? String(r.company_id) : undefined,
    ]),
  );
  return {
    branches: opts.branches.map((b) => ({
      id: b.id,
      label: b.label,
      companyId: companyByBranch.get(b.id),
    })),
    departments: opts.departments.map((d) => ({ id: d.id, label: d.label })),
    shifts: opts.shifts,
    managers: opts.managers,
    employees: attendanceEmployeesFromMaster(empRows),
  };
}

/** Fix IndexedDB DOBs corrupted to weekday fragments (e.g. "Wednesday,"). */
function scrubStoredDateOfBirths(): void {
  const all = loadExtensions();
  for (const [employeeId, ext] of Object.entries(all)) {
    const raw = String(ext?.personal?.dateOfBirth ?? "").trim();
    if (!raw) continue;
    const iso = toIsoDate(raw);
    if (iso === raw.slice(0, 10) && /^\d{4}-\d{2}-\d{2}$/.test(raw.slice(0, 10))) {
      continue;
    }
    saveExtension(employeeId, {
      ...ext,
      personal: { ...ext.personal, dateOfBirth: iso },
    });
  }
}

async function fetchEmployeeDirectoryUncached(): Promise<EmployeeDirectoryResult> {
  await ensureEmployeeExtensionsLoaded();
  scrubStoredDateOfBirths();
  purgeLocalDemoEmployees();

  const [
    masters,
    profiles,
    employment,
    branches,
    departments,
    locations,
    designations,
    shifts,
    mgmtGroups,
    companies,
  ] = await Promise.all([
    listAllPages("/employees"),
    listAllPages("/hr/employee-profiles"),
    listAllPages("/hr/employment"),
    listAllPages("/branches"),
    listAllPages("/departments"),
    listAllPages("/locations"),
    listAllPages("/hr/designations"),
    listAllPages("/hr/shifts"),
    listAllPages("/hr/management-groups"),
    listAllPages("/companies"),
  ]);

  const errors: string[] = [];
  if (masters.error) errors.push("Could not load employees");
  if (profiles.error) errors.push("Could not load HR profiles");

  const masterRows = (Array.isArray(masters.data) ? masters.data : []) as HrRow[];
  const empRows = masterRows as EmployeeMasterRow[];
  const options = buildDirectoryOptions(empRows, {
    branches: asOptionRows(branches.data),
    departments: asOptionRows(departments.data),
    locations: asOptionRows(locations.data),
    designations: asOptionRows(designations.data),
    shifts: asOptionRows(shifts.data),
    managementGroups: asOptionRows(mgmtGroups.data),
    companies: asOptionRows(companies.data),
  });
  const profileRows = (Array.isArray(profiles.data) ? profiles.data : []) as HrRow[];
  const employmentRows = (Array.isArray(employment.data) ? employment.data : []) as HrRow[];

  syncSequenceFromCodes(masterRows.map((m) => String(m.employee_code ?? "")));

  const profileByEmployee = new Map<string, HrRow>();
  for (const p of profileRows) profileByEmployee.set(String(p.employee_id), p);

  const employmentByEmployee = new Map<string, HrRow>();
  for (const e of employmentRows) {
    const key = String(e.employee_id);
    if (!employmentByEmployee.has(key)) employmentByEmployee.set(key, e);
  }

  const deptMap = new Map(options.departments.map((d) => [d.id, d.label]));
  const branchMap = new Map(options.branches.map((b) => [b.id, b.label]));
  const employeeNameMap = new Map(options.employees.map((m) => [m.id, m.label.split(" (")[0]]));
  const companyMapFull = new Map<string, CompanyInfo>();
  for (const c of options.companies) {
    companyMapFull.set(c.id, {
      name: c.label,
      code: c.code,
      empPrefix: c.empPrefix,
    });
  }
  publishPrefixMapFromCompanies(options.companies);

  const locationByName = new Map<string, string>();
  for (const loc of options.locations) {
    locationByName.set(loc.label.toLowerCase(), loc.id);
  }

  const extensions = loadExtensions();

  const records = masterRows
    .filter((m) => !m.is_deleted)
    .filter((m) => !isDemoEmployeeCode(String(m.employee_code ?? "")))
    .map((m) => {
      const id = String(m.id);
      const profile = profileByEmployee.get(id);
      const stored = extensions[id];
      const ext = defaultExtension(stored);
      // Hydrate onboarding bank from HR profile when local store is empty
      if (profile) {
        ext.governmentIds = {
          ...ext.governmentIds,
          aadhaar: ext.governmentIds.aadhaar || String(profile.aadhaar_number ?? ""),
          pan: ext.governmentIds.pan || String(profile.pan_number ?? ""),
          uan: ext.governmentIds.uan || String(profile.uan_number ?? ""),
        };
      }
      if (profile && !ext.bank.accountNumber && !ext.bank.ifsc) {
        ext.bank = {
          ...ext.bank,
          bankName: String(profile.bank_name ?? ""),
          accountNumber: String(profile.bank_account_number ?? ""),
          confirmAccountNumber: String(profile.bank_account_number ?? ""),
          ifsc: String(profile.bank_ifsc ?? ""),
          accountHolderName: String(profile.bank_account_holder ?? ""),
        };
      }
      // Hydrate company bank from profile when set and distinct from onboarding store
      if (
        profile &&
        !ext.companyBank.accountNumber &&
        profile.bank_account_number &&
        String(profile.bank_account_number) !== ext.bank.accountNumber
      ) {
        ext.companyBank = {
          ...ext.companyBank,
          bankName: String(profile.bank_name ?? ""),
          accountNumber: String(profile.bank_account_number ?? ""),
          confirmAccountNumber: String(profile.bank_account_number ?? ""),
          ifsc: String(profile.bank_ifsc ?? ""),
          accountHolderName: String(profile.bank_account_holder ?? ""),
        };
      }
      const merged = mergeRow(
        m,
        profile,
        employmentByEmployee.get(id),
        deptMap,
        branchMap,
        employeeNameMap,
        companyMapFull,
        locationByName,
        ext,
      );
      // Persist normalized DOB so Overview never reloads weekday junk from IDB.
      const prevDob = String(stored?.personal?.dateOfBirth ?? "").trim();
      const nextDob = merged.extension.personal.dateOfBirth || "";
      if (nextDob !== prevDob) {
        saveExtension(id, merged.extension);
      }
      return merged;
    });

  // Merge onboarding-activated / locally registered employees (shared HR connector)
  const localEmployees = readJson<EmployeeRecord[]>(LOCAL_EMP_KEY, []).filter(
    (r) => !isDemoEmployeeCode(r.employeeCode),
  );
  const seenIds = new Set(records.map((r) => r.id));
  const seenCodes = new Set(records.map((r) => r.employeeCode));
  for (const loc of localEmployees) {
    if (seenIds.has(loc.id) || seenCodes.has(loc.employeeCode)) continue;
    const stored = extensions[loc.id];
    const ext = hydratePersonalFromLocalRecord(
      defaultExtension(stored ?? loc.extension),
      loc,
    );
    const mgrName =
      (ext.employment.reportingManagerName || "").trim() ||
      (loc.reportingManagerName || "").trim() ||
      "-";
    records.push({
      ...loc,
      companyId: loc.companyId || loc.extension?.employment?.entityId || "",
      companyName: loc.companyName || loc.extension?.employment?.entityName || "-",
      reportingManagerId: ext.employment.reportingManagerId || loc.reportingManagerId || "",
      reportingManagerName: mgrName,
      departmentName: ext.employment.departmentName || loc.departmentName,
      designationName: ext.employment.designationName || loc.designationName,
      branchName: ext.employment.branchName || loc.branchName,
      employmentType: ext.employment.employmentType || loc.employmentType,
      joiningDate: ext.employment.joiningDate || loc.joiningDate,
      lifecycleStatus: ext.employment.lifecycleStatus || loc.lifecycleStatus,
      profilePhotoDataUrl: profilePhotoFromExtension(ext) || loc.profilePhotoDataUrl,
      extension: ext,
    });
    seenIds.add(loc.id);
    seenCodes.add(loc.employeeCode);
  }

  // If an API employee matches an onboarding local record by code, overlay portal
  // extension fields that were saved under the local UUID (manager, photo, docs).
  const localByCode = new Map(localEmployees.map((l) => [l.employeeCode, l]));
  for (let i = 0; i < records.length; i++) {
    const row = records[i]!;
    const local = localByCode.get(row.employeeCode);
    if (!local || local.id === row.id) continue;
    const localExt = extensions[local.id] ?? local.extension;
    if (!localExt) continue;
    const mergedExt = defaultExtension({
      ...row.extension,
      personal: {
        ...row.extension.personal,
        ...localExt.personal,
        profilePhotoDataUrl:
          row.extension.personal.profilePhotoDataUrl ||
          localExt.personal.profilePhotoDataUrl ||
          profilePhotoFromExtension(localExt),
      },
      employment: {
        ...row.extension.employment,
        ...localExt.employment,
        reportingManagerName:
          (row.extension.employment.reportingManagerName || "").trim() ||
          (localExt.employment.reportingManagerName || "").trim() ||
          "",
      },
      governmentIds: {
        ...row.extension.governmentIds,
        ...localExt.governmentIds,
      },
      bank: row.extension.bank.accountNumber ? row.extension.bank : localExt.bank,
      documents:
        row.extension.documents.length > 0 ? row.extension.documents : localExt.documents,
    });
    // Also store under API id so future loads find it
    if (!extensions[row.id]) {
      saveExtension(row.id, mergedExt);
    }
    records[i] = {
      ...row,
      reportingManagerName:
        (mergedExt.employment.reportingManagerName || "").trim() ||
        (row.reportingManagerName || "").trim() ||
        "-",
      profilePhotoDataUrl: profilePhotoFromExtension(mergedExt) || row.profilePhotoDataUrl,
      extension: mergedExt,
    };
  }

  // Backfill contact / email / gender / DOB / manager / photo / gov IDs from onboarding portal
  const onboardingCases = readJson<
    {
      employeeId?: string;
      candidateEmail?: string;
      candidatePhone?: string;
      candidateName?: string;
      reportingManager?: string;
      offerId?: string;
      offerCode?: string;
      candidateId?: string;
      portal?: {
        personal?: {
          phone?: string;
          email?: string;
          personalEmail?: string;
          gender?: string;
          dob?: string;
          firstName?: string;
          lastName?: string;
          middleName?: string;
        };
        governmentIds?: {
          aadhaar?: string;
          pan?: string;
          passport?: string;
          drivingLicense?: string;
          uan?: string;
          esic?: string;
        };
        documents?: { kind?: string; typeCode?: string; fileDataUrl?: string }[];
      };
    }[]
  >("erp_onboarding_cases_v1", []);
  const caseByEmpCode = new Map(
    onboardingCases
      .filter((c) => c.employeeId)
      .map((c) => [String(c.employeeId).toUpperCase(), c]),
  );
  for (let i = 0; i < records.length; i++) {
    const row = records[i]!;
    const caseRow = caseByEmpCode.get(row.employeeCode.toUpperCase());
    if (!caseRow) continue;

    const portalPersonal = caseRow.portal?.personal;
    const portalGov = caseRow.portal?.governmentIds;
    const phoneFromPortal = pickStr(
      portalPersonal?.phone,
      caseRow.candidatePhone,
    );
    const personalEmailFromPortal = pickStr(
      portalPersonal?.personalEmail,
      portalPersonal?.email,
      caseRow.candidateEmail,
    );
    const officialEmailFromPortal = pickStr(
      caseRow.candidateEmail,
      portalPersonal?.email,
    );
    const genderFromPortal = pickStr(portalPersonal?.gender).toLowerCase();
    const dobFromPortal = toDateInput(portalPersonal?.dob);

    const needsManager =
      !(row.reportingManagerName || "").trim() || row.reportingManagerName === "-";
    const needsPhoto = !row.profilePhotoDataUrl;
    const needsPhone = !pickStr(row.mobile, row.extension.personal.mobile);
    const needsOfficialEmail = !pickStr(
      row.officialEmail,
      row.extension.personal.officialEmail,
    );
    const needsPersonalEmail = !pickStr(row.extension.personal.personalEmail);
    const needsGender = !pickStr(row.gender, row.extension.personal.gender);
    const needsDob = !toIsoDate(row.extension.personal.dateOfBirth);
    const needsGov =
      !pickStr(row.extension.governmentIds.aadhaar) ||
      !pickStr(row.extension.governmentIds.pan);

    if (
      !needsManager &&
      !needsPhoto &&
      !needsPhone &&
      !needsOfficialEmail &&
      !needsPersonalEmail &&
      !needsGender &&
      !needsDob &&
      !needsGov
    ) {
      continue;
    }

    const photoDoc = (caseRow.portal?.documents || []).find(
      (d) => d.kind === "photo" || d.typeCode === "DOC-PHOTO",
    );
    const photoUrl = photoDoc?.fileDataUrl;
    const mgr = (caseRow.reportingManager || "").trim();

    const nextExt = defaultExtension({
      ...row.extension,
      personal: {
        ...row.extension.personal,
        firstName: pickStr(
          row.extension.personal.firstName,
          portalPersonal?.firstName,
        ),
        middleName: pickStr(
          row.extension.personal.middleName,
          portalPersonal?.middleName,
        ),
        lastName: pickStr(row.extension.personal.lastName, portalPersonal?.lastName),
        mobile: needsPhone
          ? phoneFromPortal || row.extension.personal.mobile
          : row.extension.personal.mobile,
        officialEmail: needsOfficialEmail
          ? officialEmailFromPortal || row.extension.personal.officialEmail
          : row.extension.personal.officialEmail,
        personalEmail: needsPersonalEmail
          ? personalEmailFromPortal || row.extension.personal.personalEmail
          : row.extension.personal.personalEmail,
        gender: needsGender
          ? genderFromPortal || row.extension.personal.gender
          : row.extension.personal.gender,
        dateOfBirth: needsDob
          ? dobFromPortal || row.extension.personal.dateOfBirth
          : row.extension.personal.dateOfBirth,
        profilePhotoDataUrl:
          row.extension.personal.profilePhotoDataUrl || photoUrl || undefined,
      },
      employment: {
        ...row.extension.employment,
        reportingManagerName:
          (row.extension.employment.reportingManagerName || "").trim() || mgr || "",
      },
      governmentIds: {
        ...row.extension.governmentIds,
        aadhaar:
          row.extension.governmentIds.aadhaar ||
          pickStr(portalGov?.aadhaar).replace(/\D/g, "") ||
          row.extension.governmentIds.aadhaar,
        pan:
          row.extension.governmentIds.pan ||
          pickStr(portalGov?.pan).toUpperCase() ||
          row.extension.governmentIds.pan,
        passport: row.extension.governmentIds.passport || pickStr(portalGov?.passport),
        drivingLicense:
          row.extension.governmentIds.drivingLicense || pickStr(portalGov?.drivingLicense),
        uan: row.extension.governmentIds.uan || pickStr(portalGov?.uan),
        esic: row.extension.governmentIds.esic || pickStr(portalGov?.esic),
      },
      documents:
        row.extension.documents.length > 0
          ? row.extension.documents
          : (caseRow.portal?.documents || [])
              .filter((d) => d.fileDataUrl)
              .map((d, idx) => ({
                id: `onb-doc-${idx}`,
                documentType: d.kind || "other",
                documentNumber: "",
                issueDate: "",
                expiryDate: "",
                fileName: d.kind || "document",
                fileDataUrl: d.fileDataUrl,
                uploadedBy: "Onboarding portal",
                uploadedAt: nowIso(),
                source: "onboarding" as const,
              })),
    });

    saveExtension(row.id, nextExt);
    if (row.employeeCode && row.employeeCode !== row.id) {
      saveExtension(row.employeeCode, nextExt);
    }

    records[i] = {
      ...row,
      mobile: needsPhone && phoneFromPortal ? phoneFromPortal : row.mobile,
      officialEmail:
        needsOfficialEmail && officialEmailFromPortal
          ? officialEmailFromPortal
          : row.officialEmail,
      gender: needsGender && genderFromPortal ? genderFromPortal : row.gender,
      reportingManagerName: needsManager && mgr ? mgr : row.reportingManagerName || "-",
      profilePhotoDataUrl:
        row.profilePhotoDataUrl || profilePhotoFromExtension(nextExt) || photoUrl,
      extension: nextExt,
    };
  }

  return { records, options, errors };
}

export async function loadEmployeeDirectory(): Promise<EmployeeDirectoryResult> {
  const now = Date.now();
  if (directoryCache && now - directoryCache.at < DIRECTORY_CACHE_TTL_MS) {
    return directoryCache.value;
  }
  if (directoryInflight) return directoryInflight;

  directoryInflight = fetchEmployeeDirectoryUncached()
    .then((value) => {
      directoryCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      directoryInflight = null;
    });

  return directoryInflight;
}

function employeeWorkforceTags(r: EmployeeRecord): string[] {
  const raw = [...(r.tags ?? []), ...(r.extension?.tags ?? [])];
  return [
    ...new Set(
      raw
        .map((t) => String(t || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function isClientSideEmployee(r: EmployeeRecord): boolean {
  return employeeWorkforceTags(r).includes("client_side");
}

export function filterEmployees(
  records: EmployeeRecord[],
  query: string,
  filters: EmployeeListFilters,
  meta?: { entityLabelById?: Map<string, string> },
): EmployeeRecord[] {
  const q = query.trim().toLowerCase();
  const entityLabel = filters.entityId
    ? (meta?.entityLabelById?.get(filters.entityId) ?? "").trim()
    : "";
  return records.filter((r) => {
    if (filters.branchId && r.branchId !== filters.branchId) return false;
    if (filters.entityId) {
      if (entityLabel) {
        // Match the Entity the table actually shows (excelEntityCell, derived
        // from employee-code prefix). Stored companyId is unreliable here:
        // bulk import saves every row under one selected legal entity, so a
        // companyId match lets Cache Technologies (CT…) rows through a
        // "Cache Digitech" filter and vice versa.
        if (!entityLabelsMatch(excelEntityCell(r), entityLabel)) return false;
      } else if (
        r.companyId !== filters.entityId &&
        r.extension.employment.entityId !== filters.entityId
      ) {
        return false;
      }
    }
    if (filters.organisation && excelOrganisationCell(r) !== filters.organisation) {
      return false;
    }
    if (filters.deployedAt && deployedAtCell(r) !== filters.deployedAt) {
      return false;
    }
    if (filters.departmentId && r.departmentId !== filters.departmentId) return false;
    if (filters.designation && r.designationName !== filters.designation) return false;
    if (filters.employmentType && r.employmentType !== filters.employmentType) return false;
    if (filters.status) {
      if (filters.status === "inactive") {
        // Ex Employees KPI / filter: inactive + resigned.
        if (r.lifecycleStatus !== "inactive" && r.lifecycleStatus !== "resigned") {
          return false;
        }
      } else if (r.lifecycleStatus !== filters.status) {
        return false;
      }
    }
    if (filters.reportingManagerId && r.reportingManagerId !== filters.reportingManagerId) {
      return false;
    }
    if (filters.location) {
      const locName = (r.locationName || r.extension.employment.location || "").trim();
      if (!locName || locName === "-") return false;
      if (locName.toLowerCase() !== filters.location.toLowerCase()) return false;
    }
    if (filters.gender && r.gender !== filters.gender && r.extension.personal.gender !== filters.gender) {
      return false;
    }
    if (filters.joiningFrom && r.joiningDate && r.joiningDate < filters.joiningFrom) return false;

    if (filters.workforceScope === "client" && !isClientSideEmployee(r)) return false;
    if (filters.workforceScope === "office" && isClientSideEmployee(r)) return false;

    if (!q) return true;
    const hay = [
      r.displayName,
      r.employeeCode,
      r.officialEmail,
      r.mobile,
      r.departmentName,
      r.designationName,
      r.companyName,
      excelEntityCell(r),
      excelOrganisationCell(r),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export function computeEmployeeStats(records: EmployeeRecord[]) {
  const total = records.length;
  const active = records.filter((r) => r.lifecycleStatus === "active").length;
  // Ex-employee KPI includes resigned + inactive.
  const inactive = records.filter(
    (r) => r.lifecycleStatus === "inactive" || r.lifecycleStatus === "resigned",
  ).length;
  const onboarding = records.filter((r) => r.lifecycleStatus === "onboarding").length;
  const probation = records.filter((r) => r.lifecycleStatus === "probation").length;
  const notice = records.filter((r) => r.lifecycleStatus === "notice").length;
  return { total, active, inactive, onboarding, probation, notice };
}

export function getEmployeeById(records: EmployeeRecord[], id: string): EmployeeRecord | undefined {
  return records.find((r) => r.id === id || r.employeeCode === id);
}

export function listActivity(employeeId: string): ActivityEvent[] {
  return readJson<ActivityEvent[]>(ACTIVITY_KEY, []).filter((a) => a.employeeId === employeeId);
}

export function listAudit(employeeId: string): AuditEntry[] {
  return readJson<AuditEntry[]>(AUDIT_KEY, []).filter((a) => a.employeeId === employeeId);
}

export function previewNextEmployeeCode(entityCode?: string, existingCodes?: string[]): string {
  if (entityCode?.trim()) {
    return peekNextEmployeeCodeForEntity(entityCode, existingCodes ?? []);
  }
  return formatEmployeeCode(peekNextEmployeeSequence());
}

/** Preview next ID for a legal entity — serial is independent per company code. */
export async function previewNextEmployeeCodeForEntity(
  entityId: string | undefined,
  entityCode: string | undefined,
): Promise<string> {
  const code = (entityCode || "").trim();
  if (!code) return previewNextEmployeeCode();
  try {
    const { records } = await loadEmployeeDirectory();
    const codes = records
      .filter(
        (r) =>
          !entityId ||
          r.companyId === entityId ||
          r.extension?.employment?.entityId === entityId,
      )
      .map((r) => r.employeeCode)
      .filter(Boolean);
    return peekNextEmployeeCodeForEntity(code, codes);
  } catch {
    return peekNextEmployeeCodeForEntity(code);
  }
}

/** Allocate (consume) the next entity-prefixed employee code for local/complete flows. */
export async function allocateNextEmployeeCodeForEntity(
  entityId: string | undefined,
  entityCode: string | undefined,
): Promise<string> {
  const code = (entityCode || "").trim();
  if (!code) return formatEmployeeCode(peekNextEmployeeSequence());
  try {
    const { records } = await loadEmployeeDirectory();
    const codes = records
      .filter(
        (r) =>
          !entityId ||
          r.companyId === entityId ||
          r.extension?.employment?.entityId === entityId,
      )
      .map((r) => r.employeeCode)
      .filter(Boolean);
    return consumeEmployeeSequenceForEntity(code, codes);
  } catch {
    return consumeEmployeeSequenceForEntity(code);
  }
}

export async function createExistingEmployee(input: {
  firstName: string;
  lastName: string;
  email: string;
  mobile: string;
  joiningDate: string;
  branchId: string;
  departmentId: string;
  designationName: string;
  employmentType?: string;
  employeeCode?: string;
  reportingManagerId?: string;
}): Promise<EmployeeRecord> {
  const masterRes = await apiClient<HrRow>("/employees", {
    method: "POST",
    body: {
      branch_id: input.branchId,
      department_id: input.departmentId,
      first_name: input.firstName,
      last_name: input.lastName,
      email: input.email,
      mobile: input.mobile,
      designation: input.designationName,
      date_of_joining: input.joiningDate,
      employee_code: input.employeeCode || undefined,
      reporting_manager_id: input.reportingManagerId || null,
      bypass_onboarding: true,
    },
  });
  const master = masterRes.data;
  if (!master?.id) throw new Error("Employee create returned no data");

  await apiClient<HrRow>("/hr/employment", {
    method: "POST",
    body: {
      branch_id: input.branchId,
      employee_id: master.id,
      employment_type: input.employmentType || "permanent",
      date_of_joining: input.joiningDate,
      status: "active",
      payroll_eligible: true,
      lifecycle_source: "direct_add",
    },
  }).catch(() => undefined);

  const ext = defaultExtension({
    personal: {
      ...emptyPersonal(),
      firstName: input.firstName,
      lastName: input.lastName,
      officialEmail: input.email,
      mobile: input.mobile,
    },
    employment: {
      ...emptyEmployment(String(master.employee_code ?? input.employeeCode ?? "")),
      joiningDate: input.joiningDate,
      branchId: input.branchId,
      departmentId: input.departmentId,
      designationName: input.designationName,
      employmentType: input.employmentType || "permanent",
      reportingManagerId: input.reportingManagerId || "",
      lifecycleStatus: "active",
    },
  });
  saveExtension(String(master.id), ext);
  appendActivity({
    employeeId: String(master.id),
    type: "created",
    title: "Employee added (light hire)",
    actor: actorLabel(),
  });

  invalidateEmployeeDirectoryCache();

  return {
    id: String(master.id),
    masterVersion: Number(master.version ?? 1),
    employeeCode: String(master.employee_code ?? ""),
    displayName: `${input.firstName} ${input.lastName}`.trim(),
    officialEmail: input.email,
    mobile: input.mobile,
    departmentId: input.departmentId,
    departmentName: "-",
    designationName: input.designationName,
    branchId: input.branchId,
    branchName: "-",
    companyId: "",
    companyName: "-",
    locationId: "",
    locationName: "-",
    reportingManagerId: input.reportingManagerId || "",
    reportingManagerName: "-",
    employmentType: input.employmentType || "permanent",
    joiningDate: input.joiningDate,
    lifecycleStatus: "active",
    gender: "",
    isDeleted: false,
    tags: ext.tags ?? ["office_staff"],
    extension: ext,
  };
}

export async function applyOnboardingPortalToEmployee(
  employeeId: string,
  draft: EmployeeWizardDraft,
): Promise<void> {
  await ensureEmployeeExtensionsLoaded();
  const existing = loadExtensions()[employeeId];
  const codeKey = (draft.employment.employeeCode || "").trim();
  const existingByCode =
    codeKey && codeKey !== employeeId ? loadExtensions()[codeKey] : undefined;
  const base = existing || existingByCode;
  const ext = defaultExtension({
    ...base,
    personal: draft.personal,
    employment: draft.employment,
    governmentIds: draft.governmentIds,
    bank: draft.bank,
    companyBank: base?.companyBank ?? draft.companyBank ?? emptyBank(),
    salary: draft.salary,
    documents: (draft.documents ?? []).map((d) => ({
      ...d,
      source: d.source ?? "onboarding",
    })),
    education: draft.education,
    previousEmployment: draft.previousEmployment,
    createdBy: base?.createdBy ?? "Onboarding",
    updatedBy: "Onboarding",
    updatedAt: nowIso(),
  });
  // Ensure avatar uses photo document when profilePhoto was not set separately
  if (!ext.personal.profilePhotoDataUrl) {
    const fromDoc = profilePhotoFromExtension(ext);
    if (fromDoc) ext.personal.profilePhotoDataUrl = fromDoc;
  }
  saveExtension(employeeId, ext);
  // Also key by Emp Code so directory lookup still finds portal data after activate.
  if (codeKey && codeKey !== employeeId) {
    saveExtension(codeKey, ext);
  }
  invalidateEmployeeDirectoryCache();

  // Keep local employee mirror in sync (directory may serve this row as-is)
  try {
    const locals = readJson<EmployeeRecord[]>(LOCAL_EMP_KEY, []);
    const idx = locals.findIndex(
      (e) => e.id === employeeId || e.employeeCode === draft.employment.employeeCode,
    );
    if (idx >= 0) {
      const prev = locals[idx]!;
      locals[idx] = {
        ...prev,
        displayName:
          [draft.personal.firstName, draft.personal.middleName, draft.personal.lastName]
            .filter(Boolean)
            .join(" ")
            .trim() || prev.displayName,
        officialEmail: draft.personal.officialEmail || prev.officialEmail,
        mobile: draft.personal.mobile || prev.mobile,
        gender: draft.personal.gender || prev.gender,
        departmentName: draft.employment.departmentName || prev.departmentName,
        designationName: draft.employment.designationName || prev.designationName,
        branchName: draft.employment.branchName || prev.branchName,
        reportingManagerId: draft.employment.reportingManagerId || prev.reportingManagerId,
        reportingManagerName:
          (draft.employment.reportingManagerName || "").trim() ||
          prev.reportingManagerName ||
          "-",
        employmentType: draft.employment.employmentType || prev.employmentType,
        joiningDate: draft.employment.joiningDate || prev.joiningDate,
        lifecycleStatus: draft.employment.lifecycleStatus || prev.lifecycleStatus,
        profilePhotoDataUrl: profilePhotoFromExtension(ext) || prev.profilePhotoDataUrl,
        extension: ext,
      };
      writeJson(LOCAL_EMP_KEY, locals);
    }
  } catch {
    /* ignore */
  }

  // Best-effort: push contact / gender / DOB to API master + profile when we have a UUID.
  const looksLikeUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(employeeId);
  if (looksLikeUuid) {
    try {
      const masterRes = await resourceService.get<HrRow>("/employees", employeeId).catch(() => null);
      const master = masterRes?.data;
      if (master?.id) {
        await resourceService
          .update("/employees", employeeId, {
            version: Number(master.version ?? 1),
            first_name: draft.personal.firstName || master.first_name,
            last_name: draft.personal.lastName || master.last_name,
            middle_name: draft.personal.middleName || master.middle_name || null,
            email:
              draft.personal.officialEmail ||
              draft.personal.personalEmail ||
              master.email,
            mobile: draft.personal.mobile || master.mobile,
            gender: draft.personal.gender || master.gender || null,
          })
          .catch(() => undefined);
      }

      const profiles = await listAllPages("/hr/employee-profiles").catch(() => ({
        data: [] as HrRow[],
      }));
      const profile = (Array.isArray(profiles.data) ? profiles.data : []).find(
        (p) => String(p.employee_id) === employeeId,
      );
      if (profile?.id) {
        await resourceService
          .update("/hr/employee-profiles", String(profile.id), {
            version: Number(profile.version ?? 1),
            date_of_birth: draft.personal.dateOfBirth || profile.date_of_birth || null,
            gender: draft.personal.gender || profile.gender || null,
            marital_status: draft.personal.maritalStatus || profile.marital_status || null,
            nationality: draft.personal.nationality || profile.nationality || null,
            blood_group: draft.personal.bloodGroup || profile.blood_group || null,
            emergency_contact_name:
              draft.personal.emergency.name || profile.emergency_contact_name || null,
            emergency_contact_mobile:
              draft.personal.emergency.phone || profile.emergency_contact_mobile || null,
            personal_email:
              draft.personal.personalEmail || profile.personal_email || null,
            permanent_address_json:
              addressToJson(draft.personal.permanentAddress) ||
              profile.permanent_address_json ||
              null,
            current_address_json:
              addressToJson(draft.personal.currentAddress) ||
              profile.current_address_json ||
              null,
            aadhaar_number: draft.governmentIds.aadhaar || profile.aadhaar_number || null,
            pan_number: draft.governmentIds.pan || profile.pan_number || null,
            uan_number: draft.governmentIds.uan || profile.uan_number || null,
            bank_account_number: draft.bank.accountNumber || profile.bank_account_number || null,
            bank_ifsc: draft.bank.ifsc || profile.bank_ifsc || null,
            bank_name: draft.bank.bankName || profile.bank_name || null,
            bank_account_holder:
              draft.bank.accountHolderName || profile.bank_account_holder || null,
          })
          .catch(() => undefined);
      } else if (draft.employment.branchId) {
        await apiClient("/hr/employee-profiles", {
          method: "POST",
          body: {
            branch_id: draft.employment.branchId,
            employee_id: employeeId,
            date_of_birth: draft.personal.dateOfBirth || null,
            gender: draft.personal.gender || null,
            marital_status: draft.personal.maritalStatus || null,
            nationality: draft.personal.nationality || null,
            blood_group: draft.personal.bloodGroup || null,
            emergency_contact_name: draft.personal.emergency.name || null,
            emergency_contact_mobile: draft.personal.emergency.phone || null,
            personal_email: draft.personal.personalEmail || null,
            permanent_address_json: addressToJson(draft.personal.permanentAddress),
            current_address_json: addressToJson(draft.personal.currentAddress),
            aadhaar_number: draft.governmentIds.aadhaar || null,
            pan_number: draft.governmentIds.pan || null,
            uan_number: draft.governmentIds.uan || null,
            bank_account_number: draft.bank.accountNumber || null,
            bank_ifsc: draft.bank.ifsc || null,
            bank_name: draft.bank.bankName || null,
            bank_account_holder: draft.bank.accountHolderName || null,
            status: draft.employment.lifecycleStatus || "active",
          },
        }).catch(() => undefined);
      }
    } catch {
      /* local extension remains source of truth for directory */
    }
  }

  appendActivity({
    employeeId,
    type: "onboarding_imported",
    title: "Onboarding portal details imported",
    actor: actorLabel(),
  });
}

export function findOnboardingLinkedCaseId(employeeCode: string): string | null {
  try {
    const list = readJson<{ employeeCode: string; caseId: string }[]>(
      "erp_onboarding_activated_employees_v1",
      [],
    );
    return list.find((x) => x.employeeCode === employeeCode)?.caseId ?? null;
  } catch {
    return null;
  }
}

function findOnboardingCaseForEmployee(employeeCode: string): {
  id?: string;
  employeeId?: string;
  offerId?: string;
  offerCode?: string;
  candidateId?: string;
} | null {
  const cases = readJson<
    {
      id?: string;
      employeeId?: string;
      offerId?: string;
      offerCode?: string;
      candidateId?: string;
    }[]
  >("erp_onboarding_cases_v1", []);
  const linkedCaseId = findOnboardingLinkedCaseId(employeeCode);
  return (
    cases.find((c) => linkedCaseId && c.id === linkedCaseId) ||
    cases.find(
      (c) => String(c.employeeId || "").toUpperCase() === employeeCode.toUpperCase(),
    ) ||
    null
  );
}

/**
 * Pull Aadhaar / PAN from the BG document portal into an employee who is missing Gov IDs
 * (onboarding no longer collects them — they live on the BG check portal).
 */
export async function backfillEmployeeGovernmentIdsFromBg(
  record: EmployeeRecord,
): Promise<EmployeeRecord> {
  const hasAadhaar = Boolean(pickStr(record.extension.governmentIds.aadhaar));
  const hasPan = Boolean(pickStr(record.extension.governmentIds.pan));
  if (hasAadhaar && hasPan) return record;

  const caseRow = findOnboardingCaseForEmployee(record.employeeCode);
  if (!caseRow) return record;

  const { resolveBgGovernmentIds } = await import("@/services/bg-check-portal-service");
  const bgGov = await resolveBgGovernmentIds({
    offerId: caseRow.offerId,
    offerCode: caseRow.offerCode,
    candidateId: caseRow.candidateId,
  });
  if (!bgGov.aadhaar && !bgGov.pan) return record;

  const nextGov = {
    ...record.extension.governmentIds,
    aadhaar: record.extension.governmentIds.aadhaar || bgGov.aadhaar,
    pan: record.extension.governmentIds.pan || bgGov.pan,
  };
  const nextExt = defaultExtension({
    ...record.extension,
    governmentIds: nextGov,
    updatedAt: nowIso(),
    updatedBy: "BG portal backfill",
  });
  saveExtension(record.id, nextExt);
  if (record.employeeCode && record.employeeCode !== record.id) {
    saveExtension(record.employeeCode, nextExt);
  }
  invalidateEmployeeDirectoryCache();

  // Best-effort persist onto HR profile
  if (record.profileId) {
    await resourceService
      .update("/hr/employee-profiles", record.profileId, {
        version: record.profileVersion,
        aadhaar_number: nextGov.aadhaar || null,
        pan_number: nextGov.pan || null,
      })
      .catch(() => undefined);
  }

  return { ...record, extension: nextExt };
}

/** Load BG-check portal uploads linked to this employee (via onboarding offer / candidate). */
export async function loadBgDocumentsForEmployee(
  employeeCode: string,
): Promise<
  {
    id: string;
    kind: string;
    label: string;
    fileName: string;
    mimeType: string;
    fileDataUrl: string;
  }[]
> {
  const caseRow = findOnboardingCaseForEmployee(employeeCode);
  if (!caseRow) return [];
  const { fetchBgDocumentsForCandidate } = await import("@/services/bg-check-portal-service");
  return fetchBgDocumentsForCandidate({
    offerId: caseRow.offerId,
    offerCode: caseRow.offerCode,
    candidateId: caseRow.candidateId,
  });
}

export async function createEmployeeFromWizard(
  draft: EmployeeWizardDraft,
  options: EmployeeDirectoryOptions,
): Promise<EmployeeRecord> {
  void options;
  const firstName = draft.personal.firstName.trim();
  const lastName = draft.personal.lastName.trim();
  const email = draft.personal.officialEmail.trim();
  const mobile = draft.personal.mobile.trim();
  const joiningDate = draft.employment.joiningDate;
  const branchId = draft.employment.branchId;
  const departmentId = draft.employment.departmentId;
  const designationName = draft.employment.designationName || "Staff";
  const employmentType = draft.employment.employmentType || "permanent";
  const managementGroupId = draft.employment.managementGroupId || undefined;
  const employeeCode = draft.employment.employeeCode || undefined;
  const reportingManagerId = draft.employment.reportingManagerId || undefined;

  const masterRes = await apiClient<HrRow>("/employees", {
    method: "POST",
    body: {
      company_id: draft.employment.entityId || undefined,
      branch_id: branchId,
      department_id: departmentId,
      first_name: firstName,
      last_name: lastName,
      email,
      mobile,
      designation: designationName,
      date_of_joining: joiningDate,
      employee_code: employeeCode,
      reporting_manager_id: reportingManagerId || null,
      bypass_onboarding: true,
    },
  });
  const master = masterRes.data;
  if (!master?.id) throw new Error("Employee create returned no data");
  const employeeId = String(master.id);

  await apiClient<HrRow>("/hr/employment", {
    method: "POST",
    body: {
      branch_id: branchId,
      employee_id: employeeId,
      employment_type: employmentType,
      date_of_joining: joiningDate,
      status: draft.employment.lifecycleStatus || "active",
      payroll_eligible: true,
      lifecycle_source: "direct_add",
      management_group_id: managementGroupId || null,
      work_location_text: draft.employment.location || null,
      probation_period_days: draft.employment.probationPeriodDays
        ? Number(draft.employment.probationPeriodDays)
        : null,
    },
  }).catch(() => undefined);

  const educationPayload = draft.education
    .filter((e) => e.degree.trim() || e.institution.trim())
    .map(({ id: _id, ...rest }) => rest);
  const previousPayload = draft.previousEmployment
    .filter((e) => e.company.trim() || e.designation.trim())
    .map(({ id: _id, ...rest }) => rest);

  const profileRes = await apiClient<HrRow>("/hr/employee-profiles", {
    method: "POST",
    body: {
      branch_id: branchId,
      employee_id: employeeId,
      date_of_birth: draft.personal.dateOfBirth || null,
      gender: draft.personal.gender || null,
      marital_status: draft.personal.maritalStatus || null,
      nationality: draft.personal.nationality || null,
      blood_group: draft.personal.bloodGroup || null,
      emergency_contact_name: draft.personal.emergency.name || null,
      emergency_contact_mobile: draft.personal.emergency.phone || null,
      permanent_address_json: addressToJson(draft.personal.permanentAddress),
      current_address_json: addressToJson(draft.personal.currentAddress),
      aadhaar_number: draft.governmentIds.aadhaar || null,
      pan_number: draft.governmentIds.pan || null,
      uan_number: draft.governmentIds.uan || null,
      bank_account_number: draft.bank.accountNumber || null,
      bank_ifsc: draft.bank.ifsc || null,
      bank_name: draft.bank.bankName || null,
      bank_account_holder: draft.bank.accountHolderName || null,
      status: draft.employment.lifecycleStatus || "active",
    },
  }).catch(() => null);

  const createTags = ["office_staff"];
  if (profileRes?.data?.id && (educationPayload.length || previousPayload.length || createTags.length)) {
    await resourceService
      .update("/hr/employee-profiles", String(profileRes.data.id), {
        version: Number(profileRes.data.version ?? 1),
        education_json: educationPayload.length ? educationPayload : undefined,
        skills_json: mergeSkillsJsonWithTags(previousPayload, createTags),
      })
      .catch(() => undefined);
  }

  const ext = defaultExtension({
    personal: draft.personal,
    employment: {
      ...draft.employment,
      employeeCode: String(master.employee_code ?? employeeCode ?? ""),
      designationName,
      employmentType,
      lifecycleStatus: draft.employment.lifecycleStatus || "active",
    },
    governmentIds: draft.governmentIds,
    bank: draft.bank,
    companyBank: draft.companyBank ?? emptyBank(),
    salary: draft.salary,
    documents: draft.documents,
    tags: createTags,
    education: draft.education,
    previousEmployment: draft.previousEmployment,
  });
  saveExtension(employeeId, ext);
  appendActivity({
    employeeId,
    type: "created",
    title: "Employee added (HR direct hire - no invitation)",
    actor: actorLabel(),
  });

  invalidateEmployeeDirectoryCache();

  return {
    id: employeeId,
    masterVersion: Number(master.version ?? 1),
    profileId: profileRes?.data?.id ? String(profileRes.data.id) : undefined,
    profileVersion: profileRes?.data?.version
      ? Number(profileRes.data.version)
      : undefined,
    employeeCode: String(master.employee_code ?? ""),
    displayName: `${firstName} ${lastName}`.trim(),
    officialEmail: email,
    mobile,
    departmentId,
    departmentName: draft.employment.departmentName || "-",
    designationName,
    branchId,
    branchName: draft.employment.branchName || "-",
    companyId: "",
    companyName: "-",
    locationId: draft.employment.locationId || "",
    locationName: draft.employment.location || "-",
    reportingManagerId: reportingManagerId || "",
    reportingManagerName: draft.employment.reportingManagerName || "-",
    employmentType,
    joiningDate,
    lifecycleStatus: draft.employment.lifecycleStatus || "active",
    gender: draft.personal.gender,
    isDeleted: false,
    tags: ext.tags ?? ["office_staff"],
    extension: ext,
  };
}

export async function updateEmployeeRecord(  record: EmployeeRecord,
  patch: Partial<EmployeeWizardDraft>,
): Promise<void> {
  const nextExt: EmployeeExtension = {
    ...record.extension,
    personal: patch.personal ? { ...record.extension.personal, ...patch.personal } : record.extension.personal,
    employment: patch.employment
      ? { ...record.extension.employment, ...patch.employment }
      : record.extension.employment,
    governmentIds: patch.governmentIds
      ? { ...record.extension.governmentIds, ...patch.governmentIds }
      : record.extension.governmentIds,
    bank: patch.bank ? { ...record.extension.bank, ...patch.bank } : record.extension.bank,
    companyBank: patch.companyBank
      ? { ...record.extension.companyBank, ...patch.companyBank }
      : (record.extension.companyBank ?? emptyBank()),
    salary: patch.salary ? { ...record.extension.salary, ...patch.salary } : record.extension.salary,
    documents: patch.documents ?? record.extension.documents,
    education: patch.education ?? record.extension.education ?? [],
    previousEmployment: patch.previousEmployment ?? record.extension.previousEmployment ?? [],
    updatedBy: actorLabel(),
    updatedAt: nowIso(),
  };

  const auditFields: (keyof EmployeeWizardDraft)[] = [
    "personal",
    "employment",
    "governmentIds",
    "bank",
    "companyBank",
    "salary",
  ];
  for (const field of auditFields) {
    if (patch[field]) {
      appendAudit({
        employeeId: record.id,
        field,
        oldValue: JSON.stringify(record.extension[field]),
        newValue: JSON.stringify(nextExt[field]),
        changedBy: actorLabel(),
      });
    }
  }

  saveExtension(record.id, nextExt);

  await apiClient<HrRow>(`/employees/${record.id}`, {
    method: "PUT",
    body: {
      version: record.masterVersion,
      first_name: nextExt.personal.firstName,
      last_name: nextExt.personal.lastName,
      email: nextExt.personal.officialEmail,
      mobile: nextExt.personal.mobile,
      designation: nextExt.employment.designationName,
      date_of_joining: nextExt.employment.joiningDate || undefined,
      branch_id: nextExt.employment.branchId || record.branchId,
      department_id: nextExt.employment.departmentId || record.departmentId,
      reporting_manager_id: nextExt.employment.reportingManagerId || null,
      status:
        nextExt.employment.lifecycleStatus === "archived"
          ? "archived"
          : nextExt.employment.lifecycleStatus,
    },
  });

  if (record.profileId) {
    await resourceService.update("/hr/employee-profiles", record.profileId, {
      version: record.profileVersion,
      date_of_birth: nextExt.personal.dateOfBirth || null,
      gender: nextExt.personal.gender || null,
      marital_status: nextExt.personal.maritalStatus || null,
      nationality: nextExt.personal.nationality || null,
      blood_group: nextExt.personal.bloodGroup || null,
      emergency_contact_name: nextExt.personal.emergency.name || null,
      emergency_contact_mobile: nextExt.personal.emergency.phone || null,
      permanent_address_json: addressToJson(nextExt.personal.permanentAddress),
      current_address_json: addressToJson(nextExt.personal.currentAddress),
      aadhaar_number: nextExt.governmentIds.aadhaar || null,
      pan_number: nextExt.governmentIds.pan || null,
      uan_number: nextExt.governmentIds.uan || null,
      bank_account_number: nextExt.bank.accountNumber || null,
      bank_ifsc: nextExt.bank.ifsc || null,
      bank_name: nextExt.bank.bankName || null,
      bank_account_holder: nextExt.bank.accountHolderName || null,
      education_json: nextExt.education.map((entry) => {
        const education = { ...entry };
        delete education.id;
        return education;
      }),
      skills_json: mergeSkillsJsonWithTags(
        nextExt.previousEmployment,
        nextExt.tags ?? [],
        nextExt.employment.deployedAt,
      ),
      status: nextExt.employment.lifecycleStatus,
    }).catch(() => undefined);
  }

  if (record.employmentId && patch.employment) {
    const ctc = Number(nextExt.salary.ctc);
    const employmentStatus = {
      active: "active",
      onboarding: "onboarding",
      probation: "probation",
      notice: "notice_period",
      resigned: "separated",
      archived: "ex_employee",
      inactive: "ended",
    }[nextExt.employment.lifecycleStatus];
    await resourceService
      .update("/hr/employment", record.employmentId, {
        version: record.employmentVersion,
        employment_type: nextExt.employment.employmentType,
        confirmation_date: nextExt.employment.confirmationDate || null,
        work_location_text: nextExt.employment.location || null,
        management_group_id: uuidOrNull(nextExt.employment.managementGroupId),
        ctc_amount: Number.isFinite(ctc) && ctc > 0 ? ctc : null,
        status: employmentStatus,
      })
      .catch(() => undefined);
  }

  appendActivity({
    employeeId: record.id,
    type: "updated",
    title: "Employee profile updated",
    actor: actorLabel(),
  });
  invalidateEmployeeDirectoryCache();
}

export async function setEmployeeLifecycleStatus(
  record: EmployeeRecord,
  status: EmployeeRecord["lifecycleStatus"],
  activityTitle: string,
): Promise<void> {
  const ext = {
    ...record.extension,
    employment: { ...record.extension.employment, lifecycleStatus: status },
    updatedBy: actorLabel(),
    updatedAt: nowIso(),
  };
  saveExtension(record.id, ext);

  // Master employee statuses (DB check): draft|onboarding|active|probation|on_leave|
  // notice_period|resigned|terminated|ex_employee
  const masterStatus =
    status === "archived"
      ? "ex_employee"
      : status === "notice"
        ? "notice_period"
        : status === "inactive"
          ? "ex_employee"
          : status;

  await apiClient<HrRow>(`/employees/${record.id}`, {
    method: "PUT",
    body: {
      version: record.masterVersion,
      status: masterStatus,
    },
  });

  if (record.employmentId) {
    const employmentStatus = {
      active: "active",
      onboarding: "onboarding",
      probation: "probation",
      notice: "notice_period",
      resigned: "separated",
      archived: "ex_employee",
      inactive: "ended",
    }[status];
    if (employmentStatus) {
      await resourceService
        .update("/hr/employment", record.employmentId, {
          version: record.employmentVersion,
          status: employmentStatus,
        })
        .catch(() => undefined);
    }
  }

  appendActivity({
    employeeId: record.id,
    type: "status",
    title: activityTitle,
    detail: status,
    actor: actorLabel(),
  });
  invalidateEmployeeDirectoryCache();
}

export async function bulkUpdateEmployees(
  records: EmployeeRecord[],
  patch: Partial<EmployeeExtension["employment"]>,
): Promise<void> {
  for (const record of records) {
    await updateEmployeeRecord(record, {
      employment: { ...record.extension.employment, ...patch },
    });
  }
}

function exportStatusLabel(status: EmployeeRecord["lifecycleStatus"]): string {
  switch (status) {
    case "active":
      return "Active";
    case "onboarding":
      return "Pending Join";
    case "probation":
      return "Probation";
    case "notice":
      return "Notice Period";
    case "resigned":
      return "Resigned";
    case "inactive":
      return "Ex Employee";
    case "archived":
      return "Archived";
    default:
      return status;
  }
}

function flattenAddress(a: EmployeeRecord["extension"]["personal"]["currentAddress"]): string {
  if (!a) return "";
  return [a.line1, a.line2, a.city, a.state, a.country, a.pincode]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

function dashless(value?: string | null): string {
  const v = String(value ?? "").trim();
  return v === "-" ? "" : v;
}

function labelOrBlank(label: string): string {
  return label === "-" ? "" : label;
}

/**
 * Full employee export rows — every field the list/detail holds, in the same
 * header names the Import drawer understands, so the file can be re-imported.
 * Dates are dd-mm-yyyy; phone/ID/account numbers stay text (no Excel mangling).
 */
export function buildEmployeeExportRows(records: EmployeeRecord[]): SpreadsheetRow[] {
  return records.map((r, i) => {
    const p = r.extension.personal;
    const e = r.extension.employment;
    const g = r.extension.governmentIds;
    const bank = r.extension.bank;
    const companyBank = r.extension.companyBank;
    const sal = r.extension.salary;
    const esic = String(g?.esic ?? "").trim();
    return {
      SNo: i + 1,
      Status: exportStatusLabel(r.lifecycleStatus),
      Tag: workforceTagLabel(r),
      "EMPLOYEE ID": r.employeeCode,
      NAME: r.displayName,
      "First Name": p.firstName || "",
      "Middle Name": p.middleName || "",
      "Last Name": p.lastName || "",
      Entity: excelEntityCell(r),
      Organisation: excelOrganisationCell(r),
      "Deployed At": deployedAtCell(r),
      "Base Location": dashless(r.locationName) || e.location || "",
      Branch: dashless(r.branchName) || e.branchName || "",
      Designation: r.designationName || e.designationName || "",
      Department: r.departmentName || e.departmentName || "",
      "Reporting Manager":
        dashless(r.reportingManagerName) || e.reportingManagerName || "",
      "Employment Type": labelOrBlank(
        formatEmploymentTypeLabel(r.employmentType || e.employmentType),
      ),
      DOJ: formatDateDdMmYyyy(r.joiningDate || e.joiningDate),
      "Confirmation Date": formatDateDdMmYyyy(e.confirmationDate),
      "Probation Period (Days)": e.probationPeriodDays || "",
      Grade: e.grade || "",
      "Job Level": e.jobLevel || "",
      Shift: e.shiftName || "",
      "Management Group": e.managementGroupName || "",
      "Leave Policy": e.leavePolicyName || "",
      "Emp. Contact No.": r.mobile || p.mobile || "",
      "Alternate Mobile": p.alternateMobile || "",
      "Email id": p.personalEmail || "",
      "cache email id": r.officialEmail || p.officialEmail || "",
      Gender: r.gender || p.gender || "",
      DOB: formatDateDdMmYyyy(p.dateOfBirth),
      "Marital Status": p.maritalStatus || "",
      "Blood Group": p.bloodGroup || "",
      Nationality: p.nationality || "",
      "Fathers name": p.fatherName || "",
      "Family Member Name": p.emergency?.name || "",
      Relation: labelOrBlank(formatRelationshipLabel(p.emergency?.relationship)),
      "Contact No.": p.emergency?.phone || "",
      "Current Address": flattenAddress(p.currentAddress),
      "Permanent Address": flattenAddress(p.permanentAddress),
      Aadhaar: g?.aadhaar || "",
      PAN: g?.pan || "",
      "UAN No": g?.uan || "",
      ESI: esic || (sal?.esi ? "Yes" : "No"),
      Passport: g?.passport || "",
      "Driving License": g?.drivingLicense || "",
      "Voter ID": g?.voterId || "",
      "Bank Name": bank?.bankName || "",
      "Personal Account Number": bank?.accountNumber || "",
      "IFSC Code": bank?.ifsc || "",
      "Bank Account Holder": bank?.accountHolderName || "",
      "Bank Branch": bank?.branchName || "",
      "Salary Bank Name": companyBank?.bankName || "",
      "Salary Account Num": companyBank?.accountNumber || "",
      "Salary IFSC Code": companyBank?.ifsc || "",
      "Salary Bank Branch": companyBank?.branchName || "",
      CTC: sal?.ctc || "",
      "Basic Salary": sal?.basicSalary || "",
      "Salary Structure": sal?.salaryStructure || "",
      PF: sal?.pf ? "Yes" : "No",
      "Professional Tax": sal?.professionalTax ? "Yes" : "No",
      "Income Tax Regime": sal?.incomeTaxRegime || "",
      "Payroll Group": sal?.payrollGroup || "",
      Education: (r.extension.education ?? [])
        .map((ed) =>
          [ed.degree, ed.institution, ed.year].map((v) => String(v ?? "").trim()).filter(Boolean).join(", "),
        )
        .filter(Boolean)
        .join("; "),
      "Previous Employment": (r.extension.previousEmployment ?? [])
        .map((pe) =>
          [pe.company, pe.designation].map((v) => String(v ?? "").trim()).filter(Boolean).join(", "),
        )
        .filter(Boolean)
        .join("; "),
    };
  });
}

/** Download employees as a real .xlsx (proper Excel format, all fields). */
export async function exportEmployeesExcel(
  records: EmployeeRecord[],
  filename: string,
): Promise<void> {
  await downloadXlsx(filename, [
    { name: "Employees", rows: buildEmployeeExportRows(records) },
  ]);
}

export function exportEmployeesCsv(records: EmployeeRecord[]): string {
  const rows = buildEmployeeExportRows(records);
  if (!rows.length) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = rows.map((row) => headers.map((h) => esc(row[h])).join(","));
  // BOM + CRLF so Excel (incl. semicolon-locale) opens it cleanly.
  return "\uFEFF" + [headers.map(esc).join(","), ...lines].join("\r\n");
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export const MAX_PHOTO_BYTES = 300 * 1024;
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const ALLOWED_DOC_TYPES = ["application/pdf", "image/png", "image/jpeg"];

export function uniquenessSnapshot(records: EmployeeRecord[]) {
  return records.map((r) => ({
    id: r.id,
    employeeCode: r.employeeCode,
    officialEmail: r.officialEmail,
    mobile: r.mobile,
    pan: r.extension.governmentIds.pan,
    aadhaar: r.extension.governmentIds.aadhaar,
  }));
}
