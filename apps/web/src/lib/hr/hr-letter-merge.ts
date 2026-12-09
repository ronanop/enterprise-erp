/**
 * Merge fields for HR letter templates (Option A).
 * Tokens match the blanks in Cache Digitech Word letter pack.
 */

import type { HrLetterKind } from "@/types/hr-letters";

export type HrLetterMergeField = {
  id: string;
  label: string;
  token: string;
  /** Shown in mapping preview, e.g. employee.name / employee.CTC */
  dataPath: string;
  sample: string;
};

export const HR_LETTER_MERGE_FIELDS: HrLetterMergeField[] = [
  { id: "employee_name", label: "Employee name", token: "[Employee Name]", dataPath: "employee.name", sample: "Navin Narayanan Nair" },
  { id: "employee_code", label: "Employee ID", token: "[Employee Code]", dataPath: "employee.code", sample: "VPL5381" },
  { id: "designation", label: "Designation", token: "[Designation]", dataPath: "employee.designation", sample: "VP AI Practice" },
  { id: "new_designation", label: "New designation", token: "[New Designation]", dataPath: "employee.newDesignation", sample: "Senior Manager" },
  { id: "department", label: "Department", token: "[Department]", dataPath: "employee.department", sample: "Technical" },
  { id: "location", label: "Location", token: "[Location]", dataPath: "employee.location", sample: "New Delhi" },
  { id: "company_name", label: "Company name", token: "[Company Name]", dataPath: "company.name", sample: "Cache Digitech Pvt. Ltd." },
  { id: "company_address", label: "Company address", token: "[Company Address]", dataPath: "company.address", sample: "CRC2 Building, 337 Sultanpur, New Delhi-110030" },
  { id: "doc_date", label: "Letter date", token: "[Doc Date]", dataPath: "letter.docDate", sample: "30/11/2026" },
  { id: "today_date", label: "Today's date", token: "[Today Date]", dataPath: "letter.todayDate", sample: "30/11/2026" },
  { id: "joining_date", label: "Joining date", token: "[Joining Date]", dataPath: "employee.joiningDate", sample: "11/08/2026" },
  { id: "last_working_date", label: "Last working day", token: "[Last Working Date]", dataPath: "employee.lastWorkingDate", sample: "30/11/2026" },
  { id: "interview_date", label: "Interview date", token: "[Interview Date]", dataPath: "employee.interviewDate", sample: "01/08/2026" },
  { id: "ctc", label: "Annual CTC", token: "[CTC]", dataPath: "employee.CTC", sample: "Rs. 23,64,000" },
  { id: "salary_words", label: "Salary in words", token: "[Salary in Words]", dataPath: "employee.salaryInWords", sample: "Twenty Three Lakh Sixty Four Thousand Only" },
  {
    id: "compensation_sheet",
    label: "Compensation Sheet",
    token: "[Compensation Sheet]",
    dataPath: "employee.compensationSheet",
    sample: "[Compensation Sheet]",
  },
  { id: "increment_amount", label: "Increment amount", token: "[Increment Amount]", dataPath: "employee.incrementAmount", sample: "Rs. 1,20,000" },
  { id: "revised_ctc", label: "Revised CTC", token: "[Revised CTC]", dataPath: "employee.revisedCTC", sample: "Rs. 24,84,000" },
  { id: "increment_percent", label: "Increment %", token: "[Increment Percent]", dataPath: "employee.incrementPercent", sample: "5%" },
  { id: "appraisal_period", label: "Appraisal period", token: "[Appraisal Period]", dataPath: "employee.appraisalPeriod", sample: "2025 to 2026" },
  { id: "effective_date", label: "Effective date", token: "[Effective Date]", dataPath: "employee.effectiveDate", sample: "August 2026" },
  { id: "stipend", label: "Stipend", token: "[Stipend]", dataPath: "employee.stipend", sample: "Rs. 15,000" },
  { id: "internship_position", label: "Internship position", token: "[Internship Position]", dataPath: "employee.internshipPosition", sample: "IT Trainee" },
  { id: "internship_duration", label: "Internship duration", token: "[Internship Duration]", dataPath: "employee.internshipDuration", sample: "01/06/2026 to 31/08/2026" },
  { id: "hr_signatory", label: "HR signatory", token: "[HR Signatory]", dataPath: "hr.signatory", sample: "Shweta Gaba" },
  { id: "hr_title", label: "HR title", token: "[HR Title]", dataPath: "hr.title", sample: "HR Head" },
];

export type HrLetterMergeValues = Partial<Record<(typeof HR_LETTER_MERGE_FIELDS)[number]["id"], string>>;

export function sampleHrLetterMergeValues(): HrLetterMergeValues {
  const out: HrLetterMergeValues = {};
  for (const f of HR_LETTER_MERGE_FIELDS) out[f.id] = f.sample;
  return out;
}

/** Fill tokens with data-path labels (employee.name, employee.CTC, …). */
export function pathHrLetterMergeValues(): HrLetterMergeValues {
  const out: HrLetterMergeValues = {};
  for (const f of HR_LETTER_MERGE_FIELDS) out[f.id] = f.dataPath;
  return out;
}

/**
 * Preview values: sample by default; any id in `asPathIds` shows its dataPath instead
 * so you can see which employee field feeds that spot.
 */
export function previewHrLetterMergeValues(asPathIds: Iterable<string>): HrLetterMergeValues {
  const pathSet = new Set(asPathIds);
  const out: HrLetterMergeValues = {};
  for (const f of HR_LETTER_MERGE_FIELDS) {
    out[f.id] = pathSet.has(f.id) ? f.dataPath : f.sample;
  }
  return out;
}

export function applyHrLetterMergeFields(
  body: string,
  values: HrLetterMergeValues,
  opts?: { blankMissing?: boolean },
): string {
  let text = body || "";
  for (const field of HR_LETTER_MERGE_FIELDS) {
    const raw = values[field.id];
    const value =
      raw != null && String(raw).trim()
        ? String(raw).trim()
        : opts?.blankMissing
          ? ""
          : field.token;
    const re = new RegExp(field.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
    text = text.replace(re, value);
  }
  return text;
}

export const HR_LETTER_KIND_LABELS: Record<HrLetterKind, string> = {
  appointment: "Appointment Letter",
  appraisal: "Appraisal Letter",
  designation_change: "Designation Change",
  increment: "Increment Letter",
  internship_completion: "Internship Completion",
  internship_offer: "Internship Offer",
  letter_of_intent: "Letter of Intent",
  relieving: "Relieving Letter",
  relieving_digitech: "Relieving Letter (Digitech)",
  custom: "Custom Letter",
};

/** Bodies converted from the Cache Digitech Word pack with merge tokens. */
export const HR_LETTER_SEED_BODIES: Record<Exclude<HrLetterKind, "custom">, string> = {
  appointment: `EMPLOYMENT AGREEMENT

Date: [Doc Date]
Emp ID: [Employee Code]

Dear [Employee Name],

Appointed as "[Designation]"

Further to your acceptance of letter of intent and successful completion of your joining, [Company Name] is pleased to issue you the letter of appointment.

Terms and Conditions of Employment

This letter/Agreement sets out the particulars of your terms and conditions of employment with [Company Name] ("the Company"). If you have any questions regarding its contents, you should refer them in the first instance to the Human Resource.

Commencement and Probationary Period
Your employment with the Company will commence on [Joining Date] and will be subject to a probationary period as per company policy.

Place of Work
Your normal place of work will be at [Company Address]. The Company reserves the right to change this to any place in future.

Salary and Benefits
Your salary is [Salary in Words] ([CTC]) per annum in addition to other allowances and will be paid in equal monthly installments by direct transfer to your bank account, on the seventh business day of the following month.

Holidays/Leave
You are entitled to leaves as per company policy during the term of employment.

We look forward to your valuable contributions at [Company Name].

For [Company Name]

[HR Signatory]
[HR Title]
`,

  appraisal: `Date: [Doc Date]

To,
[Employee Name]
[Employee Code]
[Designation]

Subject: Appraisal Letter

Dear [Employee Name],

We are pleased to inform you that based on your performance during the appraisal period [Appraisal Period], your performance rating has been assessed.

Accordingly, effective [Effective Date], your revised annual CTC will be [Revised CTC] reflecting an increment of [Increment Percent].

We appreciate your contributions and look forward to your continued success at [Company Name].

Yours sincerely,

[HR Signatory]
[HR Title]
[Company Name]
`,

  designation_change: `Date: [Doc Date]

Name – [Employee Name]
Employee Code - [Employee Code]
Location – [Location]

Designation change letter

Keeping in view the new roles & responsibilities assigned, you are being re-designated as "[New Designation]" with immediate effect.

All the other terms and condition of your Appointment Letter will remain same.

We look forward to your valuable contributions and wish you all the very best for a rewarding career with the organisation.

For [Company Name]

[HR Signatory]
[HR Title]
`,

  increment: `Increment Letter

[Employee Name]
[Designation]
[Employee Code]

Subject: Letter of Increment

Dear [Employee Name],

Congratulations!

We would like to convey our hearty congratulations for your hard work and dedication towards organization objectives and it is our pleasure to announce an increment of [Increment Amount] P.A, and your restructured salary shall be [Revised CTC] which will be effective from [Effective Date].

We are sure that this will motivate you and you will strive to continuously improve in your performance in future also.

With best wishes,

[HR Signatory]
[HR Title]
`,

  internship_completion: `[Company Name]
Date: [Doc Date]

To,
[Employee Name]

Subject: Internship Completion Letter

Dear [Employee Name],

This is to certify that you have successfully completed your internship with [Company Name] as a [Designation].

Internship Details:
Position: [Internship Position]
Duration: [Internship Duration]
Location: [Location]

During this period, you demonstrated enthusiasm, dedication, and a willingness to learn. We appreciate your efforts and wish you success in your future endeavours. This certificate is issued as recognition of your contribution during the internship period.

Best regards,

[Company Name]
[HR Signatory]
[HR Title]
`,

  internship_offer: `OFFER LETTER

Date: [Doc Date]
Name: [Employee Name]

Subject: Offer of Employment - [Designation]

Dear [Employee Name],

We are pleased to offer you a position as a [Designation] at [Company Name]. This position is part of our placement program, and we are confident that you will find this opportunity to be a valuable step in your career.

1. Position Details:
Designation: [Designation]
Location: [Company Address]
Joining Date: [Joining Date]
Stipend: [Stipend] per month

Bond Period:
You are required to enter into an employment bond with the company for a period of 1 year from your date of joining. You will be liable to pay a penalty of 3 months stipend if you choose to leave before completion of the bond period.

Responsibilities:
You will be assigned to work on projects under the guidance of a senior engineer or any other senior assigned. You will participate in training programs as decided by [Company Name].

4. Terms and Conditions:
This offer is contingent upon your satisfactory completion of your degree program.
You will be on probation for a period of 3 months.
Your employment will be confirmed upon satisfactory performance during the probation period.
Your employment is subject to the company's Code of Conduct, policies and procedures.

In case of any query feel free to contact the HR Team.

DECLARATION
I hereby declare that I have understood the letter of offer and I agree to adhere and abide by the clauses of [Company Name].

[Company Name]
Authorized Signatory (HR): [HR Signatory]
Applicant: [Employee Name]
`,

  letter_of_intent: `Letter of Intent

Dear [Employee Name],

With reference to your application and subsequent interview you had with us, we are pleased to shortlist you for the position of "[Designation]" as per our discussion during the interview on [Interview Date] for a career with [Company Name]. Your annual remuneration offered to you is [Salary in Words] ([CTC]).

You are requested to report to the HR Team on [Joining Date].

You are hereby advised to produce attested photocopies of the following documents with originals:
1. AADHAR / VOTER CARD
2. PAN CARD (BOTH SIDES)
3. CANCELLED CHEQUE / PASSBOOK
4. 3 PASSPORT SIZED PHOTOGRAPHS
5. PASSPORT / DRIVING LICENCE
6. 10TH & 12TH MARKSHEET
7. CURRENT AND PERMANENT ADDRESS PROOF
8. HIGHEST QUALIFICATION CERTIFICATES AND MARKSHEET
9. PREVIOUS COMPANY RELIEVING & EXPERIENCE LETTERS
10. LAST 3 MONTHS SALARY SLIPS
11. OFFER AND APPOINTMENT LETTERS

The Appointment letter with terms and conditions would be released after the successful validation of your documents. In case of any query feel free to contact the HR Team.

Wish you all the best and welcome to [Company Name].

DECLARATION
I hereby declare that I have understood the letter of offer and I agree to adhere and abide by the clauses of [Company Name].

[Company Name]
Offer Accepted
Authorized Signatory (HR): [HR Signatory]
Applicant: [Employee Name]

[Compensation Sheet]
`,

  relieving: `Date: [Doc Date]

RELIEVING LETTER

This is to certify that [Employee Name] worked as a "[Designation]" in our organization for the period of [Joining Date] to [Last Working Date].

During this tenure we found them sincere, honest and hardworking. They have undertaken various tasks and have successfully completed them to a superior benchmark.

We wish them good luck for their future endeavors.

For [Company Name]

[HR Signatory]
[HR Title]

[Company Name]
Registered Office [Company Address]
`,

  relieving_digitech: `Emp Id - [Employee Code]                                          Date: [Doc Date]

RELIEVING LETTER

This is to certify that [Employee Name] worked as an "[Designation]" in our organization for the period of [Joining Date] to [Last Working Date].

During this tenure we found them sincere, honest and hardworking. They have undertaken various tasks and have successfully completed them to a superior benchmark.

We wish them good luck for their future endeavors.

For Cache Digitech Pvt Ltd.

[HR Signatory]
[HR Title]
`,
};
