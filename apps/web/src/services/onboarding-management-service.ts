/**
 * Enterprise Digital Onboarding service.
 * Rich case/portal/checklist data lives in localStorage; recruitment offers/API
 * onboarding rows are merged when available.
 */

import { newUuid } from "@/lib/uuid";
import { ApiClientError, apiClient, resourceService } from "@/services/api-client";
import { sendEmailCompose } from "@/services/email-notification-service";
import { getShareableOrigin } from "@/utils/env";
import {
  listLocalEmployees,
  registerLocalEmployee,
  updateLocalEmployeeLifecycle,
} from "@/services/hr-master-connector";
import { applyOnboardingPortalToEmployee } from "@/services/employee-management-service";
import {
  fetchBgDocumentsForCandidate,
  resolveBgGovernmentIds,
} from "@/services/bg-check-portal-service";
import { loadRecruitmentOverview, type RecruitmentRow } from "@/services/recruitment-service";
import { portalToWizardDraft } from "@/lib/onboarding-to-employee";
import { isJoiningDateReached } from "@/lib/onboarding-workflow";
import { employmentDurationKind } from "@/config/hr-master-options";
import {
  allocateNextEmployeeCodeForEntity,
  previewNextEmployeeCode,
} from "@/services/employee-management-service";
import { listEntityOptions } from "@/services/hr-setup-service";
import {
  clearAllSignedPolicyDocs,
  saveSignedPolicyDocsForCase,
  stripSignedDocPayloads,
} from "@/lib/onboarding-signed-docs-store";
import {
  clearAllPortalFilePayloads,
  mergePortalFilePayloads,
  savePortalFilePayloads,
} from "@/lib/onboarding-portal-files-store";
import { migrateSignedPolicyStampFormat } from "@/lib/migrate-signed-policy-stamps";
import { devError, devWarn } from "@/lib/dev-log";
import { timingSafeEqual } from "@/lib/timing-safe";
import {
  DEFAULT_MANAGER_CHECKLIST,
  POST_JOIN_HR_CHECKLIST,
  emptyEducationMarks,
  emptyPortal,
  PORTAL_STEPS,
  type ChecklistItem,
  type InvitationChannel,
  type OnboardingAuditEntry,
  type OnboardingCase,
  type OnboardingCaseStatus,
  type DocumentKind,
  type OnboardingDocument,
  type OnboardingFilters,
  type SignedPolicyDocument,
  type PortalPayload,
  type PortalStepId,
  type StartOnboardingInput,
} from "@/types/onboarding-management";

const CASES_KEY = "erp_onboarding_cases_v1";
const AUDIT_KEY = "erp_onboarding_audit_v1";
const SEQ_KEY = "erp_onboarding_seq_v1";
const PORTAL_SESSION_KEY = "erp_onboarding_portal_session_v1";
const LOCAL_RESET_KEY = "erp_onboarding_local_reset_20260831";
const INVITE_EXPIRY_DEFAULT_DAYS = 14;
export const ONBOARDING_TERMS_VERSION = "v1";

const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

export type PortalSession = {
  token: string;
  email: string;
  caseId: string;
};

/** Readable auto password, e.g. Onb-k7mP2xQw9A */
export function generatePortalPassword(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let body = "";
  for (const b of bytes) body += PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length];
  return `Onb-${body}`;
}

function ensureInvitationCredentials(
  invitation: OnboardingCase["invitation"] | undefined,
  email: string,
): NonNullable<OnboardingCase["invitation"]> {
  const loginEmail = (invitation?.loginEmail || email || "").trim();
  return {
    token: invitation?.token || newUuid().replace(/-/g, "").slice(0, 16),
    sentAt: invitation?.sentAt || "",
    expiresAt: invitation?.expiresAt || new Date().toISOString(),
    channel: invitation?.channel || "email",
    resendCount: invitation?.resendCount ?? 0,
    lastChannel: invitation?.lastChannel,
    loginEmail,
    portalPassword: invitation?.portalPassword || generatePortalPassword(),
  };
}

function normalizeApiCase(raw: Record<string, unknown>): OnboardingCase | null {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? "");
  if (!id) return null;
  const portal = (raw.portal as PortalPayload) || emptyPortal("", "", "");
  const invitation = raw.invitation as OnboardingCase["invitation"] | undefined;
  return refreshCaseDerived({
    id,
    caseCode: String(raw.caseCode ?? raw.case_code ?? ""),
    candidateId: String(raw.candidateId ?? raw.candidate_id ?? ""),
    candidateName: String(raw.candidateName ?? raw.candidate_name ?? ""),
    candidateEmail: String(raw.candidateEmail ?? raw.candidate_email ?? ""),
    candidatePhone: String(raw.candidatePhone ?? raw.candidate_phone ?? ""),
    offerId: String(raw.offerId ?? ""),
    offerCode: String(raw.offerCode ?? ""),
    joiningDate: String(raw.joiningDate ?? ""),
    entityId: raw.entityId != null ? String(raw.entityId) : undefined,
    entityName: raw.entityName != null ? String(raw.entityName) : undefined,
    department: String(raw.department ?? ""),
    designation: String(raw.designation ?? ""),
    reportingManager: String(raw.reportingManager ?? ""),
    branch: String(raw.branch ?? ""),
    branchId: raw.branchId != null ? String(raw.branchId) : undefined,
    shift: String(raw.shift ?? ""),
    leavePolicy: String(raw.leavePolicy ?? ""),
    employmentType: String(raw.employmentType ?? ""),
    probationPeriodDays:
      raw.probationPeriodDays != null
        ? String(raw.probationPeriodDays)
        : raw.probation_period_days != null
          ? String(raw.probation_period_days)
          : "",
    trainingDurationDays:
      raw.trainingDurationDays != null
        ? String(raw.trainingDurationDays)
        : raw.training_duration_days != null
          ? String(raw.training_duration_days)
          : "",
    managementGroupId: raw.managementGroupId != null ? String(raw.managementGroupId) : undefined,
    managementGroupName:
      raw.managementGroupName != null ? String(raw.managementGroupName) : undefined,
    employeeId: raw.employeeId != null ? String(raw.employeeId) : undefined,
    employeeIdMode: raw.employeeIdMode === "manual" ? "manual" : raw.employeeIdMode === "auto" ? "auto" : undefined,
    assignedEmployeeCode:
      raw.assignedEmployeeCode != null && String(raw.assignedEmployeeCode).trim()
        ? String(raw.assignedEmployeeCode).trim().toUpperCase()
        : undefined,
    buddy: raw.buddy != null ? String(raw.buddy) : undefined,
    hrOwner: String(raw.hrOwner ?? "HR User"),
    status: String(raw.status ?? "draft") as OnboardingCaseStatus,
    invitation,
    portal: {
      ...portal,
      educationMarks: portal.educationMarks ?? emptyEducationMarks(),
    },
    checklist: Array.isArray(raw.checklist) ? (raw.checklist as ChecklistItem[]) : [],
    apiOnboardingId: raw.apiOnboardingId != null ? String(raw.apiOnboardingId) : undefined,
    createdAt: String(raw.createdAt ?? nowIso()),
    updatedAt: String(raw.updatedAt ?? nowIso()),
    activatedAt: raw.activatedAt != null ? String(raw.activatedAt) : undefined,
    progressPct: Number(raw.progressPct ?? 0),
    termsAcceptedAt: raw.termsAcceptedAt != null ? String(raw.termsAcceptedAt) : undefined,
    termsVersion: raw.termsVersion != null ? String(raw.termsVersion) : undefined,
  });
}

async function syncCaseToApi(
  caseRow: OnboardingCase,
  opts?: { required?: boolean },
): Promise<OnboardingCase> {
  // Strip bulky base64 so verify/status updates actually reach the API.
  // Server merge keeps previously stored file bytes.
  const leanCase: OnboardingCase = {
    ...caseRow,
    portal: leanPortalForSubmit(caseRow.portal),
  };
  try {
    const res = await apiClient<Record<string, unknown>>("/hr/digital-onboarding", {
      method: "POST",
      body: { case: leanCase },
    });
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      const withFiles: OnboardingCase = {
        ...normalized,
        portal: mergePortalKeepingFiles(normalized.portal, caseRow.portal),
      };
      upsertCaseLocal(withFiles);
      return withFiles;
    }
    if (opts?.required) {
      throw new Error("Could not save the onboarding invitation on the server.");
    }
  } catch (e) {
    if (opts?.required) {
      throw e instanceof Error
        ? e
        : new Error("Could not save the onboarding invitation on the server.");
    }
  }
  return caseRow;
}

async function fetchCasesFromApi(): Promise<{ ok: boolean; cases: OnboardingCase[] }> {
  try {
    const res = await apiClient<Record<string, unknown>[]>("/hr/digital-onboarding", {
      method: "GET",
    });
    const rows = Array.isArray(res.data) ? res.data : [];
    return {
      ok: true,
      cases: rows
        .map((r) => normalizeApiCase(r as Record<string, unknown>))
        .filter((c): c is OnboardingCase => Boolean(c)),
    };
  } catch {
    return { ok: false, cases: [] };
  }
}

export function clearLocalOnboardingCases(): void {
  writeJson(CASES_KEY, []);
  writeJson(AUDIT_KEY, []);
  writeJson(SEQ_KEY, 0);
  void clearAllPortalFilePayloads().catch(() => undefined);
  if (typeof window !== "undefined") {
    try {
      localStorage.removeItem(PORTAL_SESSION_KEY);
    } catch {
      /* ignore */
    }
  }
}

export async function clearAllOnboardingCases(): Promise<{ deleted: number; message: string }> {
  const res = await apiClient<{ deleted: number; message: string }>(
    "/hr/digital-onboarding/clear-all",
    { method: "POST", body: {} },
  );
  clearLocalOnboardingCases();
  await clearAllSignedPolicyDocs().catch(() => undefined);
  return {
    deleted: res.data?.deleted ?? 0,
    message: res.data?.message || "Onboarding list cleared",
  };
}

/** Clear-text portal PII for hire / employee import (HR only). */
export async function fetchPortalFullCase(caseId: string): Promise<OnboardingCase | null> {
  try {
    const res = await apiClient<Record<string, unknown>>(
      `/hr/digital-onboarding/${encodeURIComponent(caseId)}/portal-full`,
      { method: "GET" },
    );
    return normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
  } catch {
    return null;
  }
}

function portalMissingFileBytes(portal: PortalPayload): boolean {
  const docsMissing = (portal.documents ?? []).some((d) => !d.fileDataUrl?.trim());
  const signedMissing = (portal.policies?.signedDocuments ?? []).some(
    (d) => !d.fileDataUrl?.trim(),
  );
  const sigMissing =
    Boolean(portal.policies?.signatureFileName || portal.policies?.signature) &&
    !portal.policies?.signatureDataUrl?.trim();
  return docsMissing || signedMissing || sigMissing;
}

function countPortalFileBytes(portal: PortalPayload): number {
  let n = 0;
  for (const d of portal.documents ?? []) {
    if (d.fileDataUrl?.trim()) n += 1;
  }
  for (const d of portal.policies?.signedDocuments ?? []) {
    if (d.fileDataUrl?.trim()) n += 1;
  }
  if (portal.policies?.signatureDataUrl?.trim()) n += 1;
  return n;
}

/**
 * Restore document/signature bytes for HR preview.
 * Tries IndexedDB (same browser as upload) then portal-full API.
 */
export async function hydrateOnboardingCaseFiles(
  caseRow: OnboardingCase,
): Promise<OnboardingCase> {
  const before = countPortalFileBytes(caseRow.portal);
  let portal = await mergePortalFilePayloads(caseRow.id, caseRow.portal);
  if (portalMissingFileBytes(portal)) {
    const full = await fetchPortalFullCase(caseRow.id);
    if (full?.portal) {
      portal = mergePortalKeepingFiles(portal, full.portal);
      portal = await mergePortalFilePayloads(caseRow.id, portal);
    }
  }
  const after = countPortalFileBytes(portal);
  if (after <= before && !portalMissingFileBytes(caseRow.portal)) {
    return caseRow;
  }
  if (after <= before) {
    // Still missing bytes — return merged metadata view without bumping updatedAt
    return { ...caseRow, portal };
  }
  const next = { ...caseRow, portal };
  upsertCaseLocal(next);
  void savePortalFilePayloads(caseRow.id, portal).catch(() => undefined);
  return next;
}

const CASE_STATUS_RANK: Record<OnboardingCaseStatus, number> = {
  draft: 0,
  invitation_sent: 1,
  in_progress: 2,
  submitted: 3,
  hr_review: 4,
  overdue: 4,
  ready_to_join: 5,
  pending_join: 6,
  joined: 7,
  cancelled: 8,
};

function mergeSignedPolicyFileFields(
  preferred: SignedPolicyDocument[],
  fallback: SignedPolicyDocument[],
): SignedPolicyDocument[] {
  const byId = new Map(fallback.map((d) => [d.policyId, d]));
  return preferred.map((d) => {
    const prior = byId.get(d.policyId);
    if (d.fileDataUrl?.trim() || !prior?.fileDataUrl?.trim()) return d;
    return {
      ...d,
      fileDataUrl: prior.fileDataUrl,
      mimeType: d.mimeType || prior.mimeType,
    };
  });
}

function mergeDocumentFileFields(
  preferred: OnboardingDocument[],
  fallback: OnboardingDocument[],
): OnboardingDocument[] {
  const byId = new Map(fallback.map((d) => [d.id, d]));
  return preferred.map((d) => {
    const prior = byId.get(d.id);
    let next = d;
    if (!d.fileDataUrl?.trim() && prior?.fileDataUrl?.trim()) {
      next = {
        ...d,
        fileDataUrl: prior.fileDataUrl,
        mimeType: d.mimeType || prior.mimeType,
      };
    }
    const localDecided =
      prior?.verifyStatus === "verified" ||
      prior?.verifyStatus === "rejected" ||
      prior?.verifyStatus === "accepted";
    if (localDecided && prior && (next.verifyStatus === "pending" || !next.verifyStatus)) {
      next = { ...next, verifyStatus: prior.verifyStatus, notes: prior.notes ?? next.notes };
    }
    return next;
  });
}

function mergePortalKeepingFiles(preferred: PortalPayload, fallback?: PortalPayload): PortalPayload {
  if (!fallback) return preferred;
  const documents = mergeDocumentFileFields(preferred.documents ?? [], fallback.documents ?? []);
  const pol = preferred.policies;
  const priorPol = fallback.policies;
  const policies = {
    ...pol,
    signatureDataUrl: pol.signatureDataUrl?.trim()
      ? pol.signatureDataUrl
      : priorPol?.signatureDataUrl,
    signatureMimeType: pol.signatureMimeType || priorPol?.signatureMimeType,
    signatureFileName: pol.signatureFileName || priorPol?.signatureFileName,
    signedDocuments: mergeSignedPolicyFileFields(
      pol.signedDocuments ?? [],
      priorPol?.signedDocuments ?? [],
    ),
  };
  return { ...preferred, documents, policies };
}

function mergeCasesById(preferred: OnboardingCase[], fallback: OnboardingCase[]): OnboardingCase[] {
  const map = new Map<string, OnboardingCase>();
  for (const c of fallback) map.set(c.id, c);
  for (const c of preferred) {
    const prev = map.get(c.id);
    const incomingInv = c.invitation;
    const portal = mergePortalKeepingFiles(c.portal, prev?.portal);
    if (incomingInv && (prev?.invitation?.portalPassword || prev?.invitation?.loginEmail)) {
      map.set(c.id, {
        ...c,
        portal,
        invitation: {
          ...incomingInv,
          portalPassword: incomingInv.portalPassword || prev.invitation?.portalPassword,
          loginEmail: incomingInv.loginEmail || prev.invitation?.loginEmail,
        },
      });
    } else {
      map.set(c.id, { ...c, portal });
    }
    const merged = map.get(c.id);
    if (merged && prev && CASE_STATUS_RANK[prev.status] > CASE_STATUS_RANK[merged.status]) {
      map.set(c.id, {
        ...merged,
        status: prev.status,
        employeeId: prev.employeeId || merged.employeeId,
        activatedAt: prev.activatedAt || merged.activatedAt,
        progressPct: prev.progressPct,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

function actor(): string {
  if (typeof window === "undefined") return "HR User";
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

function nowIso(): string {
  return new Date().toISOString();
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

function writeJson(key: string, value: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function appendOnboardingAudit(entry: Omit<OnboardingAuditEntry, "id" | "at">): void {
  const all = readJson<OnboardingAuditEntry[]>(AUDIT_KEY, []);
  all.unshift({ ...entry, id: newUuid(), at: nowIso() });
  writeJson(AUDIT_KEY, all.slice(0, 5000));
}

export function listOnboardingAudit(caseId?: string): OnboardingAuditEntry[] {
  const all = readJson<OnboardingAuditEntry[]>(AUDIT_KEY, []);
  return caseId ? all.filter((a) => a.caseId === caseId) : all;
}

function nextCaseCode(): string {
  const n = readJson<number>(SEQ_KEY, 0) + 1;
  writeJson(SEQ_KEY, n);
  return `ONB-${String(n).padStart(6, "0")}`;
}

function buildPostJoinChecklist(): ChecklistItem[] {
  const hr = POST_JOIN_HR_CHECKLIST.map((t) => ({
    id: newUuid(),
    code: t.code,
    name: t.name,
    owner: "hr" as const,
    status: "pending" as const,
  }));
  const mgr = DEFAULT_MANAGER_CHECKLIST.map((t) => ({
    id: newUuid(),
    code: t.code,
    name: t.name,
    owner: "manager" as const,
    status: "pending" as const,
  }));
  return [...hr, ...mgr];
}

function buildDefaultChecklist(): ChecklistItem[] {
  return [];
}

function calcProgress(portal: PortalPayload, checklist: ChecklistItem[], status: OnboardingCaseStatus): number {
  if (status === "joined") return 100;
  if (status === "pending_join") return 96;
  if (status === "ready_to_join") return 92;
  const stepIdx = PORTAL_STEPS.findIndex((s) => s.id === portal.currentStep);
  const portalPct = portal.submittedAt
    ? 85
    : Math.round(((Math.max(stepIdx, 0) + 1) / PORTAL_STEPS.length) * 80);
  return Math.min(100, portalPct);
}

function refreshCaseDerived(c: OnboardingCase): OnboardingCase {
  let status = c.status;
  const today = new Date().toISOString().slice(0, 10);
  if (
    c.joiningDate &&
    c.joiningDate < today &&
    !["joined", "cancelled", "ready_to_join", "pending_join"].includes(c.status)
  ) {
    status = "overdue";
  }
  return {
    ...c,
    status,
    progressPct: calcProgress(c.portal, c.checklist, status),
    updatedAt: c.updatedAt,
  };
}

function loadCases(): OnboardingCase[] {
  return readJson<OnboardingCase[]>(CASES_KEY, []).map(refreshCaseDerived);
}

function saveCases(cases: OnboardingCase[]): boolean {
  return writeJson(CASES_KEY, cases);
}

function upsertCase(next: OnboardingCase): OnboardingCase | null {
  const all = loadCases();
  const idx = all.findIndex((c) => c.id === next.id);
  const existing = idx >= 0 ? all[idx] : undefined;
  const incomingInv = next.invitation;
  const merged: OnboardingCase = incomingInv
    ? {
        ...next,
        invitation: {
          ...incomingInv,
          portalPassword: incomingInv.portalPassword || existing?.invitation?.portalPassword,
          loginEmail: incomingInv.loginEmail || existing?.invitation?.loginEmail,
        },
      }
    : next;
  const refreshed = refreshCaseDerived({ ...merged, updatedAt: nowIso() });
  if (idx >= 0) all[idx] = refreshed;
  else all.unshift(refreshed);
  if (!saveCases(all)) return null;
  return refreshed;
}

function upsertCaseLocal(next: OnboardingCase): OnboardingCase | null {
  return upsertCase(next);
}

function candidateName(row: RecruitmentRow): string {
  return (
    String(row.full_name ?? row.candidate_name ?? row.display_name ?? "").trim() ||
    [row.first_name, row.last_name].filter(Boolean).join(" ").trim() ||
    String(row.email ?? row.id ?? "Candidate")
  );
}

export type AcceptedOfferOption = {
  id: string;
  code: string;
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  candidatePhone: string;
  department: string;
  designation: string;
  ctc?: string;
};

export type OnboardingDirectory = {
  cases: OnboardingCase[];
  acceptedOffers: AcceptedOfferOption[];
  departments: string[];
  apiOnboardingCount: number;
};

export async function loadOnboardingDirectory(): Promise<OnboardingDirectory> {
  if (typeof window !== "undefined") {
    try {
      if (!localStorage.getItem(LOCAL_RESET_KEY)) {
        clearLocalOnboardingCases();
        localStorage.setItem(LOCAL_RESET_KEY, "1");
        void clearAllSignedPolicyDocs().catch(() => undefined);
      }
    } catch {
      /* ignore */
    }
  }

  let acceptedOffers: AcceptedOfferOption[] = [];
  let apiOnboardingCount = 0;
  try {
    const overview = await loadRecruitmentOverview();
    apiOnboardingCount = overview.onboarding.length;
    const candMap = new Map<string, RecruitmentRow>();
    for (const c of overview.candidates) {
      if (c.id != null) candMap.set(String(c.id), c);
    }
    acceptedOffers = overview.offers
      .filter((o) => {
        const s = String(o.status ?? "").toLowerCase();
        return s.includes("accept") || s === "accepted";
      })
      .map((o) => {
        const cand = o.candidate_id != null ? candMap.get(String(o.candidate_id)) : undefined;
        return {
          id: String(o.id),
          code: String(o.document_number ?? o.offer_number ?? `OFF-${String(o.id).slice(0, 6)}`),
          candidateId: String(o.candidate_id ?? ""),
          candidateName: cand ? candidateName(cand) : String(o.candidate_name ?? "Candidate"),
          candidateEmail: String(cand?.email ?? o.email ?? ""),
          candidatePhone: String(cand?.phone ?? cand?.mobile ?? o.phone ?? ""),
          department: String(o.department_name ?? o.department_id ?? "-"),
          designation: String(o.designation_name ?? o.designation_id ?? "-"),
          ctc: o.ctc != null ? String(o.ctc) : undefined,
        };
      });
  } catch {
    /* offline / unauthenticated - local cases still load */
  }

  const localCases = loadCases();
  const fetched = await fetchCasesFromApi();
  // When the API is reachable it is the source of truth. Do not re-upload
  // local leftovers (they reappear after a list clear / company switch).
  // Still keep local/IDB file bytes when API list omits bulky fileDataUrl.
  let cases = fetched.ok
    ? mergeCasesById(fetched.cases, localCases.filter((c) => fetched.cases.some((a) => a.id === c.id)))
    : localCases;
  cases = await Promise.all(
    cases.map(async (c) => {
      try {
        const portal = await mergePortalFilePayloads(c.id, c.portal);
        return portal === c.portal ? c : { ...c, portal };
      } catch {
        return c;
      }
    }),
  );
  saveCases(cases);
  // Re-stamp stored signed PDFs without legacy "Digitally signed" label.
  await migrateSignedPolicyStampFormat(cases).catch(() => undefined);
  const departments = Array.from(
    new Set(cases.map((c) => c.department).filter((d) => d && d !== "-")),
  ).sort();

  return { cases, acceptedOffers, departments, apiOnboardingCount };
}

export type OnboardingStatBucket =
  | "invitations_sent"
  | "pending_forms"
  | "documents_pending"
  | "ready_to_join"
  | "pending_join"
  | "joined_today";

export function matchesOnboardingStatBucket(
  c: OnboardingCase,
  bucket: OnboardingStatBucket,
  today = new Date().toISOString().slice(0, 10),
): boolean {
  switch (bucket) {
    case "invitations_sent":
      return [
        "invitation_sent",
        "in_progress",
        "submitted",
        "hr_review",
        "ready_to_join",
        "pending_join",
        "joined",
      ].includes(c.status);
    case "pending_forms":
      return ["invitation_sent", "in_progress"].includes(c.status);
    case "documents_pending": {
      const docs = c.portal.documents;
      return (
        !c.portal.submittedAt &&
        (docs.length < 3 || docs.some((d) => d.verifyStatus === "pending"))
      );
    }
    case "ready_to_join":
      return c.status === "ready_to_join";
    case "pending_join":
      return c.status === "pending_join";
    case "joined_today":
      return c.activatedAt?.slice(0, 10) === today;
    default:
      return true;
  }
}

export function computeOnboardingStats(cases: OnboardingCase[]) {
  const today = new Date().toISOString().slice(0, 10);
  return {
    invitationsSent: cases.filter((c) => matchesOnboardingStatBucket(c, "invitations_sent", today))
      .length,
    pendingForms: cases.filter((c) => matchesOnboardingStatBucket(c, "pending_forms", today))
      .length,
    documentsPending: cases.filter((c) =>
      matchesOnboardingStatBucket(c, "documents_pending", today),
    ).length,
    readyToJoin: cases.filter((c) => matchesOnboardingStatBucket(c, "ready_to_join", today))
      .length,
    pendingJoin: cases.filter((c) => matchesOnboardingStatBucket(c, "pending_join", today))
      .length,
    joinedToday: cases.filter((c) => matchesOnboardingStatBucket(c, "joined_today", today))
      .length,
    overdue: cases.filter((c) => c.status === "overdue").length,
    total: cases.length,
    completionRate:
      cases.length === 0
        ? 0
        : Math.round((cases.filter((c) => c.status === "joined").length / cases.length) * 100),
  };
}

export function filterOnboardingCases(
  cases: OnboardingCase[],
  query: string,
  filters: OnboardingFilters,
  statsBucket?: OnboardingStatBucket | null,
): OnboardingCase[] {
  const q = query.trim().toLowerCase();
  const today = new Date().toISOString().slice(0, 10);
  return cases.filter((c) => {
    if (statsBucket && !matchesOnboardingStatBucket(c, statsBucket, today)) return false;
    if (filters.status !== "all" && c.status !== filters.status) return false;
    if (
      filters.status === "all" &&
      !statsBucket &&
      (c.status === "joined" || c.status === "cancelled")
    ) {
      return false;
    }
    if (filters.department !== "all" && c.department !== filters.department) return false;
    if (filters.overdueOnly && c.status !== "overdue") return false;
    if (filters.joiningFrom && c.joiningDate < filters.joiningFrom) return false;
    if (filters.joiningTo && c.joiningDate > filters.joiningTo) return false;
    if (!q) return true;
    const hay = [
      c.caseCode,
      c.candidateName,
      c.candidateEmail,
      c.offerCode,
      c.department,
      c.designation,
      c.employeeId,
      c.assignedEmployeeCode,
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export async function startOnboarding(input: StartOnboardingInput): Promise<OnboardingCase> {
  const id = newUuid();
  const token = newUuid().replace(/-/g, "").slice(0, 16);
  const expires = new Date();
  expires.setDate(expires.getDate() + (input.invitationExpiryDays || INVITE_EXPIRY_DEFAULT_DAYS));

  const caseRow: OnboardingCase = {
    id,
    caseCode: nextCaseCode(),
    candidateId: input.candidateId || newUuid(),
    candidateName: input.candidateName,
    candidateEmail: input.candidateEmail,
    candidatePhone: input.candidatePhone,
    offerId: input.offerId || "",
    offerCode: input.offerCode || "",
    joiningDate: input.joiningDate,
    entityId: input.entityId || "",
    entityName: input.entityName || "",
    department: input.department,
    designation: input.designation,
    reportingManager: input.reportingManager,
    branch: input.branch,
    shift: "",
    leavePolicy: "",
    employmentType: input.employmentType,
    probationPeriodDays:
      employmentDurationKind(input.employmentType) === "probation"
        ? input.probationPeriodDays || ""
        : "0",
    trainingDurationDays:
      employmentDurationKind(input.employmentType) === "training"
        ? input.trainingDurationDays || ""
        : "",
    employeeIdMode: input.employeeIdMode === "manual" ? "manual" : "auto",
    assignedEmployeeCode:
      input.employeeIdMode === "manual"
        ? (input.assignedEmployeeCode || "").trim().toUpperCase() || undefined
        : undefined,
    buddy: undefined,
    hrOwner: input.hrOwner || actor(),
    status: "draft",
    portal: emptyPortal(input.candidateEmail, input.candidatePhone, input.candidateName),
    checklist: buildDefaultChecklist(),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    progressPct: 0,
    invitation: {
      token,
      sentAt: "",
      expiresAt: expires.toISOString(),
      channel: "email",
      resendCount: 0,
      loginEmail: input.candidateEmail.trim(),
      portalPassword: generatePortalPassword(),
    },
  };

  const saved = upsertCase(caseRow);
  if (!saved) throw new Error("Couldn't save this onboarding case. Try again or contact IT.");
  appendOnboardingAudit({
    caseId: saved.id,
    action: "start_onboarding",
    detail: `Started onboarding ${saved.caseCode} for ${saved.candidateName}`,
    actor: actor(),
  });

  const synced = await syncCaseToApi(saved, { required: true });
  return synced;
}

export function getInvitationUrl(token: string): string {
  const origin = getShareableOrigin();
  if (!origin) return `/onboarding/${token}`;
  return `${origin}/onboarding/${token}`;
}

/** Candidate signs in here with the emailed email + auto-generated password. */
export function getPortalLoginUrl(): string {
  const origin = getShareableOrigin();
  if (!origin) return "/onboarding/login";
  return `${origin}/onboarding/login`;
}

export function invitationLoginEmail(caseRow: OnboardingCase): string {
  return (caseRow.invitation?.loginEmail || caseRow.candidateEmail || "").trim();
}

export function invitationPortalPassword(caseRow: OnboardingCase): string {
  return (caseRow.invitation?.portalPassword || "").trim();
}

export function buildInvitationEmailBody(caseRow: OnboardingCase): string {
  const loginUrl = getPortalLoginUrl();
  const email = invitationLoginEmail(caseRow);
  const password = invitationPortalPassword(caseRow);
  const expires = caseRow.invitation?.expiresAt
    ? new Date(caseRow.invitation.expiresAt).toLocaleDateString()
    : "the expiry date in this email";
  return [
    `Hello ${caseRow.candidateName || "there"},`,
    "",
    "Your employee onboarding portal is ready. Sign in with the credentials below (do not share them).",
    "",
    `Login page: ${loginUrl}`,
    `Email: ${email}`,
    `Password: ${password}`,
    "",
    `This access expires on ${expires}.`,
    "",
    "Complete personal details, government IDs (Aadhaar & PAN), and upload any remaining required documents before submitting.",
    "",
    "If you are signed out, open the login page and sign in again with the same email and password.",
    "",
    "- HR Team",
  ].join("\n");
}

function invitationEmailHtml(caseRow: OnboardingCase): string {
  const plain = buildInvitationEmailBody(caseRow);
  const escaped = plain
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#111827">${escaped
    .split("\n")
    .map((line) => (line ? line : "<br/>"))
    .join("<br/>")}</div>`;
}

export function buildInvitationCredentialsText(caseRow: OnboardingCase): string {
  return [
    `Login: ${getPortalLoginUrl()}`,
    `Email: ${invitationLoginEmail(caseRow)}`,
    `Password: ${invitationPortalPassword(caseRow)}`,
  ].join("\n");
}

/** Opens the mail client with login credentials for the candidate. */
export function openInvitationMailto(caseRow: OnboardingCase): void {
  const to = invitationLoginEmail(caseRow);
  if (!to || typeof window === "undefined") return;
  const subject = encodeURIComponent(`Your onboarding login - ${caseRow.caseCode}`);
  const body = encodeURIComponent(buildInvitationEmailBody(caseRow));
  const href = `mailto:${to}?subject=${subject}&body=${body}`;
  const link = document.createElement("a");
  link.href = href;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export async function copyInvitationCredentials(caseRow: OnboardingCase): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(buildInvitationCredentialsText(caseRow));
    return true;
  } catch {
    return false;
  }
}

export function savePortalSession(session: PortalSession): void {
  if (typeof window === "undefined") return;
  sessionStorage.setItem(PORTAL_SESSION_KEY, JSON.stringify(session));
}

export function getPortalSession(): PortalSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(PORTAL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PortalSession;
    if (!parsed?.token || !parsed?.email) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearPortalSession(): void {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(PORTAL_SESSION_KEY);
}

function findCaseByToken(cases: OnboardingCase[], token: string): OnboardingCase | undefined {
  return cases.find(
    (row) => typeof row.invitation?.token === "string" && timingSafeEqual(row.invitation.token, token),
  );
}

function findCaseIndexByToken(cases: OnboardingCase[], token: string): number {
  return cases.findIndex(
    (row) => typeof row.invitation?.token === "string" && timingSafeEqual(row.invitation.token, token),
  );
}

export function portalSessionMatches(token: string): boolean {
  const session = getPortalSession();
  return Boolean(session?.token && timingSafeEqual(session.token, token));
}

export async function loginOnboardingPortal(
  email: string,
  password: string,
): Promise<OnboardingCase> {
  const emailNorm = email.trim().toLowerCase();
  const passwordPlain = password.trim();
  if (!emailNorm || !passwordPlain) {
    throw new Error("Enter the email and password from your invitation.");
  }

  try {
    const res = await apiClient<Record<string, unknown>>("/public/onboarding/login", {
      method: "POST",
      auth: false,
      body: { email: emailNorm, password: passwordPlain },
    });
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      upsertCaseLocal(normalized);
      return normalized;
    }
  } catch (e) {
    if (e instanceof ApiClientError && (e.status === 401 || e.status === 400)) {
      throw new Error(e.message || "Invalid email or password.");
    }
    if (e instanceof ApiClientError && e.status === 404) {
      throw new Error("Invalid email or password.");
    }
    if (e instanceof ApiClientError && e.status !== 0 && e.status < 500) {
      throw new Error(e.message || "Could not sign in. Please try again.");
    }
    /* API down - try local cases so HR testing still works */
  }

  const matches = loadCases().filter((c) => {
    if (c.status === "cancelled") return false;
    const loginEmail = invitationLoginEmail(c).toLowerCase();
    const stored = invitationPortalPassword(c);
    return loginEmail === emailNorm && stored === passwordPlain;
  });
  if (!matches.length) {
    throw new Error("Invalid email or password.");
  }
  matches.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const picked = matches[0];
  if (picked.invitation && new Date(picked.invitation.expiresAt).getTime() < Date.now()) {
    throw new Error("This onboarding invitation has expired. Please contact HR.");
  }
  return picked;
}

export async function sendInvitation(
  caseId: string,
  channel: InvitationChannel,
  expiryDays?: number,
): Promise<OnboardingCase | null> {
  const all = loadCases();
  const c = all.find((x) => x.id === caseId);
  if (!c) return null;

  const expires = new Date();
  expires.setDate(expires.getDate() + (expiryDays ?? INVITE_EXPIRY_DEFAULT_DAYS));
  // Fresh token + password on every send so the email always matches portal login
  const token = newUuid().replace(/-/g, "").slice(0, 16);
  const loginEmail = (
    c.invitation?.loginEmail ||
    c.candidateEmail ||
    ""
  ).trim();

  const next: OnboardingCase = {
    ...c,
    status: c.status === "draft" || c.status === "invitation_sent" ? "invitation_sent" : c.status,
    invitation: {
      token,
      sentAt: nowIso(),
      expiresAt: expires.toISOString(),
      channel,
      lastChannel: channel,
      resendCount: (c.invitation?.resendCount ?? 0) + (c.invitation?.sentAt ? 1 : 0),
      loginEmail,
      portalPassword: generatePortalPassword(),
    },
    // New invitation clears prior terms so candidate re-confirms on the new link
    termsAcceptedAt: undefined,
    termsVersion: undefined,
  };
  const saved = upsertCase(next);
  if (!saved) return null;
  appendOnboardingAudit({
    caseId,
    action: "send_invitation",
    detail: `Invitation via ${channel} → ${getPortalLoginUrl()}`,
    actor: actor(),
  });
  const synced = await syncCaseToApi(saved);

  if (channel === "email") {
    const to = invitationLoginEmail(synced);
    if (!to) {
      throw new Error("Candidate email is required to send the onboarding invitation");
    }
    await sendEmailCompose({
      to_address: to,
      subject: `Your onboarding login — ${synced.caseCode}`,
      body_html: invitationEmailHtml(synced),
      event_type: "recruitment.onboarding.invitation",
      payload_json: {
        case_id: synced.id,
        case_code: synced.caseCode,
        candidate_name: synced.candidateName,
        portal_login_url: getPortalLoginUrl(),
        invitation_url: synced.invitation?.token
          ? getInvitationUrl(synced.invitation.token)
          : undefined,
      },
    });
  }

  return synced;
}

export function getCaseByToken(token: string): OnboardingCase | null {
  const c = findCaseByToken(loadCases(), token) ?? null;
  if (!c?.invitation) return null;
  if (new Date(c.invitation.expiresAt).getTime() < Date.now()) {
    return { ...c, status: "overdue" };
  }
  return c;
}

/** Resolve invitation from API (works after browser clear / Incognito). */
export async function getCaseByTokenAsync(token: string): Promise<OnboardingCase | null> {
  try {
    const res = await apiClient<Record<string, unknown>>(`/public/onboarding/${encodeURIComponent(token)}`, {
      method: "GET",
      auth: false,
    });
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      const portal = await mergePortalFilePayloads(normalized.id, normalized.portal);
      const withFiles = { ...normalized, portal };
      upsertCaseLocal(withFiles);
      if ((res.data as { _expired?: boolean })?._expired) {
        return { ...withFiles, status: "overdue" };
      }
      return withFiles;
    }
  } catch (e) {
    if (e instanceof ApiClientError && e.status === 404) return null;
    if (e instanceof ApiClientError && (e.status === 0 || e.status >= 500)) throw e;
    /* fall through to local */
  }
  const local = getCaseByToken(token);
  if (!local) return null;
  const portal = await mergePortalFilePayloads(local.id, local.portal);
  return { ...local, portal };
}

export async function acceptOnboardingTerms(token: string): Promise<OnboardingCase | null> {
  try {
    const res = await apiClient<Record<string, unknown>>(
      `/public/onboarding/${encodeURIComponent(token)}/accept-terms`,
      {
        method: "POST",
        auth: false,
        body: { terms_version: ONBOARDING_TERMS_VERSION },
      },
    );
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      upsertCaseLocal(normalized);
      return normalized;
    }
  } catch (e) {
    if (e instanceof ApiClientError) throw e;
  }
  const local = getCaseByToken(token);
  if (!local) return null;
  const next = {
    ...local,
    termsAcceptedAt: nowIso(),
    termsVersion: ONBOARDING_TERMS_VERSION,
  };
  return upsertCase(next);
}

export function getCaseById(id: string): OnboardingCase | null {
  return loadCases().find((c) => c.id === id) ?? null;
}

export async function savePortalProgress(
  token: string,
  portal: PortalPayload,
  advanceStatus = true,
): Promise<OnboardingCase | null> {
  const hasFileBytes =
    (portal.documents ?? []).some((d) => Boolean(d.fileDataUrl?.trim())) ||
    Boolean(portal.policies?.signatureDataUrl?.trim());

  try {
    const res = await apiClient<Record<string, unknown>>(
      `/public/onboarding/${encodeURIComponent(token)}/portal`,
      {
        method: "POST",
        auth: false,
        body: { portal, advance_status: advanceStatus },
      },
    );
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      await savePortalFilePayloads(normalized.id, portal).catch(() => undefined);
      const withFiles = {
        ...normalized,
        portal: await mergePortalFilePayloads(normalized.id, mergePortalKeepingFiles(normalized.portal, portal)),
      };
      upsertCaseLocal(withFiles);
      return withFiles;
    }
  } catch (e) {
    if (e instanceof ApiClientError && e.status === 400) throw e;
    // File uploads must reach the server or HR cannot preview — don't silently go local-only
    if (hasFileBytes && e instanceof ApiClientError) throw e;
    if (hasFileBytes) {
      throw e instanceof Error
        ? e
        : new Error("Could not save uploaded files to the server. Try a smaller file.");
    }
  }

  const all = loadCases();
  const idx = findCaseIndexByToken(all, token);
  if (idx < 0) return null;
  const c = all[idx];
  const nextStatus: OnboardingCaseStatus =
    advanceStatus && c.status === "invitation_sent" ? "in_progress" : c.status;
  await savePortalFilePayloads(c.id, portal).catch(() => undefined);
  const next = upsertCase({ ...c, portal, status: nextStatus });
  if (!next) return null;
  appendOnboardingAudit({
    caseId: c.id,
    action: "portal_save",
    detail: `Candidate saved step ${portal.currentStep}`,
    actor: c.candidateName,
  });
  void syncCaseToApi(next);
  return next;
}

/** Drop base64 payloads so submit stays under request-size limits. Server merges prior files. */
function leanPortalForSubmit(portal: PortalPayload): PortalPayload {
  return {
    ...portal,
    documents: (portal.documents ?? []).map((d) => ({
      ...d,
      fileDataUrl: undefined,
    })),
    policies: {
      ...portal.policies,
      // Keep small signature image for HR re-stamp; strip bulky stamped PDFs
      signedDocuments: stripSignedDocPayloads(portal.policies?.signedDocuments ?? []),
    },
  };
}

const ACTIVATED_EMPLOYEES_KEY = "erp_onboarding_activated_employees_v1";

function rememberedEmployeeCode(caseId: string): string {
  const list = readJson<{ employeeCode: string; caseId: string }[]>(ACTIVATED_EMPLOYEES_KEY, []);
  return (list.find((row) => row.caseId === caseId)?.employeeCode || "").trim();
}

function rememberActivatedEmployee(caseId: string, employeeCode: string): void {
  const list = readJson<{ employeeCode: string; caseId: string; at: string }[]>(
    ACTIVATED_EMPLOYEES_KEY,
    [],
  );
  const rest = list.filter((row) => row.caseId !== caseId);
  rest.unshift({ employeeCode, caseId, at: nowIso() });
  writeJson(ACTIVATED_EMPLOYEES_KEY, rest.slice(0, 200));
}

/** Save status without file bytes, then push it to the server so a refresh cannot undo it. */
async function persistOnboardingCase(caseRow: OnboardingCase): Promise<OnboardingCase> {
  const lean: OnboardingCase = {
    ...caseRow,
    portal: leanPortalForSubmit(caseRow.portal),
  };
  const saved = upsertCase(lean);
  if (!saved) {
    throw new Error("Could not save this onboarding update. Browser storage is full.");
  }
  const synced = await syncCaseToApi(saved, { required: true });
  return {
    ...synced,
    portal: mergePortalKeepingFiles(synced.portal, caseRow.portal),
  };
}

export async function submitPortal(token: string, portal: PortalPayload): Promise<OnboardingCase | null> {
  const all = loadCases();
  const idx = findCaseIndexByToken(all, token);
  const caseId = idx >= 0 ? all[idx].id : null;
  const storageKey = caseId || `token:${token}`;

  const signedFull = portal.policies?.signedDocuments?.filter((d) => d.fileDataUrl) ?? [];
  if (signedFull.length) {
    try {
      await saveSignedPolicyDocsForCase(storageKey, signedFull);
    } catch (err) {
      devError("Failed to persist signed policy PDFs");
    }
  }
  try {
    await savePortalFilePayloads(storageKey, portal);
  } catch {
    /* IDB optional */
  }

  // Push file bytes to the server before lean submit strips them (HR preview depends on this).
  // Prefer one document at a time so a large PDF does not fail the whole payload.
  const docsWithFiles = (portal.documents ?? []).filter((d) => d.fileDataUrl?.trim());
  if (docsWithFiles.length || portal.policies?.signatureDataUrl?.trim()) {
    for (const doc of docsWithFiles) {
      const singleDocPortal: PortalPayload = {
        ...portal,
        documents: [doc],
        policies: {
          ...portal.policies,
          // Avoid re-sending bulky stamped PDFs on each doc push
          signedDocuments: stripSignedDocPayloads(portal.policies?.signedDocuments ?? []),
        },
      };
      try {
        await savePortalProgress(token, singleDocPortal, false);
      } catch (e) {
        if (e instanceof ApiClientError && e.status === 400) throw e;
        throw new ApiClientError(
          `Could not save “${doc.fileName}” for HR preview. Try a smaller file, then submit again.`,
          e instanceof ApiClientError ? e.status : 0,
        );
      }
    }
    if (portal.policies?.signatureDataUrl?.trim()) {
      try {
        await savePortalProgress(
          token,
          {
            ...leanPortalForSubmit(portal),
            policies: {
              ...portal.policies,
              signedDocuments: stripSignedDocPayloads(portal.policies?.signedDocuments ?? []),
            },
            documents: leanPortalForSubmit(portal).documents,
          },
          false,
        );
      } catch (e) {
        if (e instanceof ApiClientError && e.status === 400) throw e;
        // Signature image is small — non-fatal if earlier doc pushes succeeded
        devWarn("Could not push signature image before submit");
      }
    }
  }

  // Ensure latest non-file fields are on the server before final submit
  try {
    await savePortalProgress(token, leanPortalForSubmit(portal), false);
  } catch (e) {
    if (e instanceof ApiClientError && e.status === 400) throw e;
    // Continue to submit — prior step saves may already have the data
  }

  const submitted: PortalPayload = {
    ...leanPortalForSubmit(portal),
    submittedAt: nowIso(),
  };
  try {
    const res = await apiClient<Record<string, unknown>>(
      `/public/onboarding/${encodeURIComponent(token)}/submit`,
      {
        method: "POST",
        auth: false,
        body: { portal: submitted },
      },
    );
    const normalized = normalizeApiCase((res.data ?? {}) as Record<string, unknown>);
    if (normalized) {
      const withFiles = {
        ...normalized,
        portal: await mergePortalFilePayloads(normalized.id, normalized.portal),
      };
      upsertCaseLocal(withFiles);
      return withFiles;
    }
  } catch (e) {
    // Surface validation / conflict / server errors to the candidate UI
    if (e instanceof ApiClientError) {
      if (e.status === 0 && idx >= 0) {
        /* fall through to local offline submit */
      } else {
        throw e;
      }
    } else {
      throw e;
    }
  }

  if (idx < 0) {
    throw new ApiClientError(
      "Could not submit onboarding to the server. Check your connection and try again.",
      0,
    );
  }
  const c = all[idx];
  const next = upsertCase({ ...c, portal: submitted, status: "hr_review" });
  if (!next) {
    throw new ApiClientError(
      "Could not save onboarding locally (browser storage full). Try again after clearing site data, or contact HR.",
      0,
    );
  }
  appendOnboardingAudit({
    caseId: c.id,
    action: "portal_submit",
    detail: "Candidate submitted onboarding forms",
    actor: c.candidateName,
  });
  void syncCaseToApi(next);
  return next;
}

export function updateChecklistItem(
  caseId: string,
  itemId: string,
  status: ChecklistItem["status"],
  notes?: string,
): OnboardingCase | null {
  const c = getCaseById(caseId);
  if (!c) return null;
  const checklist = c.checklist.map((item) =>
    item.id === itemId
      ? {
          ...item,
          status,
          notes: notes ?? item.notes,
          completedAt: status === "done" ? nowIso() : item.completedAt,
        }
      : item,
  );
  const next = upsertCase({
    ...c,
    checklist,
  });
  appendOnboardingAudit({
    caseId,
    action: "checklist_update",
    detail: `Task ${itemId.slice(0, 8)} → ${status}`,
    actor: actor(),
  });
  return next;
}

export async function verifyDocument(
  caseId: string,
  docId: string,
  verifyStatus: OnboardingDocument["verifyStatus"],
  notes?: string,
): Promise<OnboardingCase | null> {
  const c = getCaseById(caseId);
  if (!c) {
    throw new Error("Onboarding case was not found. Refresh the page and try again.");
  }
  if (!c.portal.documents.some((d) => d.id === docId)) {
    throw new Error("That document is no longer on this case. Refresh and try again.");
  }
  const documents = c.portal.documents.map((d) =>
    d.id === docId ? { ...d, verifyStatus, notes } : d,
  );

  let portal: PortalPayload = { ...c.portal, documents };
  let status = c.status;
  let invitation = c.invitation;

  // Rejection re-opens the candidate portal on Documents and refreshes the invite link.
  if (verifyStatus === "rejected") {
    const { submittedAt: _submitted, ...portalRest } = portal;
    portal = {
      ...portalRest,
      documents,
      currentStep: "documents",
    };
    if (!["joined", "cancelled"].includes(c.status)) {
      status = "in_progress";
    }
    if (invitation?.token) {
      const expires = new Date();
      expires.setDate(expires.getDate() + INVITE_EXPIRY_DEFAULT_DAYS);
      invitation = {
        ...invitation,
        sentAt: nowIso(),
        expiresAt: expires.toISOString(),
        resendCount: (invitation.resendCount ?? 0) + 1,
        lastChannel: invitation.lastChannel ?? invitation.channel ?? "email",
      };
    }
  }

  const next: OnboardingCase = {
    ...c,
    portal,
    status,
    invitation,
  };
  appendOnboardingAudit({
    caseId,
    action: "verify_document",
    detail: `Document ${docId.slice(0, 8)} → ${verifyStatus}`,
    actor: actor(),
  });
  if (verifyStatus === "rejected") {
    const rejectedName =
      documents.find((d) => d.id === docId)?.fileName ?? docId.slice(0, 8);
    appendOnboardingAudit({
      caseId,
      action: "request_document_reupload",
      detail: `Portal reopened for re-upload of ${rejectedName}${
        invitation?.token ? ` → ${getInvitationUrl(invitation.token)}` : ""
      }`,
      actor: actor(),
    });
  }
  return persistOnboardingCase(next);
}

/** Prefer copy + invitation drawer - mailto opens Outlook and often fails mid-update. */
export function openDocumentReuploadMailto(_caseRow: OnboardingCase): void {
  // Intentionally no-op: reject flow copies the portal link and opens InvitationDrawer.
}

export async function copyInvitationLink(caseRow: OnboardingCase): Promise<boolean> {
  return copyInvitationCredentials(caseRow);
}

export function markReadyToJoin(caseId: string): OnboardingCase | null {
  const c = getCaseById(caseId);
  if (!c) return null;
  const next = upsertCase({ ...c, status: "ready_to_join" });
  appendOnboardingAudit({
    caseId,
    action: "ready_to_join",
    detail: "HR marked candidate ready to join",
    actor: actor(),
  });
  return next;
}

export type OnboardingAssignmentInput = {
  joiningDate: string;
  entityId?: string;
  entityName?: string;
  department: string;
  designation: string;
  reportingManager: string;
  branch: string;
  branchId?: string;
  employmentType: string;
  probationPeriodDays: string;
  trainingDurationDays?: string;
  shift?: string;
  leavePolicy?: string;
  employeeIdMode?: "auto" | "manual";
  employeeCode?: string;
  managementGroupId?: string;
  managementGroupName?: string;
};

/** HR updates assignment fields on Overview (after doc review / before complete). */
export async function updateOnboardingAssignment(
  caseId: string,
  input: OnboardingAssignmentInput,
): Promise<OnboardingCase | null> {
  const c = getCaseById(caseId);
  if (!c) return null;
  if (["joined", "cancelled"].includes(c.status)) {
    throw new Error("Cannot change assignment after the employee is joined or the case is cancelled.");
  }
  const kind = employmentDurationKind(input.employmentType);
  let probationDays = "0";
  let trainingDays = "";
  if (kind === "probation") {
    const days = Number(input.probationPeriodDays);
    if (!Number.isFinite(days) || days < 1 || days > 730) {
      throw new Error("Probation period must be between 1 and 730 days.");
    }
    probationDays = String(Math.round(days));
  } else if (kind === "training") {
    const days = Number(input.trainingDurationDays);
    if (!Number.isFinite(days) || days < 1 || days > 730) {
      throw new Error("Training duration must be between 1 and 730 days.");
    }
    trainingDays = String(Math.round(days));
  }

  if (!input.joiningDate.trim()) throw new Error("Joining date is required.");
  if (!input.designation.trim()) throw new Error("Designation is required.");
  if (!input.department.trim()) throw new Error("Department is required.");
  if (!input.employmentType.trim()) throw new Error("Employment type is required.");

  const next = upsertCase({
    ...c,
    joiningDate: input.joiningDate.trim(),
    entityId: input.entityId || c.entityId,
    entityName: input.entityName || c.entityName,
    department: input.department.trim(),
    designation: input.designation.trim(),
    reportingManager: input.reportingManager.trim(),
    branch: input.branch.trim(),
    branchId: input.branchId?.trim() || undefined,
    employmentType: input.employmentType.trim(),
    probationPeriodDays: probationDays,
    trainingDurationDays: trainingDays,
    shift: input.shift?.trim() ?? c.shift,
    leavePolicy: input.leavePolicy?.trim() ?? c.leavePolicy,
    employeeIdMode: input.employeeIdMode ?? c.employeeIdMode ?? "auto",
    assignedEmployeeCode:
      (input.employeeIdMode ?? c.employeeIdMode ?? "auto") === "manual"
        ? (input.employeeCode || "").trim().toUpperCase() || c.assignedEmployeeCode
        : undefined,
    managementGroupId: input.managementGroupId || undefined,
    managementGroupName: input.managementGroupName || undefined,
  });
  if (!next) return null;
  appendOnboardingAudit({
    caseId,
    action: "update_assignment",
    detail: `Assignment updated · ${next.designation} · ${next.department} · ${next.employmentType}${
      kind === "probation"
        ? ` · probation ${next.probationPeriodDays}d`
        : kind === "training"
          ? ` · training ${next.trainingDurationDays}d`
          : ""
    }`,
    actor: actor(),
  });
  return syncCaseToApi(next);
}

export async function approveCandidateReview(caseId: string): Promise<OnboardingCase | null> {
  const c = getCaseById(caseId);
  if (!c) return null;
  const docs = c.portal.documents ?? [];
  const allDocsVerified =
    docs.length > 0 &&
    docs.every((d) => d.verifyStatus === "verified" || d.verifyStatus === "accepted");
  if (!c.portal.submittedAt && !allDocsVerified) {
    throw new Error("Candidate has not submitted the onboarding portal yet.");
  }
  const pendingDocs = docs.filter((d) => d.verifyStatus === "pending");
  if (pendingDocs.length > 0) {
    throw new Error("Verify or reject all uploaded documents before approving.");
  }
  const rejected = docs.filter((d) => d.verifyStatus === "rejected");
  if (rejected.length > 0) {
    throw new Error(
      "Some documents were rejected - the candidate has been asked to re-upload. Wait for their re-submission.",
    );
  }
  if (!docs.length) {
    throw new Error("No documents uploaded yet.");
  }
  if (!c.department?.trim() || !c.designation?.trim()) {
    throw new Error("Set department and designation on Overview before approving.");
  }
  if (!c.joiningDate?.trim()) {
    throw new Error("Set joining date on Overview before approving.");
  }
  if (!c.employmentType?.trim()) {
    throw new Error("Set employment type on Overview before approving.");
  }
  const portal = c.portal.submittedAt
    ? c.portal
    : { ...c.portal, submittedAt: c.portal.submittedAt || nowIso() };
  const next = upsertCase({ ...c, portal, status: "ready_to_join" });
  if (!next) return null;
  appendOnboardingAudit({
    caseId,
    action: "approve_review",
    detail: "HR approved candidate information and documents",
    actor: actor(),
  });
  return syncCaseToApi(next);
}

async function resolveOnboardingEmployeeCode(
  c: OnboardingCase,
  opts?: { employeeCode?: string; employeeIdMode?: "auto" | "manual" },
): Promise<string> {
  const explicit = (opts?.employeeCode || "").trim().toUpperCase();
  if (explicit) return explicit;
  const mode = opts?.employeeIdMode ?? c.employeeIdMode ?? "auto";
  if (mode === "manual") {
    const assigned = (c.assignedEmployeeCode || "").trim().toUpperCase();
    if (!assigned) {
      throw new Error("Enter a manual employee ID before completing onboarding.");
    }
    return assigned;
  }
  // Auto: {entity company_code}-NNNNNN — new company code starts its own serial.
  try {
    const entities = await listEntityOptions();
    const ent = entities.find((e) => e.value === c.entityId);
    if (ent?.code) {
      return (await allocateNextEmployeeCodeForEntity(c.entityId, ent.code)).toUpperCase();
    }
  } catch {
    /* fall through */
  }
  return previewNextEmployeeCode().trim().toUpperCase();
}

/** Aadhaar / PAN live on the BG document portal — copy onto the onboarding case before employee import. */
async function mergeBgGovernmentIdsIntoCase(caseRow: OnboardingCase): Promise<OnboardingCase> {
  if (caseRow.portal.governmentIds.aadhaar && caseRow.portal.governmentIds.pan) {
    return caseRow;
  }
  const bgGov = await resolveBgGovernmentIds({
    offerId: caseRow.offerId,
    offerCode: caseRow.offerCode,
    candidateId: caseRow.candidateId,
  });
  if (!bgGov.aadhaar && !bgGov.pan) return caseRow;
  return {
    ...caseRow,
    portal: {
      ...caseRow.portal,
      governmentIds: {
        ...caseRow.portal.governmentIds,
        aadhaar: caseRow.portal.governmentIds.aadhaar || bgGov.aadhaar,
        pan: caseRow.portal.governmentIds.pan || bgGov.pan,
      },
    },
  };
}

function mapBgKindToDocumentKind(kind: string): DocumentKind {
  const key = kind.toLowerCase().replace(/-/g, "_");
  const byCode: Record<string, DocumentKind> = {
    doc_10th: "education",
    doc_12th: "education",
    doc_grad: "education",
    doc_pgdip: "education",
    doc_cheque: "cancelled_cheque",
    doc_resume: "resume",
    doc_rel: "appointment_letter",
    doc_rlv: "relieving_letter",
    doc_slips: "salary_slips",
    doc_cert: "other",
    doc_aadhaar: "aadhaar",
    doc_pan: "pan",
    doc_photo: "photo",
    marksheet_10th: "education",
    marksheet_12th: "education",
    graduation: "education",
    pg_diploma: "education",
    aadhaar_card: "aadhaar",
    pan_card: "pan",
  };
  if (byCode[key]) return byCode[key];
  const known: DocumentKind[] = [
    "photo",
    "resume",
    "pan",
    "aadhaar",
    "passport",
    "education",
    "experience",
    "cancelled_cheque",
    "bank_details",
    "appointment_letter",
    "relieving_letter",
    "salary_slips",
    "previous_employer",
    "signature",
    "other",
  ];
  if (known.includes(key as DocumentKind)) {
    return key as DocumentKind;
  }
  if (key.includes("photo") || key === "live_photo") return "photo";
  if (key.includes("sign")) return "signature";
  if (key.includes("aadhaar") || key.includes("aadhar")) return "aadhaar";
  if (key.includes("pan")) return "pan";
  if (key.includes("passport")) return "passport";
  if (key.includes("resume") || key.includes("cv")) return "resume";
  if (key.includes("cheque")) return "cancelled_cheque";
  if (key.includes("bank")) return "bank_details";
  if (key.includes("education") || key.includes("marksheet") || key.includes("grad")) {
    return "education";
  }
  if (key.includes("experience") || key.includes("employment")) return "experience";
  return "other";
}

/**
 * Merge BG-check portal uploads into the onboarding case document list for HR view.
 * Does not replace existing onboarding files; skips duplicates by id / file name.
 */
export async function mergeBgCheckDocumentsIntoCase(
  caseRow: OnboardingCase,
): Promise<OnboardingCase> {
  const bgDocs = await fetchBgDocumentsForCandidate({
    offerId: caseRow.offerId,
    offerCode: caseRow.offerCode,
    candidateId: caseRow.candidateId,
  }).catch(() => []);
  if (!bgDocs.length) return caseRow;

  const existing = caseRow.portal.documents ?? [];
  const byId = new Set(existing.map((d) => d.id));
  const byFile = new Set(existing.map((d) => d.fileName.trim().toLowerCase()).filter(Boolean));

  const imported: OnboardingDocument[] = [];
  for (const d of bgDocs) {
    const fileKey = d.fileName.trim().toLowerCase();
    if (byId.has(d.id) || (fileKey && byFile.has(fileKey))) continue;
    imported.push({
      id: d.id,
      kind: mapBgKindToDocumentKind(d.kind),
      fileName: d.fileName,
      uploadedAt: nowIso(),
      verifyStatus: "verified",
      notes: "Uploaded via BG check portal",
      fileDataUrl: d.fileDataUrl,
      mimeType: d.mimeType,
      source: "bg_check",
    });
    byId.add(d.id);
    if (fileKey) byFile.add(fileKey);
  }
  if (!imported.length) return caseRow;
  return {
    ...caseRow,
    portal: {
      ...caseRow.portal,
      documents: [...existing, ...imported],
    },
  };
}

async function withBgDocumentsOnDraft(
  caseRow: OnboardingCase,
  draft: ReturnType<typeof portalToWizardDraft>,
): Promise<ReturnType<typeof portalToWizardDraft>> {
  const bgDocs = await fetchBgDocumentsForCandidate({
    offerId: caseRow.offerId,
    offerCode: caseRow.offerCode,
    candidateId: caseRow.candidateId,
  }).catch(() => []);
  if (!bgDocs.length) return draft;
  const existing = new Set(
    draft.documents.map((d) => `${d.documentType}|${d.fileName}`.toLowerCase()),
  );
  const imported = bgDocs
    .filter((d) => !existing.has(`${d.label}|${d.fileName}`.toLowerCase()))
    .map((d) => ({
      id: d.id,
      documentType: d.label,
      documentNumber: "",
      issueDate: "",
      expiryDate: "",
      fileName: d.fileName,
      fileDataUrl: d.fileDataUrl,
      uploadedBy: "BG check portal",
      uploadedAt: nowIso(),
      source: "bg_check" as const,
    }));
  if (!imported.length) return draft;
  return { ...draft, documents: [...draft.documents, ...imported] };
}

/** Create employee profile after HR approval. Activates immediately if joining date has passed. */
export async function completeOnboarding(
  caseId: string,
  opts?: {
    employeeCode?: string;
    employeeIdMode?: "auto" | "manual";
    shiftId?: string;
    managementGroupId?: string;
    managementGroupName?: string;
  },
): Promise<OnboardingCase | null> {
  const localCase = getCaseById(caseId);
  if (!localCase) return null;

  // Prefer clear PII from API for employee import; HR list views stay masked
  const full = await fetchPortalFullCase(caseId);
  let c: OnboardingCase = full
    ? {
        ...localCase,
        ...full,
        portal: full.portal,
        status: localCase.status,
        checklist: localCase.checklist,
        employeeId: localCase.employeeId,
        employeeIdMode: localCase.employeeIdMode ?? full.employeeIdMode,
        assignedEmployeeCode: localCase.assignedEmployeeCode ?? full.assignedEmployeeCode,
      }
    : localCase;

  if (!["ready_to_join"].includes(c.status)) {
    throw new Error("Approve the candidate submission before completing onboarding.");
  }
  if (!c.portal.submittedAt) {
    throw new Error("Candidate has not submitted the onboarding portal yet.");
  }

  c = await mergeBgGovernmentIdsIntoCase(c);

  const activateNow = isJoiningDateReached(c.joiningDate);
  const employeeCode = await resolveOnboardingEmployeeCode(c, opts);

  const apiOnboardingId = (c as OnboardingCase & { apiOnboardingId?: string }).apiOnboardingId;
  let employmentId =
    (c as OnboardingCase & { apiEmploymentId?: string }).apiEmploymentId || "";
  let employeeUuid = c.employeeId || "";

  if (apiOnboardingId) {
    try {
      if (!employmentId) {
        const res = await resourceService.action<Record<string, unknown>>(
          "/recruitment/onboarding",
          apiOnboardingId,
          "complete",
          {
            designation: c.designation || "Employee",
            management_group_id: opts?.managementGroupId || null,
            employee_code: employeeCode,
          },
        );
        employeeUuid = String(res.data?.employee_id ?? employeeUuid);
        employmentId = String(res.data?.hr_employment_request_id ?? "");
      }

      if (activateNow && employmentId) {
        await resourceService.action("/hr/employment", employmentId, "activate", {
          employee_code: employeeCode,
          shift_id: opts?.shiftId || null,
          management_group_id: opts?.managementGroupId || null,
          start_probation: employmentDurationKind(c.employmentType) === "probation" && (Number(c.probationPeriodDays) || 0) > 0,
          probation_days:
            employmentDurationKind(c.employmentType) === "probation" ? Number(c.probationPeriodDays) || 0 : 0,
          mark_payroll_eligible: true,
        });
      }

      // Import portal personal / IDs / bank / photo onto the employee record
      if (employeeUuid) {
        const startProbation =
          employmentDurationKind(c.employmentType) === "probation" &&
          (Number(c.probationPeriodDays) || 0) > 0;
        const lifecycle = activateNow ? (startProbation ? "probation" : "active") : "onboarding";
        await applyOnboardingPortalToEmployee(
          employeeUuid,
          await withBgDocumentsOnDraft(
            c,
            portalToWizardDraft(
              {
                ...c,
                managementGroupId: opts?.managementGroupId || c.managementGroupId,
                managementGroupName: opts?.managementGroupName || c.managementGroupName,
              },
              employeeCode,
              lifecycle,
            ),
          ),
        );
      }

      const checklist = buildPostJoinChecklist().map((item) =>
        ["GEN_EMP_ID", "CREATE_PROFILE", "APPROVE_INFO"].includes(item.code)
          ? { ...item, status: "done" as const, completedAt: nowIso() }
          : item,
      );
      const next = {
        ...c,
        employeeId: employeeCode,
        apiEmploymentId: employmentId,
        managementGroupId: opts?.managementGroupId || c.managementGroupId,
        managementGroupName: opts?.managementGroupName || c.managementGroupName,
        checklist,
        status: activateNow ? "joined" : "pending_join",
        activatedAt: activateNow ? nowIso() : undefined,
        progressPct: activateNow ? 100 : 96,
      } as OnboardingCase & { apiEmploymentId?: string };
      appendOnboardingAudit({
        caseId,
        action: activateNow ? "activate_employee" : "complete_onboarding",
        detail: activateNow
          ? `Activated Emp ID ${employeeCode}; employment ${employmentId || "n/a"}`
          : `Employee profile created (${employeeCode}); activation pending until ${c.joiningDate || "joining date"}`,
        actor: actor(),
      });
      return persistOnboardingCase(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Completion failed";
      appendOnboardingAudit({
        caseId,
        action: "complete_onboarding_failed",
        detail: msg,
        actor: actor(),
      });
      throw err;
    }
  }

  const nameParts = c.candidateName.trim().split(/\s+/);
  const firstName = nameParts[0] || c.candidateName;
  const lastName = nameParts.slice(1).join(" ");

  const remembered = rememberedEmployeeCode(caseId);
  const existingLocal = remembered
    ? listLocalEmployees().find(
        (row) => row.employeeCode === remembered || row.id === remembered,
      )
    : undefined;
  const local =
    existingLocal ??
    registerLocalEmployee({
      firstName,
      lastName,
      email: c.candidateEmail,
      phone: c.candidatePhone,
      department: c.department,
      designation: c.designation,
      branch: c.branch,
      shift: c.shift,
      leavePolicy: c.leavePolicy,
      employmentType: c.employmentType,
      reportingManager: c.reportingManager,
      joiningDate: c.joiningDate,
      employeeCode: remembered || employeeCode,
      lifecycleStatus: activateNow ? "probation" : "onboarding",
    });

  await applyOnboardingPortalToEmployee(
    local.id,
    await withBgDocumentsOnDraft(
      c,
      portalToWizardDraft(
        {
          ...c,
          managementGroupId: opts?.managementGroupId || c.managementGroupId,
          managementGroupName: opts?.managementGroupName || c.managementGroupName,
        },
        local.employeeCode,
        activateNow ? "probation" : "onboarding",
      ),
    ),
  );

  const checklist = buildPostJoinChecklist().map((item) =>
    ["GEN_EMP_ID", "CREATE_PROFILE", "APPROVE_INFO"].includes(item.code)
      ? { ...item, status: "done" as const, completedAt: nowIso() }
      : item,
  );
  const next: OnboardingCase = {
    ...c,
    employeeId: local.employeeCode,
    managementGroupId: opts?.managementGroupId || c.managementGroupId,
    managementGroupName: opts?.managementGroupName || c.managementGroupName,
    checklist,
    status: activateNow ? "joined" : "pending_join",
    activatedAt: activateNow ? nowIso() : undefined,
    progressPct: activateNow ? 100 : 96,
  };
  rememberActivatedEmployee(caseId, local.employeeCode);

  appendOnboardingAudit({
    caseId,
    action: activateNow ? "activate_employee" : "complete_onboarding",
    detail: activateNow
      ? `Local activate Emp ID ${local.employeeCode}`
      : `Local profile ${local.employeeCode} - pending activation until ${c.joiningDate || "joining date"}`,
    actor: actor(),
  });
  return persistOnboardingCase(next);
}

/** Activate a pending employee on or after joining date. */
export async function activateOnboardingEmployee(
  caseId: string,
  opts?: {
    employeeCode?: string;
    shiftId?: string;
    managementGroupId?: string;
    managementGroupName?: string;
  },
): Promise<OnboardingCase | null> {
  const c = getCaseById(caseId);
  if (!c) return null;

  if (c.status !== "pending_join") {
    throw new Error("Complete onboarding first to create the employee profile.");
  }
  if (!isJoiningDateReached(c.joiningDate)) {
    throw new Error(
      `Joining date is ${c.joiningDate}. Activation is available on or after that date.`,
    );
  }
  if (!c.employeeId) {
    throw new Error("Employee profile not found for this onboarding case.");
  }

  const employeeCode = (opts?.employeeCode || c.employeeId).trim().toUpperCase();
  const apiOnboardingId = (c as OnboardingCase & { apiOnboardingId?: string }).apiOnboardingId;
  const employmentId =
    (c as OnboardingCase & { apiEmploymentId?: string }).apiEmploymentId || "";

  if (apiOnboardingId && employmentId) {
    try {
      await resourceService.action("/hr/employment", employmentId, "activate", {
        employee_code: employeeCode,
        shift_id: opts?.shiftId || null,
        management_group_id: opts?.managementGroupId || c.managementGroupId || null,
        start_probation:
          employmentDurationKind(c.employmentType) === "probation" &&
          (Number(c.probationPeriodDays) || 0) > 0,
        probation_days:
          employmentDurationKind(c.employmentType) === "probation"
            ? Number(c.probationPeriodDays) || 0
            : 0,
        mark_payroll_eligible: true,
      });

      const startProbation =
        employmentDurationKind(c.employmentType) === "probation" &&
        (Number(c.probationPeriodDays) || 0) > 0;
      updateLocalEmployeeLifecycle(employeeCode, startProbation ? "probation" : "active");
      // Also update extension keyed by prior UUID if HR store used it
      if (c.employeeId && c.employeeId !== employeeCode) {
        updateLocalEmployeeLifecycle(c.employeeId, startProbation ? "probation" : "active");
      }

      // Re-import portal contact / email / gender / DOB / gov IDs onto the employee record
      try {
        const full = await mergeBgGovernmentIdsIntoCase(
          (await fetchPortalFullCase(caseId).catch(() => null)) ?? c,
        );
        const draft = await withBgDocumentsOnDraft(
          full,
          portalToWizardDraft(
            {
              ...full,
              managementGroupId: opts?.managementGroupId || c.managementGroupId,
              managementGroupName: opts?.managementGroupName || c.managementGroupName,
            },
            employeeCode,
            startProbation ? "probation" : "active",
          ),
        );
        const apiUuid =
          (c as OnboardingCase & { apiEmployeeId?: string }).apiEmployeeId ||
          (c.employeeId && c.employeeId !== employeeCode ? c.employeeId : "");
        if (apiUuid) {
          await applyOnboardingPortalToEmployee(apiUuid, draft);
        }
        await applyOnboardingPortalToEmployee(employeeCode, draft);
      } catch {
        /* activation still succeeds even if portal re-import fails */
      }

      const next = upsertCase({
        ...c,
        employeeId: employeeCode,
        managementGroupId: opts?.managementGroupId || c.managementGroupId,
        managementGroupName: opts?.managementGroupName || c.managementGroupName,
        status: "joined",
        activatedAt: nowIso(),
        progressPct: 100,
      });
      appendOnboardingAudit({
        caseId,
        action: "activate_employee",
        detail: `Activated Emp ID ${employeeCode}; employment ${employmentId}`,
        actor: actor(),
      });
      if (!next) {
        throw new Error("Could not save activation. Browser storage is full.");
      }
      return persistOnboardingCase(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Activation failed";
      appendOnboardingAudit({
        caseId,
        action: "activate_employee_failed",
        detail: msg,
        actor: actor(),
      });
      throw err;
    }
  }

  updateLocalEmployeeLifecycle(c.employeeId, "probation");

  try {
    const full = await mergeBgGovernmentIdsIntoCase(
      (await fetchPortalFullCase(caseId).catch(() => null)) ?? c,
    );
    const draft = await withBgDocumentsOnDraft(
      full,
      portalToWizardDraft(
        {
          ...full,
          managementGroupId: opts?.managementGroupId || c.managementGroupId,
          managementGroupName: opts?.managementGroupName || c.managementGroupName,
        },
        employeeCode,
        "probation",
      ),
    );
    if (c.employeeId && c.employeeId !== employeeCode) {
      await applyOnboardingPortalToEmployee(c.employeeId, draft);
    }
    await applyOnboardingPortalToEmployee(employeeCode, draft);
  } catch {
    /* ignore */
  }

  const next = upsertCase({
    ...c,
    employeeId: employeeCode,
    managementGroupId: opts?.managementGroupId || c.managementGroupId,
    managementGroupName: opts?.managementGroupName || c.managementGroupName,
    status: "joined",
    activatedAt: nowIso(),
    progressPct: 100,
  });
  appendOnboardingAudit({
    caseId,
    action: "activate_employee",
    detail: `Local activate Emp ID ${employeeCode}`,
    actor: actor(),
  });
  if (!next) {
    throw new Error("Could not save activation. Browser storage is full.");
  }
  return persistOnboardingCase(next);
}

/** @deprecated Use completeOnboarding or activateOnboardingEmployee */
export async function activateEmployee(
  caseId: string,
  opts?: { employeeCode?: string; shiftId?: string },
): Promise<OnboardingCase | null> {
  const c = getCaseById(caseId);
  if (!c) return null;
  if (c.status === "pending_join") {
    return activateOnboardingEmployee(caseId, opts);
  }
  return completeOnboarding(caseId, opts);
}

export function exportOnboardingCsv(cases: OnboardingCase[]): string {
  const header = [
    "Case",
    "Candidate",
    "Email",
    "Offer",
    "Joining Date",
    "Department",
    "Designation",
    "Status",
    "Progress %",
    "Employee ID",
  ];
  const lines = cases.map((c) =>
    [
      c.caseCode,
      c.candidateName,
      c.candidateEmail,
      c.offerCode,
      c.joiningDate,
      c.department,
      c.designation,
      c.status,
      String(c.progressPct),
      c.employeeId ?? "",
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(","),
  );
  return [header.join(","), ...lines].join("\n");
}

export function downloadTextFile(filename: string, content: string, mime = "text/csv"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function joiningThisWeek(cases: OnboardingCase[]): OnboardingCase[] {
  const now = new Date();
  const start = new Date(now);
  start.setDate(now.getDate() - now.getDay());
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const a = start.toISOString().slice(0, 10);
  const b = end.toISOString().slice(0, 10);
  return cases.filter((c) => c.joiningDate >= a && c.joiningDate <= b);
}

export function stepIndex(step: PortalStepId): number {
  return PORTAL_STEPS.findIndex((s) => s.id === step);
}
