"use client";

import { newUuid } from "@/lib/uuid";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type InputHTMLAttributes,
  type ReactNode,
  type SetStateAction,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Award,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  ChevronLeft,
  Contact,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  Landmark,
  Laptop,
  Pencil,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  UserMinus,
  UserRound,
  Wallet,
  X,
} from "lucide-react";

import { DocumentPreviewContent } from "@/components/hr/shared/document-preview-content";
import { EmployeeAssetsTab } from "@/components/hr/workforce/employee-assets-tab";
import {
  EmsAvatar,
  EmsFormGrid,
  EmsSkeleton,
  EmsTabBar,
} from "@/components/hr/workforce/ems-primitives";
import { HrEmptyState, HrStatusBadge } from "@/components/hr/hr-primitives";
import {
  SetupDrawer,
  SetupField,
  SetupInput,
  SetupSelect,
  SetupTextarea,
} from "@/components/hr/setup/setup-drawer";
import { toast, SetupToastHost } from "@/components/hr/setup/setup-toast";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { COUNTRY_OPTIONS, INDIA_STATE_OPTIONS } from "@/config/geo-options";
import {
  ALLOWED_DOC_TYPES,
  MAX_DOCUMENT_BYTES,
  backfillEmployeeGovernmentIdsFromBg,
  loadBgDocumentsForEmployee,
  loadEmployeeDirectory,
  loadEmployeeRecordById,
  readFileAsDataUrl,
  updateEmployeeRecord,
} from "@/services/employee-management-service";
import type { BgDocumentDisplay } from "@/services/bg-check-portal-service";
import { ApiClientError, resourceService, formatApiError } from "@/services/api-client";
import {
  assignEmployeeSalary,
  listSalaryRevisionsForEmployee,
  loadPayrollDirectory,
} from "@/services/payroll-management-service";
import { formatInr } from "@/services/payroll-service";
import {
  listEmployeeDocumentTypes,
  listEntityOptions,
  type EmployeeDocumentCatalogItem,
} from "@/services/hr-setup-service";
import type { SalaryRevision } from "@/types/payroll-management";
import { resolveOrgHeadsForEmployment } from "@/lib/hr/org-heads";
import {
  formatEmploymentTypeLabel,
  formatMaritalStatusLabel,
  formatRelationshipLabel,
  EMPLOYMENT_TYPE_OPTIONS,
  GENDER_OPTIONS,
  LIFECYCLE_STATUS_OPTIONS,
  MARITAL_STATUS_OPTIONS,
  RELATIONSHIP_OPTIONS,
  employmentDurationKind,
} from "@/config/hr-master-options";
import type {
  BankDetails,
  EmployeeDocumentItem,
  EmployeeRecord,
  EmployeeWizardDraft,
  EmploymentInfo,
  GovernmentIds,
  PersonalInfo,
} from "@/types/employee-management";
import { emptyBank, emptyEducationEntry } from "@/types/employee-management";
import {
  amountOnly,
  digitsOnly,
  lettersOnly,
  validateAadhaar,
  validateBankAccount,
  validateEmail,
  validateIfsc,
  validateMobile,
  validatePan,
  validatePincode,
  validateUan,
  validateEsic,
  validateYear,
} from "@/lib/employee-validators";
import { listSalaryStructureOptions } from "@/services/hr-master-connector";
import {
  looksMasked,
  maskAadhaar,
  maskAccount as maskAccountNumber,
  maskAddress,
  maskDob,
  maskEmail,
  maskKeepLast,
  maskPan,
  maskPhone,
} from "@/lib/pii-mask";
import { formatDateDdMmYyyy, toIsoDate } from "@/lib/format-date";
import { cn } from "@/lib/utils";

/** Masked-by-default PII with a View toggle to reveal cleartext. */
function PiiRevealValue({
  value,
  mask,
  empty = "-",
  mono = false,
}: {
  value?: string | null;
  mask: (raw: string) => string;
  empty?: string;
  mono?: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  const raw = (value ?? "").trim();
  if (!raw || raw === "-") {
    return <span className="text-sm text-foreground">{empty}</span>;
  }
  // API may already return masked ciphertext placeholders — nothing further to reveal.
  if (looksMasked(raw)) {
    return (
      <span className={cn("break-words text-sm text-foreground", mono && "font-mono text-[13px]")}>
        {raw}
      </span>
    );
  }
  const shown = revealed ? raw : mask(raw) || empty;

  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span
        className={cn(
          "min-w-0 break-words text-sm text-foreground",
          mono && "font-mono text-[13px] tracking-wide",
        )}
      >
        {shown}
      </span>
      <button
        type="button"
        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors duration-200 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={revealed ? "Hide sensitive value" : "View sensitive value"}
        title={revealed ? "Hide" : "View"}
        onClick={() => setRevealed((v) => !v)}
      >
        {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        <span>{revealed ? "Hide" : "View"}</span>
      </button>
    </span>
  );
}

const TABS = [
  { id: "overview", label: "Overview", icon: UserRound },
  { id: "employment", label: "Employment", icon: BriefcaseBusiness },
  { id: "gov", label: "Gov IDs", icon: ShieldCheck },
  { id: "bank", label: "Bank", icon: Landmark },
  { id: "documents", label: "Docs", icon: FileText },
  { id: "certificates", label: "Certificate", icon: Award },
  { id: "assets", label: "Assets", icon: Laptop },
  { id: "attendance", label: "Attendance", icon: CalendarDays },
  { id: "leave", label: "Leave", icon: Contact },
  { id: "payroll", label: "Payroll", icon: Wallet },
  { id: "separation", label: "Offboarding", icon: UserMinus },
];

type ProfileEditSection =
  | "choose"
  | "personal"
  | "employment"
  | "government"
  | "bank"
  | "salary"
  | "education"
  | "history"
  | "documents";

const EDIT_SECTIONS: {
  id: Exclude<ProfileEditSection, "choose">;
  title: string;
  description: string;
  icon: typeof UserRound;
}[] = [
  { id: "personal", title: "Personal & contact", description: "Identity, contact details, addresses, and emergency contact.", icon: UserRound },
  { id: "employment", title: "Employment", description: "Organisation, role, manager, work location, and status.", icon: Building2 },
  { id: "government", title: "Government IDs", description: "Tax, identity, statutory, and licence details.", icon: ShieldCheck },
  {
    id: "bank",
    title: "Bank account",
    description: "Personal onboarding account and company-opened salary account.",
    icon: Landmark,
  },
  {
    id: "salary",
    title: "Payroll & salary",
    description: "Salary structure, statutory deductions, tax setup, and salary credit account.",
    icon: BriefcaseBusiness,
  },
  { id: "education", title: "Education", description: "Qualifications, institutions, and certificates.", icon: GraduationCap },
  { id: "history", title: "Previous employment", description: "Prior employers and work history.", icon: Contact },
  { id: "documents", title: "Documents", description: "Employee documents and file metadata.", icon: FileText },
];

type LinkedData = {
  attendance: Record<string, unknown>[];
  leaveRequests: Record<string, unknown>[];
  leaveBalances: Record<string, unknown>[];
  hrDocuments: Record<string, unknown>[];
  payslips: Record<string, unknown>[];
  salaries: Record<string, unknown>[];
  separation: Record<string, unknown>[];
  salaryRevisions: SalaryRevision[];
};

function asRows(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  }
  return [];
}

function matchesEmployee(row: Record<string, unknown>, employeeId: string, employeeCode: string) {
  const id = String(row.employee_id ?? "");
  const code = String(row.employee_code ?? "");
  return id === employeeId || (employeeCode && code === employeeCode);
}

function splitDisplayName(displayName: string): { first: string; last: string } {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0]!, last: "" };
  return { first: parts[0]!, last: parts.slice(1).join(" ") };
}

function personalDraftFromRecord(record: EmployeeRecord): PersonalInfo {
  const p = record.extension.personal;
  const names = splitDisplayName(record.displayName);
  return {
    ...p,
    firstName: p.firstName.trim() || names.first,
    lastName: p.lastName.trim() || names.last,
    gender: (p.gender || record.gender || "").trim().toLowerCase(),
    dateOfBirth: toIsoDate(p.dateOfBirth),
    maritalStatus: (p.maritalStatus || "").trim().toLowerCase(),
    nationality: p.nationality.trim() || "Indian",
    mobile: p.mobile.trim() || record.mobile,
    officialEmail: p.officialEmail.trim() || record.officialEmail,
    profilePhotoDataUrl: p.profilePhotoDataUrl || record.profilePhotoDataUrl,
  };
}

function employmentDraftFromRecord(record: EmployeeRecord): EmploymentInfo {
  const e = record.extension.employment;
  const clean = (value: string, fallback = "") => {
    const v = (value || "").trim();
    return !v || v === "-" ? fallback : v;
  };
  return {
    ...e,
    employeeCode: clean(e.employeeCode, record.employeeCode),
    joiningDate: (e.joiningDate || record.joiningDate || "").slice(0, 10),
    departmentId: clean(e.departmentId, record.departmentId),
    departmentName: clean(e.departmentName, clean(record.departmentName)),
    designationName: clean(e.designationName, clean(record.designationName)),
    branchId: clean(e.branchId, record.branchId),
    branchName: clean(e.branchName, clean(record.branchName)),
    locationId: clean(e.locationId, record.locationId),
    location: clean(e.location, clean(record.locationName)),
    reportingManagerId: clean(e.reportingManagerId, record.reportingManagerId),
    reportingManagerName: clean(e.reportingManagerName, clean(record.reportingManagerName)),
    employmentType: clean(e.employmentType, record.employmentType) || "permanent",
    lifecycleStatus: e.lifecycleStatus || record.lifecycleStatus || "active",
  };
}

function wizardDraftFromRecord(record: EmployeeRecord): EmployeeWizardDraft {
  return {
    personal: personalDraftFromRecord(record),
    employment: employmentDraftFromRecord(record),
    governmentIds: record.extension.governmentIds,
    bank: {
      ...record.extension.bank,
      confirmAccountNumber:
        record.extension.bank.confirmAccountNumber || record.extension.bank.accountNumber,
    },
    companyBank: {
      ...(record.extension.companyBank ?? emptyBank()),
      confirmAccountNumber:
        record.extension.companyBank?.confirmAccountNumber ||
        record.extension.companyBank?.accountNumber ||
        "",
    },
    salary: record.extension.salary,
    documents: record.extension.documents,
    education: record.extension.education ?? [],
    previousEmployment: record.extension.previousEmployment ?? [],
  };
}

/**
 * Profile edit allows partial saves: empty fields do not block Save.
 * Only reject values that are present but invalid (format / mismatch).
 */
function validatePersonalEdit(p: PersonalInfo): string | null {
  if (p.firstName.trim() && !lettersOnly(p.firstName).trim()) {
    return "First name: use letters only";
  }
  if (p.lastName.trim() && !lettersOnly(p.lastName).trim()) {
    return "Last name: use letters only";
  }
  const mobileErr = validateMobile(p.mobile, { required: false, label: "Emp. Contact No." });
  if (mobileErr) return mobileErr;
  const officialErr = validateEmail(p.officialEmail, { required: false, label: "Official email" });
  if (officialErr) return officialErr;
  const personalErr = validateEmail(p.personalEmail, { required: false, label: "Personal email" });
  if (personalErr) return personalErr;
  const pinCur = validatePincode(p.currentAddress.pincode || "", { required: false });
  if (pinCur) return `Current address: ${pinCur}`;
  const pinPer = validatePincode(p.permanentAddress.pincode || "", { required: false });
  if (pinPer) return `Permanent address: ${pinPer}`;
  if (p.emergency.name.trim() && !lettersOnly(p.emergency.name).trim()) {
    return "Family Member Name: use letters only";
  }
  const emPhone = validateMobile(p.emergency.phone, {
    required: false,
    label: "Emergency contact",
  });
  if (emPhone) return emPhone;
  return null;
}

function validateEmploymentEdit(_e: EmploymentInfo): string | null {
  // All employment fields optional on edit — incomplete org data must not block a single-field save.
  return null;
}

function validateGovernmentEdit(g: GovernmentIds): string | null {
  const aad = validateAadhaar(g.aadhaar, { required: false });
  if (aad) return aad;
  const pan = validatePan(g.pan, { required: false });
  if (pan) return pan;
  const uan = validateUan(g.uan || "");
  if (uan) return uan;
  const esic = validateEsic(g.esic || "");
  if (esic) return esic;
  return null;
}

function validateBankEdit(b: BankDetails, label: string): string | null {
  // Empty / incomplete bank OK on edit. Validate format only for filled fields.
  if (b.accountHolderName.trim() && !lettersOnly(b.accountHolderName).trim()) {
    return `${label}: account holder name: use letters only`;
  }
  const acc = validateBankAccount(b.accountNumber, b.confirmAccountNumber || b.accountNumber, {
    required: false,
  });
  if (acc) return `${label}: ${acc}`;
  const ifsc = validateIfsc(b.ifsc, { required: false });
  if (ifsc) return `${label}: ${ifsc}`;
  return null;
}

function validateEducationEdit(rows: EmployeeWizardDraft["education"]): string | null {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const n = i + 1;
    const started = Boolean(
      row.degree.trim() || row.institution.trim() || row.grade.trim() || row.year.trim(),
    );
    if (!started) continue;
    const yr = validateYear(row.year || "");
    if (row.year.trim() && yr) return `Qualification ${n}: ${yr}`;
  }
  return null;
}

function validateSalaryEdit(s: EmployeeWizardDraft["salary"]): string | null {
  // Allow saving structure alone or amounts alone; both empty is also fine (no-op salary).
  if (s.ctc.trim() && Number.isNaN(Number(String(s.ctc).replace(/,/g, "")))) {
    return "CTC must be a number";
  }
  if (s.basicSalary.trim() && Number.isNaN(Number(String(s.basicSalary).replace(/,/g, "")))) {
    return "Basic salary must be a number";
  }
  return null;
}

function validateHistoryEdit(rows: EmployeeWizardDraft["previousEmployment"]): string | null {
  // Partial employer rows allowed — empty company/designation no longer blocks Save.
  return null;
}

/** Match profile / BG / onboarding labels for the same logical document. */
function documentTypeAliases(label: string): string[] {
  const raw = label.trim();
  const lower = raw.toLowerCase();
  const aliases = new Set<string>([raw]);
  if (lower.includes("cheque") || lower.includes("passbook")) {
    aliases.add("Cancelled Cheque");
    aliases.add("Cancelled Cheque / Passbook");
  }
  if (lower === "aadhaar" || lower.includes("aadhaar")) {
    aliases.add("Aadhaar");
    aliases.add("Aadhaar card (scan / photo)");
  }
  if (lower === "pan" || lower.includes("pan card")) {
    aliases.add("PAN");
    aliases.add("PAN card (scan / photo)");
  }
  if (lower === "photo") aliases.add("Photo");
  return [...aliases];
}

function hasDocumentOfType(docs: EmployeeDocumentItem[], label: string): boolean {
  const aliases = new Set(documentTypeAliases(label).map((a) => a.toLowerCase()));
  return docs.some(
    (d) =>
      aliases.has(d.documentType.trim().toLowerCase()) && Boolean(d.fileName || d.fileDataUrl),
  );
}

function validateDocumentsEdit(_docs: EmployeeDocumentItem[]): string | null {
  // Document completeness is tracked in the UI checklist; missing docs must not block Save.
  return null;
}

function validateEditSection(
  section: ProfileEditSection,
  draft: EmployeeWizardDraft,
): string | null {
  if (section === "personal") return validatePersonalEdit(draft.personal);
  if (section === "employment") return validateEmploymentEdit(draft.employment);
  if (section === "government") return validateGovernmentEdit(draft.governmentIds);
  if (section === "bank") {
    const personalErr = validateBankEdit(draft.bank, "Personal account (onboarding)");
    if (personalErr) return personalErr;
    if (bankFilled(draft.companyBank)) {
      return validateBankEdit(draft.companyBank, "Company salary account");
    }
    return null;
  }
  if (section === "salary") {
    const salaryErr = validateSalaryEdit(draft.salary);
    if (salaryErr) return salaryErr;
    if (bankFilled(draft.companyBank)) {
      return validateBankEdit(draft.companyBank, "Salary credit account");
    }
    return null;
  }
  if (section === "education") return validateEducationEdit(draft.education);
  if (section === "history") return validateHistoryEdit(draft.previousEmployment);
  if (section === "documents") return validateDocumentsEdit(draft.documents);
  return null;
}

function bankFilled(b?: BankDetails | null) {
  if (!b) return false;
  return Boolean(b.accountNumber || b.ifsc || b.bankName || b.accountHolderName);
}

function maskAccount(account?: string) {
  if (!account) return "-";
  return maskAccountNumber(account) || "-";
}

function formatAttendanceMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Date(y, m - 1, 1).toLocaleString(undefined, { month: "long", year: "numeric" });
}

function formatAttendanceTime(value: unknown): string {
  if (value == null || value === "") return "-";
  const s = String(value);
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (s.length >= 16 && s.includes("T")) return s.slice(11, 16);
  if (/^\d{2}:\d{2}/.test(s)) return s.slice(0, 5);
  return s;
}

type LinkedBucket =
  | "attendance"
  | "leave"
  | "documents"
  | "payroll"
  | "separation";

function emptyLinkedData(employeeId: string): LinkedData {
  return {
    attendance: [],
    leaveRequests: [],
    leaveBalances: [],
    hrDocuments: [],
    payslips: [],
    salaries: [],
    separation: [],
    salaryRevisions: listSalaryRevisionsForEmployee(employeeId),
  };
}

function linkedBucketsForTab(tabId: string): LinkedBucket[] {
  switch (tabId) {
    case "attendance":
      return ["attendance"];
    case "leave":
      return ["leave"];
    case "documents":
      return ["documents"];
    case "payroll":
      return ["payroll"];
    case "separation":
      return ["separation"];
    default:
      return [];
  }
}

async function loadLinkedBuckets(
  employeeId: string,
  employeeCode: string,
  buckets: LinkedBucket[],
): Promise<Partial<LinkedData>> {
  const filter = (rows: Record<string, unknown>[]) =>
    rows.filter((r) => matchesEmployee(r, employeeId, employeeCode));
  const out: Partial<LinkedData> = {};
  const tasks: Promise<void>[] = [];

  if (buckets.includes("attendance")) {
    tasks.push(
      resourceService
        .list("/hr/attendance", { page_size: 200, employee_id: employeeId })
        .catch(() => ({ data: [] }))
        .then((res) => {
          out.attendance = filter(asRows(res.data));
        }),
    );
  }
  if (buckets.includes("leave")) {
    tasks.push(
      Promise.all([
        resourceService.list("/hr/leave-requests", { page_size: 200 }).catch(() => ({ data: [] })),
        resourceService.list("/hr/leave-balances", { page_size: 200 }).catch(() => ({ data: [] })),
      ]).then(([leaveRequests, leaveBalances]) => {
        out.leaveRequests = filter(asRows(leaveRequests.data));
        out.leaveBalances = filter(asRows(leaveBalances.data));
      }),
    );
  }
  if (buckets.includes("documents")) {
    tasks.push(
      resourceService
        .list("/hr/employee-documents", { page_size: 200 })
        .catch(() => ({ data: [] }))
        .then((res) => {
          out.hrDocuments = filter(asRows(res.data));
        }),
    );
  }
  if (buckets.includes("payroll")) {
    tasks.push(
      Promise.all([
        resourceService.list("/payroll/payslips", { page_size: 200 }).catch(() => ({ data: [] })),
        resourceService
          .list("/payroll/employee-salaries", { page_size: 200 })
          .catch(() => ({ data: [] })),
      ]).then(([payslips, salaries]) => {
        out.payslips = filter(asRows(payslips.data));
        out.salaries = filter(asRows(salaries.data));
        out.salaryRevisions = listSalaryRevisionsForEmployee(employeeId);
      }),
    );
  }
  if (buckets.includes("separation")) {
    tasks.push(
      resourceService
        .list("/hr/separation", { page_size: 200 })
        .catch(() => ({ data: [] }))
        .then((res) => {
          out.separation = filter(asRows(res.data));
        }),
    );
  }

  await Promise.all(tasks);
  return out;
}

function salaryCreditLabel(bank?: BankDetails | null): string {
  if (!bankFilled(bank)) return "-";
  const parts = [
    bank?.bankName?.trim(),
    bank?.accountNumber ? maskAccount(bank.accountNumber) : "",
    bank?.ifsc?.trim() ? `IFSC ${bank.ifsc.trim()}` : "",
  ].filter(Boolean);
  return parts.join(" · ") || "-";
}

function latestEffectiveSalary(salaries: Record<string, unknown>[]): {
  ctc: string;
  basic: string;
  structure: string;
  effectiveFrom: string;
} | null {
  if (!salaries.length) return null;
  const sorted = [...salaries].sort((a, b) =>
    String(b.effective_from ?? b.effective_date ?? "").localeCompare(
      String(a.effective_from ?? a.effective_date ?? ""),
    ),
  );
  const row = sorted[0]!;
  const ctc =
    row.ctc ??
    row.annual_ctc ??
    row.ctc_amount ??
    (row.monthly_ctc != null ? Number(row.monthly_ctc) * 12 : row.gross);
  const basic = row.basic_salary ?? row.basic ?? row.basic_amount;
  return {
    ctc: ctc != null && String(ctc).trim() ? String(ctc) : "-",
    basic: basic != null && String(basic).trim() ? String(basic) : "-",
    structure: String(row.structure_name ?? row.salary_structure_id ?? "-"),
    effectiveFrom: String(row.effective_from ?? row.effective_date ?? "-").slice(0, 10),
  };
}

export function EmployeeProfilePage({ employeeId }: { employeeId: string }) {
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab") ?? "overview";
  const editMode = searchParams.get("edit") === "1";

  const [record, setRecord] = useState<EmployeeRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState(
    ["performance", "training", "activity", "audit", "all-details"].includes(initialTab)
      ? "overview"
      : initialTab,
  );
  const [editOpen, setEditOpen] = useState(editMode);
  const [editSection, setEditSection] = useState<ProfileEditSection>("choose");
  const [draft, setDraft] = useState<EmployeeWizardDraft | null>(null);
  const [employmentOptions, setEmploymentOptions] = useState<
    Awaited<ReturnType<typeof loadEmployeeDirectory>>["options"] | null
  >(null);
  const [entityOptions, setEntityOptions] = useState<{ value: string; label: string }[]>([]);
  const [linked, setLinked] = useState<LinkedData | null>(null);
  const [linkedLoading, setLinkedLoading] = useState(false);
  const [bgDocs, setBgDocs] = useState<BgDocumentDisplay[]>([]);
  const loadedBucketsRef = useRef<Set<LinkedBucket>>(new Set());
  const bgDocsLoadedRef = useRef(false);
  const [attendanceMonth, setAttendanceMonth] = useState<string>("all");
  const [attendanceStatus, setAttendanceStatus] = useState<"all" | "present" | "absent">("all");

  const load = useCallback(async () => {
    setLoading(true);
    setLinked(null);
    loadedBucketsRef.current = new Set();
    bgDocsLoadedRef.current = false;
    setBgDocs([]);
    try {
      const [{ record: foundRaw, options }, entities] = await Promise.all([
        loadEmployeeRecordById(employeeId),
        listEntityOptions(),
      ]);
      if (options.branches.length || options.departments.length || options.companies.length) {
        setEmploymentOptions(options);
      }
      setEntityOptions(entities);
      let found = foundRaw;
      if (found) {
        const needsGov =
          !found.extension.governmentIds.aadhaar?.trim() ||
          !found.extension.governmentIds.pan?.trim();
        if (needsGov) {
          found = await backfillEmployeeGovernmentIdsFromBg(found);
        }
      }
      setRecord(found);
      if (found) {
        setDraft(wizardDraftFromRecord(found));
        setLinked(emptyLinkedData(found.id));
      }
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!initialTab) return;
    if (["performance", "training", "activity", "audit"].includes(initialTab)) {
      setTab("overview");
      return;
    }
    setTab(initialTab);
  }, [initialTab]);

  // Edit drawer needs full directory picklists — load only when Edit opens.
  useEffect(() => {
    if (!editOpen || employmentOptions) return;
    let cancelled = false;
    void loadEmployeeDirectory()
      .then(({ options }) => {
        if (!cancelled) setEmploymentOptions(options);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [editOpen, employmentOptions]);

  // Linked module rows + BG docs: load only for the active tab (not on first paint).
  useEffect(() => {
    if (!record) return;
    const buckets = linkedBucketsForTab(tab);
    const needBuckets = buckets.filter((b) => !loadedBucketsRef.current.has(b));
    const needBg = tab === "documents" && !bgDocsLoadedRef.current;
    if (!needBuckets.length && !needBg) return;

    let cancelled = false;
    setLinkedLoading(true);
    void (async () => {
      try {
        const [partial, bgDocuments] = await Promise.all([
          needBuckets.length
            ? loadLinkedBuckets(record.id, record.employeeCode, needBuckets)
            : Promise.resolve({} as Partial<LinkedData>),
          needBg
            ? loadBgDocumentsForEmployee(record.employeeCode).catch(() => [])
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        if (needBuckets.length) {
          needBuckets.forEach((b) => loadedBucketsRef.current.add(b));
          setLinked((prev) => ({ ...(prev ?? emptyLinkedData(record.id)), ...partial }));
        }
        if (bgDocuments) {
          bgDocsLoadedRef.current = true;
          setBgDocs(bgDocuments);
        }
      } finally {
        if (!cancelled) setLinkedLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [record, tab]);

  async function saveEdit() {
    if (!record || !draft) return;
    if (editSection !== "choose") {
      const error = validateEditSection(editSection, draft);
      if (error) {
        toast(error, "error");
        return;
      }
    }
    try {
      await updateEmployeeRecord(record, draft);

      // Wire salary + company bank into Payroll assign when editing those sections
      if (editSection === "salary" || editSection === "bank") {
        const structureName = draft.salary.salaryStructure.trim();
        const annualCtc = Number(String(draft.salary.ctc || "").replace(/,/g, "")) || 0;
        const monthlyFromCtc = annualCtc > 0 ? Math.round(annualCtc / 12) : 0;
        const monthlyBasic =
          Number(String(draft.salary.basicSalary || "").replace(/,/g, "")) || 0;
        const monthlyCtc = monthlyFromCtc || monthlyBasic;
        if (structureName && monthlyCtc > 0) {
          try {
            const dir = await loadPayrollDirectory();
            const structure =
              dir.structures.find(
                (s) =>
                  s.name === structureName ||
                  s.id === structureName ||
                  s.name.toLowerCase() === structureName.toLowerCase(),
              ) ?? null;
            if (structure?.id) {
              const bank = draft.companyBank?.accountNumber
                ? draft.companyBank
                : draft.bank;
              await assignEmployeeSalary({
                employeeId: record.id,
                hrEmployeeUuid: record.id,
                employeeCode: record.employeeCode,
                employeeName: record.displayName,
                structureId: structure.id,
                structureName: structure.name,
                effectiveDate:
                  draft.employment.joiningDate || new Date().toISOString().slice(0, 10),
                monthlyCtc,
                annualCtc: monthlyCtc * 12,
                payrollGroup: draft.salary.payrollGroup || "",
                bankAccount: bank.accountNumber || "",
                bankName: bank.bankName || "",
                taxRegime: (draft.salary.incomeTaxRegime === "old" ? "old" : "new") as
                  | "old"
                  | "new",
                salaryStatus: "active",
                department: draft.employment.departmentName || record.departmentName || "",
                employmentId: record.employmentId,
                branchId: draft.employment.branchId || record.branchId,
                departmentId: draft.employment.departmentId || record.departmentId,
                companyId: record.companyId,
              });
            }
          } catch (syncErr) {
            toast(
              formatApiError(
                syncErr,
                "Employee saved, but Payroll salary assign needs a server salary structure.",
              ),
              "error",
            );
          }
        }
      }

      toast("Employee updated", "success");
      setEditOpen(false);
      setEditSection("choose");
      void load();
    } catch (err) {
      toast(formatApiError(err, "Couldn't update. Try again."), "error");
    }
  }

  const attendanceMonthOptions = useMemo(() => {
    const months = new Set<string>();
    for (const r of linked?.attendance ?? []) {
      const ym = String(r.attendance_date ?? "").slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) months.add(ym);
    }
    return Array.from(months).sort().reverse();
  }, [linked?.attendance]);

  const filteredAttendance = useMemo(() => {
    let rows = [...(linked?.attendance ?? [])];
    if (attendanceMonth !== "all") {
      rows = rows.filter((r) => String(r.attendance_date ?? "").startsWith(attendanceMonth));
    }
    if (attendanceStatus !== "all") {
      rows = rows.filter((r) => {
        const st = String(r.attendance_status ?? r.status ?? "").toLowerCase();
        if (attendanceStatus === "present") return st.includes("present");
        return st.includes("absent");
      });
    }
    rows.sort((a, b) =>
      String(b.attendance_date ?? "").localeCompare(String(a.attendance_date ?? "")),
    );
    return rows;
  }, [linked?.attendance, attendanceMonth, attendanceStatus]);

  if (loading && !record) return <EmsSkeleton rows={8} />;

  if (!record) {
    return (
      <HrEmptyState
        title="Employee not found"
        description="This profile may have been archived or you lack access."
        action={
          <Link href="/hr/workforce">
            <Button size="sm" className="cursor-pointer transition-colors duration-200">
              Back to directory
            </Button>
          </Link>
        }
      />
    );
  }


  return (
    <div className="space-y-5">
      <SetupToastHost />
      <PageHeader
        title={record.displayName}
        description={`${record.employeeCode}${record.departmentName ? ` · ${record.departmentName}` : ""}`}
        backHref="/hr/workforce"
        backLabel="Employees"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => {
                setEditSection("choose");
                setEditOpen(true);
              }}
            >
              <Pencil className="size-3.5" />
              Edit
            </Button>
          </div>
        }
      />

      <div className="flex flex-col overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm sm:flex-row">
        <div className="flex shrink-0 items-center justify-center p-4 sm:border-r sm:border-border/70">
          <EmsAvatar
            name={record.displayName}
            photoUrl={record.profilePhotoDataUrl}
            size="xl"
            shape="rounded"
          />
        </div>
        <div className="min-w-0 flex-1 grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3 text-sm">
          <Info label="Employee ID" value={record.employeeCode} />
          <Info
            label="Legal entity"
            value={record.extension.employment.entityName || "-"}
          />
          <Info label="Department" value={record.departmentName} />
          <Info label="Designation" value={record.designationName} />
          <Info label="Reporting manager" value={record.reportingManagerName} />
          <Info label="Branch" value={record.branchName} />
          <Info label="Joined" value={formatDateDdMmYyyy(record.joiningDate) || record.joiningDate || "-"} />
          <Info label="Employment type" value={formatEmploymentTypeLabel(record.employmentType)} />
          <Info label="Status" value={<HrStatusBadge status={record.lifecycleStatus} />} />
          <Info
            label="cache email id"
            value={<PiiRevealValue value={record.officialEmail} mask={maskEmail} />}
          />
          <Info
            label="Emp. Contact No."
            value={<PiiRevealValue value={record.mobile} mask={maskPhone} mono />}
          />
        </div>
      </div>

      <EmsTabBar tabs={TABS} active={tab} onChange={setTab} />

      <div className="min-h-[200px] rounded-xl border border-border/70 bg-card p-4 shadow-sm">
        {tab === "overview" ? (
          <OverviewTab record={record} />
        ) : null}

        {tab === "employment" ? (
          <EmsFormGrid>
            <Info
              label="Legal entity"
              value={record.extension.employment.entityName || "-"}
            />
            <Info label="Grade" value={record.extension.employment.grade || "-"} />
            <Info label="Job level" value={record.extension.employment.jobLevel || "-"} />
            <Info label="Shift" value={record.extension.employment.shiftName || "-"} />
            <Info label="Location" value={record.locationName || record.extension.employment.location || "-"} />
            {employmentDurationKind(record.employmentType) === "probation" ? (
              <Info
                label="Probation days"
                value={record.extension.employment.probationPeriodDays || "-"}
              />
            ) : null}
            {employmentDurationKind(record.employmentType) === "training" ? (
              <Info
                label="Training duration (days)"
                value={record.extension.employment.trainingDurationDays || "-"}
              />
            ) : null}
            <Info
              label="Confirmation"
              value={record.extension.employment.confirmationDate || "-"}
            />
            <Info label="Department" value={record.departmentName} />
            <Info label="Designation" value={record.designationName} />
            <Info label="Reporting manager" value={record.reportingManagerName} />
            <Info label="Type" value={formatEmploymentTypeLabel(record.employmentType)} />
            <Info label="Joined" value={formatDateDdMmYyyy(record.joiningDate) || record.joiningDate || "-"} />
            <Info label="Status" value={record.lifecycleStatus} />
          </EmsFormGrid>
        ) : null}

        {tab === "gov" ? (
          <EmsFormGrid>
            <Info
              label="Aadhaar"
              value={
                <PiiRevealValue
                  value={record.extension.governmentIds.aadhaar}
                  mask={maskAadhaar}
                  mono
                />
              }
            />
            <Info
              label="PAN"
              value={
                <PiiRevealValue value={record.extension.governmentIds.pan} mask={maskPan} mono />
              }
            />
            <Info
              label="Passport"
              value={
                <PiiRevealValue
                  value={record.extension.governmentIds.passport}
                  mask={(v) => maskKeepLast(v)}
                  mono
                />
              }
            />
            <Info
              label="UAN"
              value={
                <PiiRevealValue
                  value={record.extension.governmentIds.uan}
                  mask={(v) => maskKeepLast(v)}
                  mono
                />
              }
            />
            <Info
              label="DL"
              value={
                <PiiRevealValue
                  value={record.extension.governmentIds.drivingLicense}
                  mask={(v) => maskKeepLast(v)}
                  mono
                />
              }
            />
          </EmsFormGrid>
        ) : null}

        {tab === "bank" ? (
          <div className="space-y-5">
            <Section title="Personal account (onboarding)">
              <p className="mb-2 text-xs text-muted-foreground">
                Account details provided by the employee during onboarding.
              </p>
              {bankFilled(record.extension.bank) ? (
                <EmsFormGrid>
                  <Info label="Bank" value={record.extension.bank.bankName || "-"} />
                  <Info label="Holder" value={record.extension.bank.accountHolderName || "-"} />
                  <Info
                    label="IFSC"
                    value={
                      <PiiRevealValue
                        value={record.extension.bank.ifsc}
                        mask={(v) => maskKeepLast(v, 4)}
                        mono
                      />
                    }
                  />
                  <Info
                    label="Account"
                    value={
                      <PiiRevealValue
                        value={record.extension.bank.accountNumber}
                        mask={(v) => maskAccount(v)}
                        mono
                      />
                    }
                  />
                  <Info label="Branch" value={record.extension.bank.branchName || "-"} />
                </EmsFormGrid>
              ) : (
                <p className="text-xs text-muted-foreground">No personal bank details on file.</p>
              )}
            </Section>
            <Section title="Company salary account">
              <p className="mb-2 text-xs text-muted-foreground">
                Salary account opened by the company after hire.
              </p>
              {bankFilled(record.extension.companyBank) ? (
                <EmsFormGrid>
                  <Info label="Bank" value={record.extension.companyBank.bankName || "-"} />
                  <Info
                    label="Holder"
                    value={record.extension.companyBank.accountHolderName || "-"}
                  />
                  <Info
                    label="IFSC"
                    value={
                      <PiiRevealValue
                        value={record.extension.companyBank.ifsc}
                        mask={(v) => maskKeepLast(v, 4)}
                        mono
                      />
                    }
                  />
                  <Info
                    label="Account"
                    value={
                      <PiiRevealValue
                        value={record.extension.companyBank.accountNumber}
                        mask={(v) => maskAccount(v)}
                        mono
                      />
                    }
                  />
                  <Info label="Branch" value={record.extension.companyBank.branchName || "-"} />
                </EmsFormGrid>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No company salary account recorded yet. Add it via Edit → Bank account.
                </p>
              )}
            </Section>
          </div>
        ) : null}

        {tab === "documents" ? (
          <DocumentsTab
            onboardingDocs={record.extension.documents ?? []}
            bgDocs={bgDocs}
            hrDocs={linked?.hrDocuments ?? []}
            loading={linkedLoading}
          />
        ) : null}

        {tab === "certificates" ? (
          <CertificatesTab
            record={record}
            onChanged={(next) => {
              setRecord(next);
            }}
          />
        ) : null}

        {tab === "assets" ? <EmployeeAssetsTab employee={record} /> : null}

        {tab === "attendance" ? (
          <Section title="Attendance Log">
            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="profile-att-month" className="sr-only">
                  Month
                </label>
                <span className="text-[11px] text-muted-foreground">Month</span>
                <select
                  id="profile-att-month"
                  value={attendanceMonth}
                  onChange={(e) => setAttendanceMonth(e.target.value)}
                  className="h-9 min-w-[9.5rem] cursor-pointer rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="all">All months</option>
                  {attendanceMonthOptions.map((ym) => (
                    <option key={ym} value={ym}>
                      {formatAttendanceMonthLabel(ym)}
                    </option>
                  ))}
                </select>
                <label htmlFor="profile-att-status" className="sr-only">
                  Status
                </label>
                <span className="text-[11px] text-muted-foreground">Status</span>
                <select
                  id="profile-att-status"
                  value={attendanceStatus}
                  onChange={(e) =>
                    setAttendanceStatus(e.target.value as "all" | "present" | "absent")
                  }
                  className="h-9 min-w-[8rem] cursor-pointer rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="all">All</option>
                  <option value="present">Present</option>
                  <option value="absent">Absent</option>
                </select>
              </div>
              <p className="text-[11px] text-muted-foreground tabular-nums">
                {filteredAttendance.length} record{filteredAttendance.length === 1 ? "" : "s"}
                {(linked?.attendance.length ?? 0) > filteredAttendance.length
                  ? ` · ${linked?.attendance.length ?? 0} total`
                  : null}
              </p>
            </div>
            <DataTableTab
              loading={linkedLoading}
              empty="No attendance records match these filters."
              columns={["Date", "Status", "Check-in", "Check-out", "Source"]}
              rows={filteredAttendance.map((r) => [
                formatDateDdMmYyyy(r.attendance_date) || String(r.attendance_date ?? "-"),
                String(r.attendance_status ?? r.status ?? "-"),
                formatAttendanceTime(r.check_in_at),
                formatAttendanceTime(r.check_out_at),
                String(r.source ?? "-"),
              ])}
            />
          </Section>
        ) : null}

        {tab === "leave" ? (
          <div className="space-y-4">
            <Section title="Balances">
              <DataTableTab
                loading={linkedLoading}
                empty="No leave balances."
                columns={["Type", "Opening", "Used", "Balance", "Year"]}
                rows={(linked?.leaveBalances ?? []).map((r) => [
                  String(r.leave_type_name ?? r.leave_type_id ?? "-"),
                  String(r.opening_balance ?? r.entitled ?? "-"),
                  String(r.used ?? r.availed ?? "-"),
                  String(r.balance ?? r.closing_balance ?? "-"),
                  String(r.year ?? r.leave_year ?? "-"),
                ])}
              />
            </Section>
            <Section title="Requests">
              <DataTableTab
                loading={linkedLoading}
                empty="No leave requests."
                columns={["From", "To", "Days", "Status", "Reason"]}
                rows={(linked?.leaveRequests ?? []).map((r) => [
                  String(r.from_date ?? r.start_date ?? "-"),
                  String(r.to_date ?? r.end_date ?? "-"),
                  String(r.days ?? r.total_days ?? "-"),
                  String(r.status ?? "-"),
                  String(r.reason ?? r.remarks ?? "-").slice(0, 60),
                ])}
              />
            </Section>
          </div>
        ) : null}

        {tab === "payroll" ? (
          <PayrollSalaryStructureTab
            record={record}
            linked={linked}
            linkedLoading={linkedLoading}
          />
        ) : null}

        {tab === "separation" ? (
          <DataTableTab
            loading={linkedLoading}
            empty="No offboarding cases for this employee."
            columns={["Type", "Last day", "Status", "Reason"]}
            rows={(linked?.separation ?? []).map((r) => [
              String(r.separation_type ?? r.type ?? "-"),
              String(r.last_working_date ?? r.exit_date ?? "-"),
              String(r.status ?? "-"),
              String(r.reason ?? r.remarks ?? "-").slice(0, 80),
            ])}
          />
        ) : null}
      </div>

      <SetupDrawer
        open={editOpen}
        title={
          <span className="flex items-center gap-2">
            {editSection !== "choose" ? (
              <button
                type="button"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border/70 text-muted-foreground transition-colors duration-200 hover:bg-muted/40 hover:text-foreground"
                aria-label="Back to all sections"
                onClick={() => setEditSection("choose")}
              >
                <ArrowLeft className="size-3.5" />
              </button>
            ) : null}
            {editSection === "choose"
              ? "Edit Employee"
              : `Edit · ${EDIT_SECTIONS.find((section) => section.id === editSection)?.title ?? "Employee"}`}
          </span>
        }
        description={
          editSection === "choose"
            ? "Choose the details you want to update."
            : "Update the selected employee details, then save your changes."
        }
        wide
        onClose={() => {
          setEditOpen(false);
          setEditSection("choose");
        }}
        footer={
          <>
            {editSection !== "choose" ? (
              <Button
                variant="outline"
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => setEditSection("choose")}
              >
                <ChevronLeft className="size-3.5" />
                All sections
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              onClick={() => {
                setEditOpen(false);
                setEditSection("choose");
              }}
            >
              Cancel
            </Button>
            {editSection !== "choose" ? (
              <Button
                size="sm"
                className="cursor-pointer transition-colors duration-200"
                onClick={() => void saveEdit()}
              >
                <Save className="size-3.5" />
                Save changes
              </Button>
            ) : null}
          </>
        }
      >
        {draft ? (
          <EmployeeEditForm
            section={editSection}
            draft={draft}
            setDraft={setDraft}
            onSelectSection={setEditSection}
            employmentOptions={employmentOptions}
            entityOptions={entityOptions}
          />
        ) : null}
      </SetupDrawer>
    </div>
  );
}

function EmployeeEditForm({
  section,
  draft,
  setDraft,
  onSelectSection,
  employmentOptions,
  entityOptions,
}: {
  section: ProfileEditSection;
  draft: EmployeeWizardDraft;
  setDraft: Dispatch<SetStateAction<EmployeeWizardDraft | null>>;
  onSelectSection: (section: ProfileEditSection) => void;
  employmentOptions: Awaited<ReturnType<typeof loadEmployeeDirectory>>["options"] | null;
  entityOptions: { value: string; label: string }[];
}) {
  const update = (patch: Partial<EmployeeWizardDraft>) =>
    setDraft((current) => (current ? { ...current, ...patch } : current));
  const patchPersonal = (personal: Partial<EmployeeWizardDraft["personal"]>) =>
    update({ personal: { ...draft.personal, ...personal } });
  const patchEmployment = (employment: Partial<EmployeeWizardDraft["employment"]>) =>
    update({ employment: { ...draft.employment, ...employment } });

  if (section === "choose") {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {EDIT_SECTIONS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              className="group flex cursor-pointer gap-3 rounded-xl border border-border/70 p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Icon className="size-4" />
              </span>
              <span>
                <span className="block text-sm font-medium text-foreground">{item.title}</span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">{item.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  if (section === "personal") {
    const p = draft.personal;
    return (
      <div className="space-y-5">
        <SectionHeading title="Personal details" />
        <p className="text-xs text-muted-foreground">
          Partial save allowed — empty fields do not block Save. Invalid filled values still need fixing.
        </p>
        <SetupField label="Profile photo" hint="JPG, JPEG, or PNG">
          <div className="space-y-1.5">
            {p.profilePhotoDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={p.profilePhotoDataUrl}
                alt="Profile"
                className="size-14 rounded-full object-cover"
              />
            ) : null}
            <input
              type="file"
              accept="image/png,image/jpeg"
              className="block w-full cursor-pointer text-xs file:mr-2 file:cursor-pointer file:rounded-md file:border-0 file:bg-muted file:px-2 file:py-1"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void readFileAsDataUrl(file).then((profilePhotoDataUrl) =>
                  patchPersonal({ profilePhotoDataUrl }),
                );
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {p.profilePhotoDataUrl ? "Photo on file - choose a file to replace" : "No file chosen"}
            </p>
          </div>
        </SetupField>
        <EmsFormGrid>
          <Field
            label="First name"
            maxLength={80}
            value={p.firstName}
            transform={lettersOnly}
            onChange={(firstName) => patchPersonal({ firstName })}
          />
          <Field
            label="Middle name"
            maxLength={80}
            value={p.middleName}
            transform={lettersOnly}
            onChange={(middleName) => patchPersonal({ middleName })}
          />
          <Field
            label="Last name"
            maxLength={80}
            value={p.lastName}
            transform={lettersOnly}
            onChange={(lastName) => patchPersonal({ lastName })}
          />
          <SetupField label="Gender">
            <SetupSelect value={p.gender} onChange={(e) => patchPersonal({ gender: e.target.value })}>
              <option value="">Select gender</option>
              {GENDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SetupSelect>
          </SetupField>
          <Field label="Date of birth" type="date" value={p.dateOfBirth} onChange={(dateOfBirth) => patchPersonal({ dateOfBirth })} />
          <SetupField label="Marital status">
            <SetupSelect value={p.maritalStatus} onChange={(e) => patchPersonal({ maritalStatus: e.target.value })}>
              <option value="">Select status</option>
              {MARITAL_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SetupSelect>
          </SetupField>
          <Field label="Blood group" value={p.bloodGroup} onChange={(bloodGroup) => patchPersonal({ bloodGroup })} />
          <Field label="Nationality" value={p.nationality} onChange={(nationality) => patchPersonal({ nationality })} />
          <Field label="cache email id" type="email" value={p.officialEmail} onChange={(officialEmail) => patchPersonal({ officialEmail })} />
          <Field label="Email id" type="email" value={p.personalEmail} onChange={(personalEmail) => patchPersonal({ personalEmail })} />
          <Field
            label="Emp. Contact No."
            inputMode="numeric"
            maxLength={10}
            value={p.mobile}
            transform={(v) => digitsOnly(v, 10)}
            onChange={(mobile) => patchPersonal({ mobile })}
          />
        </EmsFormGrid>
        <SectionHeading title="Current address" />
        <AddressFields value={p.currentAddress} onChange={(currentAddress) => patchPersonal({ currentAddress })} />
        <SectionHeading title="Permanent address" />
        <AddressFields value={p.permanentAddress} onChange={(permanentAddress) => patchPersonal({ permanentAddress })} />
        <SectionHeading title="Family / emergency contact" />
        <EmsFormGrid>
          <Field
            label="Family Member Name"
            maxLength={80}
            value={p.emergency.name}
            transform={lettersOnly}
            onChange={(name) => patchPersonal({ emergency: { ...p.emergency, name } })}
          />
          <Field
            label="Contact No."
            inputMode="numeric"
            maxLength={10}
            value={p.emergency.phone}
            transform={(v) => digitsOnly(v, 10)}
            onChange={(phone) => patchPersonal({ emergency: { ...p.emergency, phone } })}
          />
          <SetupField label="Relation">
            <SetupSelect value={p.emergency.relationship} onChange={(e) => patchPersonal({ emergency: { ...p.emergency, relationship: e.target.value } })}>
              <option value="">Select relationship</option>
              {RELATIONSHIP_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SetupSelect>
          </SetupField>
          <Field
            label="Fathers name"
            maxLength={80}
            value={p.fatherName || ""}
            transform={lettersOnly}
            onChange={(fatherName) => patchPersonal({ fatherName })}
          />
        </EmsFormGrid>
      </div>
    );
  }

  if (section === "employment") {
    return (
      <EmploymentForm
        draft={draft}
        update={patchEmployment}
        options={employmentOptions}
        entityOptions={entityOptions}
      />
    );
  }

  if (section === "government") return <GovernmentForm draft={draft} update={update} />;
  if (section === "bank") return <BankForm draft={draft} update={update} />;
  if (section === "salary") return <SalaryForm draft={draft} update={update} />;
  if (section === "education") return <EducationForm draft={draft} update={update} />;
  if (section === "history") return <EmploymentHistoryForm draft={draft} update={update} />;
  return <DocumentsForm draft={draft} update={update} />;
}

function EmploymentForm({
  draft,
  update,
  options,
  entityOptions,
}: {
  draft: EmployeeWizardDraft;
  update: (employment: Partial<EmploymentInfo>) => void;
  options: Awaited<ReturnType<typeof loadEmployeeDirectory>>["options"] | null;
  entityOptions: { value: string; label: string }[];
}) {
  const e = draft.employment;
  const managers = options?.managers ?? [];
  const selectedEntity = entityOptions.find((option) => option.value === e.entityId);
  const selectedBranch = options?.branches.find((option) => option.id === e.branchId);
  const selectedDepartment = options?.departments.find((option) => option.id === e.departmentId);

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Employment information from onboarding. Organisation assignments use HR master records; internal IDs are not editable.
      </p>
      <EmsFormGrid>
        <SetupField label="Employee ID">
          <SetupInput readOnly value={e.employeeCode} />
        </SetupField>
        <Field label="Joining date" type="date" value={e.joiningDate} onChange={(joiningDate) => update({ joiningDate })} />
        <SetupField label="Legal entity">
          <SetupSelect
            value={e.entityId}
            onChange={(event) => {
              const entityId = event.target.value;
              update({ entityId, entityName: entityOptions.find((option) => option.value === entityId)?.label ?? "" });
            }}
          >
            <option value="">Select entity</option>
            {!selectedEntity && e.entityId ? <option value={e.entityId}>{e.entityName || "Current entity"}</option> : null}
            {entityOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Branch">
          <SetupSelect
            value={e.branchId}
            onChange={(event) => {
              const branchId = event.target.value;
              const heads = options
                ? resolveOrgHeadsForEmployment(branchId, e.departmentId, options)
                : { branchHeadName: "", departmentHeadName: "" };
              update({
                branchId,
                branchName: options?.branches.find((option) => option.id === branchId)?.label ?? "",
                locationId: "",
                location: "",
                ...heads,
              });
            }}
          >
            <option value="">Select branch</option>
            {!selectedBranch && e.branchId ? <option value={e.branchId}>{e.branchName || "Current branch"}</option> : null}
            {options?.branches.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Department">
          <SetupSelect
            value={e.departmentId}
            onChange={(event) => {
              const departmentId = event.target.value;
              const heads = options
                ? resolveOrgHeadsForEmployment(e.branchId, departmentId, options)
                : { branchHeadName: "", departmentHeadName: "" };
              update({
                departmentId,
                departmentName: options?.departments.find((option) => option.id === departmentId)?.label ?? "",
                ...heads,
              });
            }}
          >
            <option value="">Select department</option>
            {!selectedDepartment && e.departmentId ? <option value={e.departmentId}>{e.departmentName || "Current department"}</option> : null}
            {options?.departments.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Designation">
          <SetupSelect
            value={e.designationId}
            onChange={(event) => {
              const designationId = event.target.value;
              update({
                designationId,
                designationName: options?.designations.find((option) => option.id === designationId)?.label ?? "",
              });
            }}
          >
            <option value="">Select designation</option>
            {!options?.designations.some((option) => option.id === e.designationId) && e.designationName ? (
              <option value={e.designationId}>{e.designationName}</option>
            ) : null}
            {options?.designations.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Location">
          <SetupSelect
            value={e.locationId}
            onChange={(event) => {
              const locationId = event.target.value;
              update({
                locationId,
                location: options?.locations.find((option) => option.id === locationId)?.label ?? "",
              });
            }}
          >
            <option value="">Select location</option>
            {!options?.locations.some((option) => option.id === e.locationId) && e.location ? (
              <option value={e.locationId}>{e.location}</option>
            ) : null}
            {options?.locations
              .filter((option) => !e.branchId || option.branchId === e.branchId)
              .map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Reporting manager">
          <SetupSelect
            value={e.reportingManagerId}
            onChange={(event) => {
              const reportingManagerId = event.target.value;
              update({
                reportingManagerId,
                reportingManagerName: managers.find((option) => option.id === reportingManagerId)?.label.split(" (")[0] ?? "",
              });
            }}
          >
            <option value="">None</option>
            {!managers.some((option) => option.id === e.reportingManagerId) && e.reportingManagerId ? (
              <option value={e.reportingManagerId}>{e.reportingManagerName || "Current manager"}</option>
            ) : null}
            {managers.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Management group">
          <SetupSelect
            value={e.managementGroupId}
            onChange={(event) => {
              const managementGroupId = event.target.value;
              const group = options?.managementGroups.find((option) => option.id === managementGroupId);
              const shift = options?.shifts.find((option) => option.id === group?.shiftId);
              update({
                managementGroupId,
                managementGroupName: group?.label ?? "",
                employmentType: group?.employmentType ?? e.employmentType,
                shiftId: group?.shiftId ?? e.shiftId,
                shiftName: shift?.label ?? e.shiftName,
              });
            }}
          >
            <option value="">Select group</option>
            {!options?.managementGroups.some((option) => option.id === e.managementGroupId) && e.managementGroupId ? (
              <option value={e.managementGroupId}>{e.managementGroupName || "Current group"}</option>
            ) : null}
            {options?.managementGroups.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Shift">
          <SetupSelect
            value={e.shiftId}
            onChange={(event) => {
              const shiftId = event.target.value;
              update({ shiftId, shiftName: options?.shifts.find((option) => option.id === shiftId)?.label ?? "" });
            }}
          >
            <option value="">Select shift</option>
            {!options?.shifts.some((option) => option.id === e.shiftId) && e.shiftName ? (
              <option value={e.shiftId}>{e.shiftName}</option>
            ) : null}
            {options?.shifts.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        <SetupField label="Branch head"><SetupInput readOnly value={e.branchHeadName || "-"} /></SetupField>
        <SetupField label="Department head"><SetupInput readOnly value={e.departmentHeadName || "-"} /></SetupField>
        <Field label="Grade" value={e.grade} onChange={(grade) => update({ grade })} />
        <Field label="Job level" value={e.jobLevel} onChange={(jobLevel) => update({ jobLevel })} />
        <SetupField label="Employment type">
          <SetupSelect
            value={e.employmentType}
            onChange={(event) => {
              const next = event.target.value;
              const kind = employmentDurationKind(next);
              update({
                employmentType: next,
                probationPeriodDays: kind === "probation" ? e.probationPeriodDays : "",
                trainingDurationDays: kind === "training" ? e.trainingDurationDays : "",
              });
            }}
          >
            {EMPLOYMENT_TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
        {employmentDurationKind(e.employmentType) === "probation" ? (
          <Field
            label="Probation period (days)"
            inputMode="numeric"
            maxLength={4}
            value={e.probationPeriodDays}
            transform={(v) => digitsOnly(v, 4)}
            onChange={(probationPeriodDays) => update({ probationPeriodDays })}
          />
        ) : null}
        {employmentDurationKind(e.employmentType) === "training" ? (
          <Field
            label="Training duration (days)"
            inputMode="numeric"
            maxLength={4}
            value={e.trainingDurationDays}
            transform={(v) => digitsOnly(v, 4)}
            onChange={(trainingDurationDays) => update({ trainingDurationDays })}
          />
        ) : null}
        <Field label="Confirmation date" type="date" value={e.confirmationDate} onChange={(confirmationDate) => update({ confirmationDate })} />
        <SetupField label="Status">
          <SetupSelect value={e.lifecycleStatus} onChange={(event) => update({ lifecycleStatus: event.target.value as typeof e.lifecycleStatus })}>
            {LIFECYCLE_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </SetupSelect>
        </SetupField>
      </EmsFormGrid>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  required,
  maxLength,
  inputMode,
  transform,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  required?: boolean;
  maxLength?: number;
  inputMode?: InputHTMLAttributes<HTMLInputElement>["inputMode"];
  transform?: (value: string) => string;
  placeholder?: string;
}) {
  return (
    <SetupField label={label} required={required}>
      <SetupInput
        type={type}
        value={value}
        maxLength={maxLength}
        inputMode={inputMode}
        placeholder={placeholder}
        onChange={(event) => {
          const next = transform ? transform(event.target.value) : event.target.value;
          onChange(next);
        }}
      />
    </SetupField>
  );
}

function SectionHeading({ title }: { title: string }) {
  return <h3 className="border-b border-border/60 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>;
}

function AddressFields({
  value,
  onChange,
  required,
}: {
  value: EmployeeWizardDraft["personal"]["currentAddress"];
  onChange: (value: EmployeeWizardDraft["personal"]["currentAddress"]) => void;
  required?: boolean;
}) {
  return (
    <EmsFormGrid>
      <Field label="Address line 1" required={required} value={value.line1} onChange={(line1) => onChange({ ...value, line1 })} />
      <Field label="Address line 2" value={value.line2 ?? ""} onChange={(line2) => onChange({ ...value, line2 })} />
      <Field label="City" required={required} value={value.city} onChange={(city) => onChange({ ...value, city })} />
      <SetupField label="State" required={required}>
        <SearchableSelect
          value={value.state}
          onChange={(state) => onChange({ ...value, state })}
          options={INDIA_STATE_OPTIONS}
          placeholder="Select state…"
          searchPlaceholder="Search state…"
        />
      </SetupField>
      <SetupField label="Country">
        <SearchableSelect
          value={value.country}
          onChange={(country) => onChange({ ...value, country })}
          options={COUNTRY_OPTIONS}
          placeholder="Select country…"
          searchPlaceholder="Search country…"
        />
      </SetupField>
      <Field
        label="Pincode"
        required={required}
        inputMode="numeric"
        maxLength={6}
        value={value.pincode}
        transform={(v) => digitsOnly(v, 6)}
        onChange={(pincode) => onChange({ ...value, pincode })}
      />
    </EmsFormGrid>
  );
}

function GovernmentForm({ draft, update }: EditFormProps) {
  const g = draft.governmentIds;
  const set = (governmentIds: Partial<typeof g>) =>
    update({ governmentIds: { ...g, ...governmentIds } });
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Optional on edit — leave blank to skip. If filled, Aadhaar/PAN/UAN/ESIC must be valid.
      </p>
      <EmsFormGrid>
        <Field
          label="Aadhaar"
          inputMode="numeric"
          maxLength={12}
          placeholder="12-digit Aadhaar"
          value={g.aadhaar}
          transform={(v) => digitsOnly(v, 12)}
          onChange={(aadhaar) => set({ aadhaar })}
        />
        <Field
          label="PAN"
          maxLength={10}
          placeholder="ABCDE1234F"
          value={g.pan}
          transform={(v) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10)}
          onChange={(pan) => set({ pan })}
        />
        <Field
          label="Passport"
          maxLength={20}
          value={g.passport}
          transform={(v) => v.toUpperCase().slice(0, 20)}
          onChange={(passport) => set({ passport })}
        />
        <Field
          label="Driving licence"
          maxLength={20}
          value={g.drivingLicense}
          transform={(v) => v.toUpperCase().slice(0, 20)}
          onChange={(drivingLicense) => set({ drivingLicense })}
        />
        <Field
          label="UAN"
          inputMode="numeric"
          maxLength={12}
          placeholder="12-digit PF UAN"
          value={g.uan}
          transform={(v) => digitsOnly(v, 12)}
          onChange={(uan) => set({ uan })}
        />
        <Field
          label="ESIC"
          inputMode="numeric"
          maxLength={17}
          placeholder="10–17 digit ESIC"
          value={g.esic}
          transform={(v) => digitsOnly(v, 17)}
          onChange={(esic) => set({ esic })}
        />
        <Field
          label="Voter ID"
          maxLength={20}
          value={g.voterId}
          transform={(v) => v.toUpperCase().slice(0, 20)}
          onChange={(voterId) => set({ voterId })}
        />
      </EmsFormGrid>
    </div>
  );
}

function BankFields({
  value,
  onChange,
  required,
}: {
  value: EmployeeWizardDraft["bank"];
  onChange: (value: EmployeeWizardDraft["bank"]) => void;
  required?: boolean;
}) {
  return (
    <div className="space-y-3">
      <EmsFormGrid>
        <Field
          label="Account holder"
          required={required}
          maxLength={80}
          value={value.accountHolderName}
          transform={lettersOnly}
          onChange={(accountHolderName) => onChange({ ...value, accountHolderName })}
        />
        <Field
          label="Bank name"
          required={required}
          maxLength={80}
          value={value.bankName}
          transform={(v) => v.slice(0, 80)}
          onChange={(bankName) => onChange({ ...value, bankName })}
        />
        <Field
          label="Branch"
          maxLength={80}
          value={value.branchName}
          transform={(v) => v.slice(0, 80)}
          onChange={(branchName) => onChange({ ...value, branchName })}
        />
        <Field
          label="Account number"
          required={required}
          inputMode="numeric"
          maxLength={18}
          value={value.accountNumber}
          transform={(v) => digitsOnly(v, 18)}
          onChange={(accountNumber) =>
            onChange({ ...value, accountNumber, confirmAccountNumber: accountNumber })
          }
        />
        <Field
          label="Confirm account number"
          required={required}
          inputMode="numeric"
          maxLength={18}
          value={value.confirmAccountNumber || value.accountNumber}
          transform={(v) => digitsOnly(v, 18)}
          onChange={(confirmAccountNumber) => onChange({ ...value, confirmAccountNumber })}
        />
        <Field
          label="IFSC"
          required={required}
          maxLength={11}
          placeholder="e.g. HDFC0001234"
          value={value.ifsc}
          transform={(v) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 11)}
          onChange={(ifsc) => onChange({ ...value, ifsc })}
        />
      </EmsFormGrid>
    </div>
  );
}

function BankForm({ draft, update }: EditFormProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Personal account (onboarding)</h3>
          <p className="text-xs text-muted-foreground">
            Account the employee added during onboarding.
          </p>
        </div>
        <BankFields value={draft.bank} onChange={(bank) => update({ bank })} />
      </div>
      <div className="space-y-3 border-t border-border/60 pt-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Company salary account</h3>
          <p className="text-xs text-muted-foreground">
            Account opened by the company for salary credit. Synced to Payroll when a salary
            structure is already assigned.
          </p>
        </div>
        <BankFields
          value={draft.companyBank}
          onChange={(companyBank) => update({ companyBank })}
        />
      </div>
    </div>
  );
}

function SalaryForm({ draft, update }: EditFormProps) {
  const s = draft.salary;
  const set = (salary: Partial<typeof s>) => update({ salary: { ...s, ...salary } });
  const [structures, setStructures] = useState(() => listSalaryStructureOptions());

  useEffect(() => {
    let cancelled = false;
    void loadPayrollDirectory()
      .then((dir) => {
        if (cancelled) return;
        const fromApi = dir.structures.map((row) => ({
          id: row.id,
          label: row.name,
          code: row.id,
        }));
        if (fromApi.length) setStructures(fromApi);
      })
      .catch(() => {
        /* keep cached listSalaryStructureOptions */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedStructureId =
    structures.find(
      (st) =>
        st.label === s.salaryStructure ||
        st.id === s.salaryStructure ||
        st.label.toLowerCase() === s.salaryStructure.toLowerCase(),
    )?.id ?? "";

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Optional — same as hire wizard salary step. Saving syncs structure and company bank into
          Payroll salary assign. Revised amounts appear on the Payroll tab.
        </p>
        <EmsFormGrid>
          <Field
            label="Basic salary"
            inputMode="decimal"
            placeholder="e.g. 35000"
            value={s.basicSalary}
            transform={amountOnly}
            onChange={(basicSalary) => set({ basicSalary })}
          />
          <Field
            label="CTC"
            inputMode="decimal"
            placeholder="e.g. 600000"
            value={s.ctc}
            transform={amountOnly}
            onChange={(ctc) => set({ ctc })}
          />
          <SetupField label="Salary structure">
            {structures.length > 0 ? (
              <SetupSelect
                value={selectedStructureId}
                onChange={(event) => {
                  const id = event.target.value;
                  const opt = structures.find((x) => x.id === id || x.label === id);
                  set({ salaryStructure: opt?.label || id });
                }}
              >
                <option value="">Select payroll structure…</option>
                {structures.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label}
                  </option>
                ))}
              </SetupSelect>
            ) : (
              <SetupInput
                value={s.salaryStructure}
                onChange={(event) => set({ salaryStructure: event.target.value })}
                placeholder="Create structures in Payroll first"
              />
            )}
          </SetupField>
          <SetupField label="Income tax regime">
            <SetupSelect
              value={s.incomeTaxRegime || "new"}
              onChange={(event) => set({ incomeTaxRegime: event.target.value })}
            >
              <option value="new">New</option>
              <option value="old">Old</option>
            </SetupSelect>
          </SetupField>
          <Toggle label="Provident fund (PF)" checked={s.pf} onChange={(pf) => set({ pf })} />
          <Toggle
            label="Employee state insurance (ESI)"
            checked={s.esi}
            onChange={(esi) => set({ esi })}
          />
          <Toggle
            label="Professional tax"
            checked={s.professionalTax}
            onChange={(professionalTax) => set({ professionalTax })}
          />
        </EmsFormGrid>
      </div>
      <div className="space-y-3 border-t border-border/60 pt-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Salary credit account</h3>
          <p className="text-xs text-muted-foreground">
            Company-opened account used for salary credit (synced to Payroll on save).
          </p>
        </div>
        <BankFields
          value={draft.companyBank}
          onChange={(companyBank) => update({ companyBank })}
        />
      </div>
    </div>
  );
}

function PayrollSalaryStructureTab({
  record,
  linked,
  linkedLoading,
}: {
  record: EmployeeRecord;
  linked: LinkedData | null;
  linkedLoading: boolean;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const revisions = linked?.salaryRevisions ?? [];
  const activeRevision =
    revisions.find((r) => (r.effectiveDate || "") <= today) ?? revisions[0] ?? null;
  const upcomingRevision = revisions.find((r) => (r.effectiveDate || "") > today) ?? null;
  const assigned = latestEffectiveSalary(linked?.salaries ?? []);

  const baseCtc = record.extension.salary.ctc || "-";
  const baseBasic = record.extension.salary.basicSalary || "-";
  const currentCtc =
    activeRevision != null
      ? formatInr(activeRevision.newSalary)
      : assigned && assigned.ctc !== "-"
        ? assigned.ctc
        : baseCtc;
  const previousCtc =
    activeRevision != null
      ? formatInr(activeRevision.oldSalary)
      : baseCtc !== currentCtc
        ? baseCtc
        : null;
  const currentBasic =
    assigned && assigned.basic !== "-" ? assigned.basic : baseBasic;
  const structureName =
    (assigned && assigned.structure !== "-"
      ? assigned.structure
      : record.extension.salary.salaryStructure) || "-";

  return (
    <div className="space-y-4">
      <Section title="Salary Structure">
        <EmsFormGrid>
          <Info label="Structure" value={structureName} />
          <Info
            label="Salary credit"
            value={salaryCreditLabel(record.extension.companyBank)}
          />
          <Info label="Current CTC" value={currentCtc} />
          <Info label="Basic" value={currentBasic} />
          {previousCtc ? <Info label="Previous CTC" value={previousCtc} /> : null}
          {activeRevision ? (
            <Info
              label="Revised from"
              value={`${activeRevision.effectiveDate || "-"} · ${activeRevision.reason}`}
            />
          ) : assigned?.effectiveFrom && assigned.effectiveFrom !== "-" ? (
            <Info label="Effective from" value={assigned.effectiveFrom} />
          ) : null}
          <Info label="Tax regime" value={record.extension.salary.incomeTaxRegime || "-"} />
          <Info label="PF" value={record.extension.salary.pf ? "Enabled" : "Disabled"} />
          <Info label="ESI" value={record.extension.salary.esi ? "Enabled" : "Disabled"} />
        </EmsFormGrid>

        {upcomingRevision ? (
          <div className="mt-3 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs">
            <p className="font-medium text-foreground">Upcoming salary revision</p>
            <p className="mt-0.5 text-muted-foreground">
              {formatInr(upcomingRevision.oldSalary)} → {formatInr(upcomingRevision.newSalary)}{" "}
              effective {upcomingRevision.effectiveDate} ({upcomingRevision.reason})
            </p>
          </div>
        ) : null}

        {activeRevision && !upcomingRevision ? (
          <div className="mt-3 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
            <p className="font-medium text-foreground">Latest salary change</p>
            <p className="mt-0.5 text-muted-foreground">
              {formatInr(activeRevision.oldSalary)} → {formatInr(activeRevision.newSalary)} from{" "}
              {activeRevision.effectiveDate} ({activeRevision.reason})
            </p>
          </div>
        ) : null}

        {(linked?.salaries.length ?? 0) > 0 ? (
          <div className="mt-3">
            <DataTableTab
              loading={false}
              empty=""
              columns={["Structure", "Effective", "CTC", "Status"]}
              rows={(linked?.salaries ?? []).map((r) => [
                String(r.structure_name ?? r.salary_structure_id ?? "-"),
                String(r.effective_from ?? r.effective_date ?? "-"),
                String(r.ctc ?? r.gross ?? r.annual_ctc ?? "-"),
                String(r.status ?? "-"),
              ])}
            />
          </div>
        ) : null}

        {revisions.length > 1 ? (
          <div className="mt-3">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Revision history
            </p>
            <DataTableTab
              loading={false}
              empty=""
              columns={["Old", "New", "Effective", "Reason"]}
              rows={revisions.map((r) => [
                formatInr(r.oldSalary),
                formatInr(r.newSalary),
                r.effectiveDate || "-",
                r.reason,
              ])}
            />
          </div>
        ) : null}
      </Section>
      <Section title="Payslips">
        <DataTableTab
          loading={linkedLoading}
          empty="No payslips for this employee."
          columns={["Document", "Period", "Net", "Status"]}
          rows={(linked?.payslips ?? []).map((r) => [
            String(r.document_number ?? r.payslip_code ?? r.id ?? "-"),
            String(r.period_label ?? r.payroll_period_id ?? r.month ?? "-"),
            String(r.net_pay ?? r.net_amount ?? "-"),
            String(r.status ?? "-"),
          ])}
        />
      </Section>
    </div>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <SetupField label={label}><label className="flex h-8 items-center gap-2 rounded-lg border border-input px-2.5 text-sm"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /> Enabled</label></SetupField>;
}

type EditFormProps = {
  draft: EmployeeWizardDraft;
  update: (patch: Partial<EmployeeWizardDraft>) => void;
};

function EducationForm({ draft, update }: EditFormProps) {
  const updateRow = (index: number, patch: Partial<EmployeeWizardDraft["education"][number]>) =>
    update({
      education: draft.education.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });

  async function onCertificate(index: number, file: File | undefined) {
    if (!file) return;
    if (!ALLOWED_DOC_TYPES.includes(file.type) && !file.name.match(/\.(pdf|png|jpe?g)$/i)) {
      toast("Supported: PDF, PNG, JPEG", "error");
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      toast("Max file size 5 MB", "error");
      return;
    }
    const certificateDataUrl = await readFileAsDataUrl(file);
    updateRow(index, { certificateFileName: file.name, certificateDataUrl });
    toast("Certificate uploaded", "success");
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Optional — add qualifications and upload marksheets / certificates (PDF or image). Empty
        fields do not block Save.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="cursor-pointer"
        onClick={() => update({ education: [...draft.education, emptyEducationEntry()] })}
      >
        Add qualification
      </Button>
      {draft.education.map((row, index) => (
        <EditableRow
          key={row.id}
          title={`Qualification ${index + 1}${index === 0 ? " · e.g. 10th / 12th / Graduation" : ""}`}
          onRemove={() =>
            update({ education: draft.education.filter((_, i) => i !== index) })
          }
        >
          <EmsFormGrid>
            <Field
              label="Degree / qualification"
              placeholder="e.g. B.Tech / MBA"
              value={row.degree}
              onChange={(degree) => updateRow(index, { degree })}
            />
            <Field
              label="Institution"
              value={row.institution}
              onChange={(institution) => updateRow(index, { institution })}
            />
            <Field
              label="Field of study"
              value={row.field}
              onChange={(field) => updateRow(index, { field })}
            />
            <Field
              label="Year"
              inputMode="numeric"
              maxLength={4}
              value={row.year}
              transform={(v) => digitsOnly(v, 4)}
              onChange={(year) => updateRow(index, { year })}
            />
            <Field
              label="Grade / marks"
              value={row.grade}
              onChange={(grade) => updateRow(index, { grade })}
            />
            <SetupField label="Certificate / marksheet" hint="PDF or image · max 5 MB">
              <div className="space-y-1.5">
                <input
                  type="file"
                  accept=".pdf,image/*,.jpg,.jpeg,.png"
                  className="block w-full cursor-pointer text-xs file:mr-2 file:cursor-pointer file:rounded-md file:border-0 file:bg-muted file:px-2 file:py-1"
                  onChange={(event) => {
                    void onCertificate(index, event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
                {row.certificateFileName ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-[11px]">
                    <span className="truncate">{row.certificateFileName}</span>
                    <button
                      type="button"
                      className="cursor-pointer shrink-0 text-destructive underline-offset-2 hover:underline"
                      onClick={() =>
                        updateRow(index, { certificateFileName: "", certificateDataUrl: "" })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">No file chosen</p>
                )}
              </div>
            </SetupField>
          </EmsFormGrid>
        </EditableRow>
      ))}
      {!draft.education.length ? <EmptyEditState text="No education records yet." /> : null}
    </div>
  );
}

function EmploymentHistoryForm({ draft, update }: EditFormProps) {
  const updateRow = (
    index: number,
    patch: Partial<EmployeeWizardDraft["previousEmployment"][number]>,
  ) =>
    update({
      previousEmployment: draft.previousEmployment.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    });
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Optional — empty employer fields do not block Save.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="cursor-pointer"
        onClick={() =>
          update({
            previousEmployment: [
              ...draft.previousEmployment,
              {
                id: `employment-${Date.now()}`,
                company: "",
                designation: "",
                fromDate: "",
                toDate: "",
                lastCtc: "",
                reasonForLeaving: "",
              },
            ],
          })
        }
      >
        Add employer
      </Button>
      {draft.previousEmployment.map((row, index) => (
        <EditableRow
          key={row.id}
          title={`Employer ${index + 1}`}
          onRemove={() =>
            update({
              previousEmployment: draft.previousEmployment.filter((_, i) => i !== index),
            })
          }
        >
          <EmsFormGrid>
            <Field
              label="Company"
              value={row.company}
              onChange={(company) => updateRow(index, { company })}
            />
            <Field
              label="Designation"
              value={row.designation}
              onChange={(designation) => updateRow(index, { designation })}
            />
            <Field
              label="From date"
              type="date"
              value={row.fromDate}
              onChange={(fromDate) => updateRow(index, { fromDate })}
            />
            <Field
              label="To date"
              type="date"
              value={row.toDate}
              onChange={(toDate) => updateRow(index, { toDate })}
            />
            <Field
              label="Last CTC"
              inputMode="decimal"
              value={row.lastCtc}
              transform={amountOnly}
              onChange={(lastCtc) => updateRow(index, { lastCtc })}
            />
          </EmsFormGrid>
          <SetupField label="Reason for leaving">
            <SetupTextarea
              value={row.reasonForLeaving}
              onChange={(event) => updateRow(index, { reasonForLeaving: event.target.value })}
            />
          </SetupField>
        </EditableRow>
      ))}
      {!draft.previousEmployment.length ? (
        <EmptyEditState text="No previous employment records yet." />
      ) : null}
    </div>
  );
}

const FALLBACK_DOC_CATALOG: EmployeeDocumentCatalogItem[] = [
  { code: "DOC-PHOTO", name: "Photo", kind: "photo", mandatory: true },
  { code: "DOC-AADHAAR", name: "Aadhaar", kind: "aadhaar", mandatory: true },
  { code: "DOC-PAN", name: "PAN", kind: "pan", mandatory: true },
  {
    code: "DOC-CHEQUE",
    name: "Cancelled Cheque / Passbook",
    kind: "cancelled_cheque",
    mandatory: true,
  },
  { code: "DOC-RESUME", name: "Resume", kind: "resume", mandatory: true },
  { code: "DOC-10TH", name: "10th Marksheet", kind: "education", mandatory: true },
  { code: "DOC-12TH", name: "12th Marksheet", kind: "education", mandatory: true },
  { code: "DOC-GRAD", name: "Graduation", kind: "education", mandatory: true },
  { code: "DOC-PGDIP", name: "Post Graduate / Diploma", kind: "education", mandatory: false },
  {
    code: "DOC-REL",
    name: "Previous / Latest 3 Offer & Appointment Letters",
    kind: "appointment_letter",
    mandatory: false,
    multiple: true,
    maxFiles: 3,
  },
  {
    code: "DOC-RLV",
    name: "Previous / Latest 3 Relieving Letter",
    kind: "relieving_letter",
    mandatory: false,
    multiple: true,
    maxFiles: 3,
  },
  {
    code: "DOC-SLIPS",
    name: "Last 3 Month Salary Slip",
    kind: "salary_slips",
    mandatory: false,
    multiple: true,
    maxFiles: 3,
  },
  {
    code: "DOC-CERT",
    name: "Any Certificates",
    kind: "other",
    mandatory: false,
    multiple: true,
  },
];

function DocumentsForm({ draft, update }: EditFormProps) {
  const [catalog, setCatalog] = useState<EmployeeDocumentCatalogItem[]>(FALLBACK_DOC_CATALOG);

  useEffect(() => {
    let cancelled = false;
    void listEmployeeDocumentTypes()
      .then((rows) => {
        if (!cancelled && rows.length) setCatalog(rows);
      })
      .catch(() => {
        if (!cancelled) setCatalog(FALLBACK_DOC_CATALOG);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const typeOptions = useMemo(() => {
    const names = catalog.map((c) => c.name);
    const extras = draft.documents
      .map((d) => d.documentType.trim())
      .filter((name) => name && !names.some((n) => n.toLowerCase() === name.toLowerCase()));
    return [...names, ...extras];
  }, [catalog, draft.documents]);

  /** Core identity docs required on profile save; full catalog stays in the type dropdown. */
  const requiredLabels = useMemo(() => {
    const prefer = ["DOC-PHOTO", "DOC-AADHAAR", "DOC-PAN", "DOC-CHEQUE"];
    const fromCatalog = prefer
      .map((code) => catalog.find((c) => c.code === code)?.name)
      .filter((name): name is string => Boolean(name));
    if (fromCatalog.length === prefer.length) return fromCatalog;
    return ["Photo", "Aadhaar", "PAN", "Cancelled Cheque / Passbook"];
  }, [catalog]);

  const updateRow = (index: number, patch: Partial<EmployeeWizardDraft["documents"][number]>) =>
    update({
      documents: draft.documents.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });

  const ensureRequiredDocs = () => {
    const existing = new Set(
      draft.documents.flatMap((d) => documentTypeAliases(d.documentType).map((a) => a.toLowerCase())),
    );
    const missing = requiredLabels.filter(
      (t) => !documentTypeAliases(t).some((a) => existing.has(a.toLowerCase())),
    );
    if (!missing.length) return;
    update({
      documents: [
        ...draft.documents,
        ...missing.map((documentType) => ({
          id: `document-${documentType}-${Date.now()}`,
          documentType,
          documentNumber: "",
          issueDate: "",
          expiryDate: "",
          fileName: "",
          uploadedBy: "HR",
          uploadedAt: new Date().toISOString(),
          source: "manual" as const,
        })),
      ],
    });
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        Same Document Types catalog as BG check and onboarding. Checklist is guidance only —
        missing docs do not block Save.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="cursor-pointer"
          onClick={ensureRequiredDocs}
        >
          Add required documents
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="cursor-pointer"
          onClick={() =>
            update({
              documents: [
                ...draft.documents,
                {
                  id: `document-${Date.now()}`,
                  documentType: "",
                  documentNumber: "",
                  issueDate: "",
                  expiryDate: "",
                  fileName: "",
                  uploadedBy: "HR",
                  uploadedAt: new Date().toISOString(),
                  source: "manual",
                },
              ],
            })
          }
        >
          Add document
        </Button>
      </div>
      <ul className="grid gap-1 text-[11px] text-muted-foreground sm:grid-cols-2">
        {requiredLabels.map((label) => {
          const ok = hasDocumentOfType(draft.documents, label);
          return (
            <li key={label} className={ok ? "text-emerald-700" : "text-destructive"}>
              {ok ? "✓" : "*"} {label}
            </li>
          );
        })}
      </ul>
      {draft.documents.map((row, index) => {
        const isRequiredType = requiredLabels.some((label) =>
          documentTypeAliases(label).some(
            (a) => a.toLowerCase() === row.documentType.trim().toLowerCase(),
          ),
        );
        return (
          <EditableRow
            key={row.id}
            title={`Document ${index + 1}${isRequiredType ? " · recommended" : ""}`}
            onRemove={() =>
              update({ documents: draft.documents.filter((_, i) => i !== index) })
            }
          >
            <EmsFormGrid>
              <SetupField label="Document type">
                <SetupSelect
                  value={row.documentType}
                  onChange={(event) => updateRow(index, { documentType: event.target.value })}
                >
                  <option value="">Select type…</option>
                  {row.documentType &&
                  !typeOptions.some(
                    (t) => t.toLowerCase() === row.documentType.trim().toLowerCase(),
                  ) ? (
                    <option value={row.documentType}>{row.documentType}</option>
                  ) : null}
                  {typeOptions.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </SetupSelect>
              </SetupField>
              <Field
                label="Document number"
                value={row.documentNumber}
                onChange={(documentNumber) => updateRow(index, { documentNumber })}
              />
              <Field
                label="Issue date"
                type="date"
                value={row.issueDate}
                onChange={(issueDate) => updateRow(index, { issueDate })}
              />
              <Field
                label="Expiry date"
                type="date"
                value={row.expiryDate}
                onChange={(expiryDate) => updateRow(index, { expiryDate })}
              />
              <SetupField
                label="File"
                hint={row.fileName ? `On file: ${row.fileName}` : "PDF or image · max 5 MB"}
              >
                <input
                  type="file"
                  accept=".pdf,image/*,.jpg,.jpeg,.png,.doc,.docx"
                  className="block w-full cursor-pointer text-xs file:mr-2 file:cursor-pointer file:rounded-md file:border-0 file:bg-muted file:px-2 file:py-1"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    if (file.size > MAX_DOCUMENT_BYTES) {
                      toast("Max file size 5 MB", "error");
                      return;
                    }
                    void readFileAsDataUrl(file).then((fileDataUrl) =>
                      updateRow(index, { fileName: file.name, fileDataUrl }),
                    );
                  }}
                />
              </SetupField>
            </EmsFormGrid>
          </EditableRow>
        );
      })}
      {!draft.documents.length ? <EmptyEditState text="No employee documents yet." /> : null}
    </div>
  );
}

function EditableRow({ title, onRemove, children }: { title: string; onRemove: () => void; children: ReactNode }) {
  return <section className="space-y-3 rounded-xl border border-border/70 p-3"><div className="flex items-center justify-between gap-3"><h3 className="text-sm font-medium">{title}</h3><Button type="button" variant="ghost" size="sm" className="cursor-pointer text-destructive hover:text-destructive" onClick={onRemove}>Remove</Button></div>{children}</section>;
}

function EmptyEditState({ text }: { text: string }) {
  return <p className="rounded-lg border border-dashed border-border/80 p-4 text-center text-xs text-muted-foreground">{text}</p>;
}

function formatGenderLabel(value: string | null | undefined): string {
  if (!value) return "-";
  const hit = GENDER_OPTIONS.find((o) => o.value === value.toLowerCase());
  if (hit) return hit.label;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatAddressLine(parts: (string | undefined | null)[]): string {
  const cleaned = parts.map((p) => (p || "").trim()).filter(Boolean);
  return cleaned.length ? cleaned.join(", ") : "-";
}

function isEmptyValue(value: ReactNode): boolean {
  if (value == null) return true;
  if (typeof value === "string") {
    const t = value.trim();
    return !t || t === "-";
  }
  return false;
}

function OverviewCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col rounded-xl border border-border/70 bg-card p-4 shadow-sm">
      <h3 className="border-b border-border/50 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      <div className="mt-3 flex-1">{children}</div>
    </div>
  );
}

function OverviewField({
  label,
  value,
  hideIfEmpty = false,
  className,
}: {
  label: string;
  value: ReactNode;
  hideIfEmpty?: boolean;
  className?: string;
}) {
  if (hideIfEmpty && isEmptyValue(value)) return null;
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <div className="mt-0.5 break-words text-sm font-medium text-foreground">
        {isEmptyValue(value) ? "-" : value}
      </div>
    </div>
  );
}

function OverviewTab({
  record,
}: {
  record: EmployeeRecord;
}) {
  const p = record.extension.personal;

  const fullAddress = formatAddressLine([
    p.currentAddress.line1,
    p.currentAddress.line2,
    p.currentAddress.city,
    p.currentAddress.state,
    p.currentAddress.pincode,
    p.currentAddress.country,
  ]);
  const permanentAddress = formatAddressLine([
    p.permanentAddress.line1,
    p.permanentAddress.line2,
    p.permanentAddress.city,
    p.permanentAddress.state,
    p.permanentAddress.pincode,
    p.permanentAddress.country,
  ]);

  return (
    <div className="space-y-4 text-sm">
      <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <OverviewCard title="Personal">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <OverviewField
                label="Gender"
                value={formatGenderLabel(p.gender || record.gender)}
              />
              <OverviewField
                label="Marital status"
                value={formatMaritalStatusLabel(p.maritalStatus)}
              />
              <OverviewField
                label="Date of birth"
                value={(() => {
                  // Display as yyyy-mm-dd (e.g. 1979-06-05)
                  const dob = toIsoDate(p.dateOfBirth);
                  if (!dob) return undefined;
                  return <PiiRevealValue value={dob} mask={maskDob} />;
                })()}
                hideIfEmpty
              />
              <OverviewField label="Nationality" value={p.nationality} hideIfEmpty />
              <OverviewField label="Blood group" value={p.bloodGroup} hideIfEmpty />
              <OverviewField
                label="Current address"
                value={
                  fullAddress !== "-" ? (
                    <PiiRevealValue value={fullAddress} mask={maskAddress} />
                  ) : (
                    "-"
                  )
                }
                className="sm:col-span-2"
              />
              <OverviewField
                label="Permanent address"
                value={
                  permanentAddress !== "-" ? (
                    <PiiRevealValue value={permanentAddress} mask={maskAddress} />
                  ) : (
                    "-"
                  )
                }
                className="sm:col-span-2"
              />
            </div>
          </OverviewCard>

          <OverviewCard title="Contact">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <OverviewField
                label="cache email id"
                value={
                  <PiiRevealValue
                    value={p.officialEmail || record.officialEmail}
                    mask={maskEmail}
                  />
                }
              />
              <OverviewField
                label="Email id"
                value={
                  p.personalEmail ? (
                    <PiiRevealValue value={p.personalEmail} mask={maskEmail} />
                  ) : undefined
                }
                hideIfEmpty
              />
              <OverviewField
                label="Emp. Contact No."
                value={
                  <PiiRevealValue
                    value={p.mobile || record.mobile}
                    mask={maskPhone}
                    mono
                  />
                }
              />
            </div>
          </OverviewCard>
        </div>

        <div className="flex flex-col gap-4">
          <OverviewCard title="Employment">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <OverviewField
                label="Legal entity"
                value={record.extension.employment.entityName}
              />
              <OverviewField label="Department" value={record.departmentName} />
              <OverviewField label="Designation" value={record.designationName} />
              <OverviewField label="Branch" value={record.branchName} />
              <OverviewField label="Reporting manager" value={record.reportingManagerName} />
              <OverviewField
                label="Employment type"
                value={formatEmploymentTypeLabel(record.employmentType)}
              />
              <OverviewField
                label="Joined"
                value={formatDateDdMmYyyy(record.joiningDate) || record.joiningDate}
              />
              <OverviewField
                label="Status"
                value={<HrStatusBadge status={record.lifecycleStatus} />}
              />
            </div>
          </OverviewCard>

          <OverviewCard title="Family / emergency contact">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <OverviewField label="Family Member Name" value={p.emergency.name} />
              <OverviewField
                label="Relation"
                value={formatRelationshipLabel(p.emergency.relationship)}
              />
              <OverviewField
                label="Contact No."
                value={
                  p.emergency.phone ? (
                    <PiiRevealValue value={p.emergency.phone} mask={maskPhone} mono />
                  ) : undefined
                }
              />
              <OverviewField label="Fathers name" value={p.fatherName || undefined} hideIfEmpty />
            </div>
          </OverviewCard>
        </div>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  const empty =
    value == null ||
    value === "" ||
    (typeof value === "string" && value.trim() === "");
  return (
    <div>
      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-0.5 text-sm text-foreground">{empty ? "-" : value}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase text-muted-foreground">{title}</h3>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function DataTableTab({
  loading,
  empty,
  columns,
  rows,
}: {
  loading: boolean;
  empty: string;
  columns: string[];
  rows: string[][];
}) {
  if (loading) {
    return <p className="text-xs text-muted-foreground">Loading…</p>;
  }
  if (!rows.length) {
    return empty ? <p className="text-xs text-muted-foreground">{empty}</p> : null;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-left text-xs">
        <thead>
          <tr className="border-b border-border/70 text-muted-foreground">
            {columns.map((c) => (
              <th key={c} className="py-2 pr-3 font-medium uppercase tracking-wide">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border/40">
              {row.map((cell, j) => (
                <td key={j} className="py-2 pr-3 align-top text-foreground">
                  {cell || "-"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ProfileDocPreview = {
  fileName: string;
  label: string;
  fileDataUrl: string;
  mimeType?: string;
};

function CertificatesTab({
  record,
  onChanged,
}: {
  record: EmployeeRecord;
  onChanged: (next: EmployeeRecord) => void;
}) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<ProfileDocPreview | null>(null);

  const certificates = useMemo(
    () => (record.extension.documents ?? []).filter((d) => d.source === "certificate"),
    [record.extension.documents],
  );

  async function persistDocs(nextDocs: EmployeeDocumentItem[]) {
    await updateEmployeeRecord(record, { documents: nextDocs });
    const next: EmployeeRecord = {
      ...record,
      extension: {
        ...record.extension,
        documents: nextDocs,
        updatedAt: new Date().toISOString(),
        updatedBy: "HR",
      },
    };
    onChanged(next);
    // Best-effort mirror into HR employee-documents (metadata + short local URI).
    try {
      const added = nextDocs.filter(
        (d) =>
          d.source === "certificate" &&
          !certificates.some((c) => c.id === d.id),
      );
      for (const cert of added) {
        if (!record.branchId) continue;
        await resourceService.create("/hr/employee-documents", {
          branch_id: record.branchId,
          company_id: record.companyId || undefined,
          employee_id: record.id,
          document_type: "certificate",
          document_name: cert.documentType.slice(0, 255),
          storage_uri: `local:certificate:${cert.id}`.slice(0, 500),
        });
      }
    } catch {
      /* extension is source of truth for the file */
    }
  }

  async function onUpload() {
    const certName = name.trim();
    if (!certName) {
      toast("Enter the certification name", "error");
      return;
    }
    if (!file) {
      toast("Choose a certificate file to upload", "error");
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      toast("File must be 2 MB or smaller", "error");
      return;
    }
    if (file.type && !ALLOWED_DOC_TYPES.includes(file.type)) {
      toast("Use PDF, PNG, or JPG", "error");
      return;
    }
    setSaving(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const item: EmployeeDocumentItem = {
        id: newUuid(),
        documentType: certName,
        documentNumber: "",
        issueDate: "",
        expiryDate: "",
        fileName: file.name,
        fileDataUrl: dataUrl,
        uploadedBy: "HR",
        uploadedAt: new Date().toISOString(),
        source: "certificate",
      };
      await persistDocs([...(record.extension.documents ?? []), item]);
      setName("");
      setFile(null);
      toast("Certificate uploaded", "success");
    } catch (err) {
      toast(formatApiError(err, "Couldn't upload the certificate. Try again."), "error");
    } finally {
      setSaving(false);
    }
  }

  async function onRemove(id: string) {
    setSaving(true);
    try {
      const nextDocs = (record.extension.documents ?? []).filter((d) => d.id !== id);
      await persistDocs(nextDocs);
      toast("Certificate removed", "success");
    } catch (err) {
      toast(formatApiError(err, "Couldn't remove the certificate. Try again."), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <Section title="Upload certificate">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <SetupField label="Name of certification" required>
            <SetupInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. AWS Solutions Architect"
              disabled={saving}
            />
          </SetupField>
          <SetupField label="Certificate file" required>
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
              className="block w-full cursor-pointer text-xs file:mr-2 file:cursor-pointer file:rounded-md file:border-0 file:bg-muted file:px-2 file:py-1"
              disabled={saving}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </SetupField>
          <Button
            type="button"
            size="sm"
            className="h-9 cursor-pointer gap-1.5 transition-colors duration-200"
            disabled={saving}
            onClick={() => void onUpload()}
          >
            <Upload className="size-3.5" />
            {saving ? "Saving…" : "Upload"}
          </Button>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          PDF, PNG, or JPG · max 2 MB. File is stored on the employee profile.
        </p>
      </Section>

      <Section title="Certificates on file">
        {!certificates.length ? (
          <p className="text-xs text-muted-foreground">No certificates uploaded yet.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {certificates.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{d.documentType}</p>
                  <p className="text-muted-foreground">
                    {d.fileName} · {d.uploadedBy}
                    {d.uploadedAt ? ` · ${new Date(d.uploadedAt).toLocaleDateString()}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {d.fileDataUrl ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 cursor-pointer gap-1"
                      onClick={() =>
                        setPreview({
                          fileName: d.fileName,
                          label: d.documentType,
                          fileDataUrl: d.fileDataUrl!,
                        })
                      }
                    >
                      <Eye className="size-3" />
                      View
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1 text-hrms-danger"
                    disabled={saving}
                    onClick={() => void onRemove(d.id)}
                  >
                    <Trash2 className="size-3" />
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {preview ? (
        <SetupDrawer
          open
          wide
          title={preview.label}
          description={preview.fileName}
          onClose={() => setPreview(null)}
        >
          <DocumentPreviewContent
            fileName={preview.fileName}
            dataUrl={preview.fileDataUrl}
          />
        </SetupDrawer>
      ) : null}
    </div>
  );
}

function DocumentsTab({
  onboardingDocs,
  bgDocs,
  hrDocs,
  loading,
}: {
  onboardingDocs: EmployeeDocumentItem[];
  bgDocs: BgDocumentDisplay[];
  hrDocs: Record<string, unknown>[];
  loading: boolean;
}) {
  const [preview, setPreview] = useState<ProfileDocPreview | null>(null);

  const portalDocs = onboardingDocs.filter(
    (d) =>
      d.source === "onboarding" ||
      (!d.source && d.uploadedBy.toLowerCase().includes("onboarding")),
  );
  const storedBgDocs = onboardingDocs.filter((d) => d.source === "bg_check");
  const otherLocal = onboardingDocs.filter(
    (d) =>
      !portalDocs.includes(d) &&
      !storedBgDocs.includes(d) &&
      d.source !== "certificate",
  );

  // Prefer live BG portal files; fall back to any previously imported copies.
  const bgSectionDocs: {
    id: string;
    label: string;
    fileName: string;
    fileDataUrl?: string;
    mimeType?: string;
    meta: string;
  }[] = bgDocs.length
    ? bgDocs.map((d) => ({
        id: d.id,
        label: d.label,
        fileName: d.fileName,
        fileDataUrl: d.fileDataUrl,
        mimeType: d.mimeType,
        meta: "BG check portal",
      }))
    : storedBgDocs.map((d) => ({
        id: d.id,
        label: d.documentType,
        fileName: d.fileName,
        fileDataUrl: d.fileDataUrl,
        meta: `${d.uploadedBy}${d.uploadedAt ? ` · ${new Date(d.uploadedAt).toLocaleDateString()}` : ""}`,
      }));

  function openPreview(doc: {
    fileName: string;
    label: string;
    fileDataUrl?: string;
    mimeType?: string;
  }) {
    if (!doc.fileDataUrl?.trim()) return;
    setPreview({
      fileName: doc.fileName,
      label: doc.label,
      fileDataUrl: doc.fileDataUrl,
      mimeType: doc.mimeType,
    });
  }

  return (
    <div className="space-y-5">
      <Section title="Uploaded During Onboarding">
        {!portalDocs.length ? (
          <p className="text-xs text-muted-foreground">No documents uploaded during onboarding.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {portalDocs.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <div>
                  <p className="font-medium">{d.documentType}</p>
                  <p className="text-muted-foreground">
                    {d.fileName} · {d.uploadedBy} ·{" "}
                    {d.uploadedAt ? new Date(d.uploadedAt).toLocaleDateString() : "-"}
                  </p>
                  {d.expiryDate ? <p className="text-amber-700">Expires {d.expiryDate}</p> : null}
                </div>
                {d.fileDataUrl ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1"
                    onClick={() =>
                      openPreview({
                        fileName: d.fileName,
                        label: d.documentType,
                        fileDataUrl: d.fileDataUrl,
                      })
                    }
                  >
                    <Eye className="size-3.5" />
                    Preview
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Uploaded During Background Check">
        {loading && !bgSectionDocs.length ? (
          <p className="text-xs text-muted-foreground">Loading BG documents…</p>
        ) : !bgSectionDocs.length ? (
          <p className="text-xs text-muted-foreground">
            No documents uploaded during background check.
          </p>
        ) : (
          <ul className="space-y-2 text-xs">
            {bgSectionDocs.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <div>
                  <p className="font-medium">{d.label}</p>
                  <p className="text-muted-foreground">
                    {d.fileName} · {d.meta}
                  </p>
                </div>
                {d.fileDataUrl ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1"
                    onClick={() =>
                      openPreview({
                        fileName: d.fileName,
                        label: d.label,
                        fileDataUrl: d.fileDataUrl,
                        mimeType: d.mimeType,
                      })
                    }
                  >
                    <Eye className="size-3.5" />
                    Preview
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="HR / Company Documents">
        {loading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : !hrDocs.length && !otherLocal.length ? (
          <p className="text-xs text-muted-foreground">No additional HR documents on file.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {otherLocal.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <div>
                  <p className="font-medium">{d.documentType}</p>
                  <p className="text-muted-foreground">
                    {d.fileName} · {d.uploadedBy}
                  </p>
                </div>
                {d.fileDataUrl ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1"
                    onClick={() =>
                      openPreview({
                        fileName: d.fileName,
                        label: d.documentType,
                        fileDataUrl: d.fileDataUrl,
                      })
                    }
                  >
                    <Eye className="size-3.5" />
                    Preview
                  </Button>
                ) : null}
              </li>
            ))}
            {hrDocs.map((d) => (
              <li
                key={String(d.id)}
                className="rounded-lg border border-border/60 px-3 py-2"
              >
                <p className="font-medium">
                  {String(d.document_type ?? "Document")}: {String(d.document_name ?? "-")}
                </p>
                <p className="text-muted-foreground">
                  {String(d.document_number ?? "")} · {String(d.verification_status ?? d.status ?? "")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {preview ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="emp-doc-preview-title"
          onClick={() => setPreview(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border/70 px-4 py-3">
              <div className="min-w-0">
                <h3 id="emp-doc-preview-title" className="truncate text-sm font-semibold">
                  {preview.fileName}
                </h3>
                <p className="text-[10px] uppercase text-muted-foreground">{preview.label}</p>
              </div>
              <button
                type="button"
                className="cursor-pointer shrink-0 rounded-md p-1 text-muted-foreground transition-colors duration-200 hover:bg-muted"
                aria-label="Close"
                onClick={() => setPreview(null)}
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="min-h-[200px] flex-1 overflow-auto bg-muted/20 p-4">
              <DocumentPreviewContent
                fileName={preview.fileName}
                dataUrl={preview.fileDataUrl}
                mimeType={preview.mimeType}
                viewOnly
              />
            </div>
            <div className="flex justify-end border-t border-border/70 px-4 py-3">
              <Button
                type="button"
                size="sm"
                className="cursor-pointer"
                onClick={() => setPreview(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
