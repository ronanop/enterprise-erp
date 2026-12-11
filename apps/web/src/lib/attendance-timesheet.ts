/**
 * Monthly / pay-cycle attendance timesheet matrix (all employees × dates).
 * Codes align with calendar: P, A, H, L, WO, HOL, WFH, Late, …
 */

import { CALENDAR_CODES, type AttendanceRecord, type AttendanceStatusCode } from "@/types/attendance-management";
import type { SpreadsheetRow } from "@/lib/spreadsheet";

export type TimesheetDayCode =
  | "P"
  | "A"
  | "H"
  | "L"
  | "WO"
  | "HOL"
  | "WFH"
  | "Late"
  | "EE"
  | "MP"
  | "-";

export type TimesheetEmployeeRef = {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
};

export type TimesheetRow = {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  /** ISO date → day code */
  days: Record<string, TimesheetDayCode>;
  present: number;
  half: number;
  leave: number;
  weeklyOff: number;
  holiday: number;
  absent: number;
  /** Present + half×0.5 + leave (paid leave counts toward payable in many sheets). */
  payableLike: number;
};

export type TimesheetMatrix = {
  periodStart: string;
  periodEnd: string;
  dates: string[];
  rows: TimesheetRow[];
  legend: { code: string; label: string }[];
};

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  let cur = new Date(y1, m1 - 1, d1);
  const end = new Date(y2, m2 - 1, d2);
  while (cur <= end) {
    days.push(
      `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`,
    );
    cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
  }
  return days;
}

function todayIso(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isWeekend(iso: string): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return dow === 0 || dow === 6;
}

function statusToCode(status: string): TimesheetDayCode {
  const key = status as AttendanceStatusCode;
  if (key in CALENDAR_CODES) {
    const c = CALENDAR_CODES[key];
    if (c === "P" || c === "A" || c === "H" || c === "L" || c === "WO" || c === "HOL" || c === "WFH" || c === "Late" || c === "EE" || c === "MP") {
      return c;
    }
  }
  switch (status) {
    case "present":
    case "on_duty":
      return "P";
    case "absent":
      return "A";
    case "half_day":
      return "H";
    case "leave":
      return "L";
    case "weekend":
      return "WO";
    case "holiday":
      return "HOL";
    case "work_from_home":
      return "WFH";
    case "late":
      return "Late";
    case "early_exit":
      return "EE";
    case "missed_punch":
    case "miss_punch":
      return "MP";
    default:
      return "A";
  }
}

function presentWeight(code: TimesheetDayCode): number {
  if (code === "P" || code === "WFH" || code === "Late" || code === "EE" || code === "MP") return 1;
  if (code === "H") return 0.5;
  return 0;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Short header for date column: "21" or "21 Oct". */
export function timesheetDateHeader(iso: string, withMonth = false): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!withMonth) return String(d);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[(m || 1) - 1]}`;
}

/**
 * Build all-employee day matrix for [periodStart, periodEnd].
 * Unmarked past weekdays → A; Sat/Sun without record → WO; future → "-".
 */
export function buildAttendanceTimesheet(input: {
  periodStart: string;
  periodEnd: string;
  employees: TimesheetEmployeeRef[];
  records: AttendanceRecord[];
  asOfDate?: string;
}): TimesheetMatrix {
  const start = input.periodStart.slice(0, 10);
  const end = input.periodEnd.slice(0, 10);
  const dates = eachDay(start, end);
  const asOf = (input.asOfDate || todayIso()).slice(0, 10);

  const byEmpDate = new Map<string, AttendanceRecord>();
  for (const r of input.records) {
    const id = (r.employeeId || "").toLowerCase();
    const code = (r.extension?.employeeCode || "").toLowerCase();
    const date = (r.attendanceDate || "").slice(0, 10);
    if (!date) continue;
    if (id) byEmpDate.set(`${id}|${date}`, r);
    if (code) byEmpDate.set(`${code}|${date}`, r);
  }

  const rows: TimesheetRow[] = input.employees
    .map((emp) => {
      const idKey = emp.employeeId.toLowerCase();
      const codeKey = (emp.employeeCode || "").toLowerCase();
      const days: Record<string, TimesheetDayCode> = {};
      let present = 0;
      let half = 0;
      let leave = 0;
      let weeklyOff = 0;
      let holiday = 0;
      let absent = 0;

      for (const date of dates) {
        const rec =
          byEmpDate.get(`${idKey}|${date}`) ||
          (codeKey ? byEmpDate.get(`${codeKey}|${date}`) : undefined);

        let code: TimesheetDayCode;
        if (rec) {
          code = statusToCode(rec.status);
        } else if (date > asOf) {
          code = "-";
        } else if (isWeekend(date)) {
          code = "WO";
        } else {
          code = "A";
        }
        days[date] = code;

        if (code === "H") half += 1;
        else if (presentWeight(code) >= 1) present += 1;
        else if (code === "L") leave += 1;
        else if (code === "WO") weeklyOff += 1;
        else if (code === "HOL") holiday += 1;
        else if (code === "A") absent += 1;
      }

      const payableLike = round1(present + half * 0.5 + leave);
      return {
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode || "—",
        employeeName: emp.employeeName || "—",
        department: emp.department || "—",
        days,
        present,
        half,
        leave,
        weeklyOff,
        holiday,
        absent,
        payableLike,
      };
    })
    .sort((a, b) =>
      a.employeeName.localeCompare(b.employeeName, undefined, { sensitivity: "base" }),
    );

  return {
    periodStart: start,
    periodEnd: end,
    dates,
    rows,
    legend: [
      { code: "P", label: "Present" },
      { code: "H", label: "Half day" },
      { code: "L", label: "Leave" },
      { code: "A", label: "Absent / LOP" },
      { code: "WO", label: "Weekly off" },
      { code: "HOL", label: "Holiday" },
      { code: "WFH", label: "Work from home" },
      { code: "Late", label: "Late" },
      { code: "-", label: "Future / no mark" },
    ],
  };
}

export function timesheetToSpreadsheetRows(matrix: TimesheetMatrix): SpreadsheetRow[] {
  const showMonth = true;
  return matrix.rows.map((r) => {
    const row: SpreadsheetRow = {
      Code: r.employeeCode,
      Employee: r.employeeName,
      Department: r.department,
    };
    for (const d of matrix.dates) {
      row[timesheetDateHeader(d, showMonth)] = r.days[d] ?? "";
    }
    row.Present = r.present;
    row.Half = r.half;
    row.Leave = r.leave;
    row.WO = r.weeklyOff;
    row.Holiday = r.holiday;
    row.Absent = r.absent;
    row["Payable (P+H/2+L)"] = r.payableLike;
    return row;
  });
}

export function timesheetFileBase(periodStart: string, periodEnd: string): string {
  return `timesheet-${periodStart}_to_${periodEnd}`;
}
