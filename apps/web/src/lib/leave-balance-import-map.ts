/** Column mapping helpers for leave-balance Excel/CSV import. */

export type LeaveBalanceImportFieldKey =
  | ""
  | "employee_code"
  | "leave_type_code"
  | "balance_year"
  | "remaining"
  | "opening_balance"
  | "accrued"
  | "used";

export const LEAVE_BALANCE_IMPORT_FIELD_OPTIONS: { value: LeaveBalanceImportFieldKey; label: string }[] = [
  { value: "", label: "— Ignore —" },
  { value: "employee_code", label: "Employee code" },
  { value: "leave_type_code", label: "Leave type code (SL / CL / …)" },
  { value: "balance_year", label: "Balance year (optional)" },
  { value: "remaining", label: "Leaves left / remaining" },
  { value: "opening_balance", label: "Opening balance" },
  { value: "accrued", label: "Accrued (optional)" },
  { value: "used", label: "Used (optional)" },
];

export type NormalizedLeaveBalanceImportRow = {
  employee_code: string;
  leave_type_code: string;
  balance_year?: number | null;
  remaining?: number | null;
  opening_balance?: number | null;
  accrued?: number | null;
  used?: number | null;
};

/**
 * Downloadable import template (long format — one row per employee + leave type).
 * Codes must exist for the employee's company (CL / SL / CO / …).
 */
export const LEAVE_BALANCE_IMPORT_SAMPLE_CSV = [
  "employee_code,leave_type_code,remaining,used,balance_year",
  "CT5249,CL,1,0,2026",
  "CT5249,SL,5,0,2026",
  "CT0273,CL,12,0,2026",
  "CT0273,SL,5,0,2026",
  "CT0239,CL,12,0,2026",
  "CT0239,SL,5,0,2026",
].join("\n");

function normHeader(h: string): string {
  return String(h || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/]+/g, "");
}

const HEADER_ALIASES: Record<string, LeaveBalanceImportFieldKey> = {
  employeecode: "employee_code",
  empcode: "employee_code",
  code: "employee_code",
  employeeno: "employee_code",
  empno: "employee_code",
  leavetypecode: "leave_type_code",
  leavetype: "leave_type_code",
  leavecode: "leave_type_code",
  typecode: "leave_type_code",
  type: "leave_type_code",
  remaining: "remaining",
  leavesleft: "remaining",
  leaveleft: "remaining",
  balance: "remaining",
  closingbalance: "remaining",
  openingbalance: "opening_balance",
  opening: "opening_balance",
  accrued: "accrued",
  used: "used",
  balanceyear: "balance_year",
  year: "balance_year",
};

export function extractLeaveBalanceImportHeaders(matrix: string[][]): {
  headerIdx: number;
  headers: string[];
  displayHeaders: string[];
} {
  for (let r = 0; r < Math.min(matrix.length, 30); r += 1) {
    const row = matrix[r] || [];
    const normalized = row.map(normHeader);
    const hits = normalized.filter((h) => HEADER_ALIASES[h]).length;
    if (hits >= 2) {
      return {
        headerIdx: r,
        headers: normalized,
        displayHeaders: row.map((h) => String(h ?? "").trim()),
      };
    }
  }
  return { headerIdx: -1, headers: [], displayHeaders: [] };
}

export function guessLeaveBalanceColumnMapping(headers: string[]): LeaveBalanceImportFieldKey[] {
  const used = new Set<LeaveBalanceImportFieldKey>();
  return headers.map((h) => {
    const key = HEADER_ALIASES[normHeader(h)] || "";
    if (!key || used.has(key)) return "";
    used.add(key);
    return key;
  });
}

function parseOptionalNumber(raw: string): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function parseLeaveBalanceImportWithMapping(
  matrix: string[][],
  headerIdx: number,
  mapping: LeaveBalanceImportFieldKey[],
): { rows: NormalizedLeaveBalanceImportRow[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rows: NormalizedLeaveBalanceImportRow[] = [];

  if (headerIdx < 0) {
    errors.push("Could not find header row.");
    return { rows, errors, warnings };
  }
  if (!mapping.includes("employee_code")) {
    errors.push("Map a column to Employee code.");
  }
  if (!mapping.includes("leave_type_code")) {
    errors.push("Map a column to Leave type code (CL / SL / …).");
  }
  if (!mapping.includes("remaining") && !mapping.includes("opening_balance")) {
    errors.push("Map a column to Leaves left / remaining (or Opening balance).");
  }
  if (errors.length) return { rows, errors, warnings };

  for (let r = headerIdx + 1; r < matrix.length; r += 1) {
    const line = matrix[r] || [];
    const get = (field: LeaveBalanceImportFieldKey): string => {
      const idx = mapping.indexOf(field);
      if (idx < 0) return "";
      return String(line[idx] ?? "").trim();
    };

    const employee_code = get("employee_code").toUpperCase();
    const leave_type_code = get("leave_type_code").toUpperCase();
    if (!employee_code && !leave_type_code) continue;
    if (!employee_code || !leave_type_code) {
      errors.push(`Row ${r + 1}: employee_code and leave_type_code required`);
      continue;
    }

    const remaining = parseOptionalNumber(get("remaining"));
    const opening_balance = parseOptionalNumber(get("opening_balance"));
    const accrued = parseOptionalNumber(get("accrued"));
    const used = parseOptionalNumber(get("used"));
    const balance_year = parseOptionalNumber(get("balance_year"));

    if (remaining == null && opening_balance == null) {
      errors.push(`Row ${r + 1}: remaining or opening_balance required`);
      continue;
    }

    rows.push({
      employee_code,
      leave_type_code,
      remaining,
      opening_balance,
      accrued,
      used,
      balance_year: balance_year != null ? Math.trunc(balance_year) : null,
    });
  }

  if (!rows.length && !errors.length) {
    errors.push("No data rows found under the header.");
  }
  return { rows, errors, warnings };
}
