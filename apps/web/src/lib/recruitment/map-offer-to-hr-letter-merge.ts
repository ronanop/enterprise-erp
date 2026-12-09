/**
 * Map recruitment offer / candidate form values → HR letter merge tokens.
 */

import type { HrLetterMergeValues } from "@/lib/hr/hr-letter-merge";
import { COMPENSATION_SHEET_TOKEN } from "@/lib/salary-structure-excel";
import { amountInIndianWords } from "@/utils/purchase-order-amount-words";
import { formatInrGrouping } from "@/services/recruitment-ats-lookups";
import type { AtsCandidate, EmploymentType, JobOpening } from "@/types/recruitment-ats";

function formatDocDate(d = new Date()): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/** Display style for LOI / appointment: "Twenty Three Lakh … Only" (no currency prefix). */
export function salaryAmountInWords(annualCtc: number): string {
  if (!(annualCtc > 0)) return "";
  return amountInIndianWords(annualCtc).replace(/^Indian Rupee\s+/i, "");
}

export function formatJoiningDateForLetter(isoOrDate: string): string {
  const raw = String(isoOrDate || "").trim();
  if (!raw) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return formatDocDate(d);
}

export function buildHrLetterMergeFromOffer(opts: {
  candidate?: AtsCandidate | null;
  job?: JobOpening | null;
  department?: string;
  location?: string;
  joiningDate?: string;
  interviewDate?: string;
  ctc?: number;
  reportingManager?: string;
  employmentType?: EmploymentType | string | "";
  companyName?: string;
  companyAddress?: string;
  hrSignatory?: string;
  hrTitle?: string;
}): HrLetterMergeValues {
  const ctc = Number(opts.ctc) || 0;
  const today = formatDocDate();
  const location = opts.location || opts.job?.location || "";
  const company =
    opts.companyName?.trim() || "Cache Digitech Pvt. Ltd.";
  const address =
    opts.companyAddress?.trim() ||
    location ||
    "CRC2 Building, 337 Sultanpur, New Delhi-110030";

  return {
    employee_name: opts.candidate?.fullName || "",
    employee_code: opts.candidate?.candidateCode || "",
    designation: opts.job?.title || "",
    new_designation: opts.job?.title || "",
    department: opts.department || opts.job?.department || "",
    location,
    company_name: company,
    company_address: address,
    doc_date: today,
    today_date: today,
    joining_date: formatJoiningDateForLetter(opts.joiningDate || ""),
    last_working_date: "",
    interview_date: formatJoiningDateForLetter(opts.interviewDate || "") || today,
    ctc: ctc > 0 ? `Rs. ${formatInrGrouping(ctc)}` : "",
    salary_words: salaryAmountInWords(ctc),
    increment_amount: "",
    revised_ctc: ctc > 0 ? `Rs. ${formatInrGrouping(ctc)}` : "",
    increment_percent: "",
    appraisal_period: "",
    effective_date: "",
    stipend: ctc > 0 ? `Rs. ${formatInrGrouping(Math.round(ctc / 12))}` : "",
    internship_position: opts.job?.title || "",
    internship_duration: "",
    hr_signatory: opts.hrSignatory?.trim() || "Shweta Gaba",
    hr_title: opts.hrTitle?.trim() || "HR Head",
    compensation_sheet: ctc > 0 ? COMPENSATION_SHEET_TOKEN : "",
  };
}
