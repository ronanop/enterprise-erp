import { describe, expect, it } from "vitest";

import { buildAttendanceTimesheet, timesheetToSpreadsheetRows } from "@/lib/attendance-timesheet";
import type { AttendanceRecord } from "@/types/attendance-management";

function rec(
  employeeId: string,
  date: string,
  status: AttendanceRecord["status"],
  code = "E1",
): AttendanceRecord {
  return {
    id: `${employeeId}-${date}`,
    employeeId,
    branchId: "",
    shiftId: "",
    attendanceDate: date,
    checkIn: "",
    checkOut: "",
    workingHours: 0,
    breakTime: 0,
    overtimeHours: 0,
    status,
    apiStatus: status,
    location: "",
    device: "",
    source: "manual",
    approvalStatus: "none",
    recordStatus: "active",
    version: 1,
    notes: "",
    punches: [],
    extension: {
      displayStatus: status,
      breakStart: "",
      breakEnd: "",
      breakMinutes: 0,
      location: "",
      device: "",
      gpsCoordinates: "",
      sourceDetail: "manual",
      approvalStatus: "none",
      overtimeNormal: 0,
      overtimeDouble: 0,
      isLate: false,
      isEarlyExit: false,
      missedPunch: false,
      departmentName: "Tech",
      departmentId: "",
      designationName: "",
      employeeCode: code,
      employeeName: "Test User",
      shiftName: "",
      managerName: "",
    },
  };
}

describe("attendance-timesheet", () => {
  it("builds day codes and totals for a short range", () => {
    // 2026-11-18 Wed, 19 Thu, 20 Fri, 21 Sat
    const matrix = buildAttendanceTimesheet({
      periodStart: "2026-11-18",
      periodEnd: "2026-11-21",
      asOfDate: "2026-11-21",
      employees: [
        {
          employeeId: "u1",
          employeeCode: "E1",
          employeeName: "Test User",
          department: "Tech",
        },
      ],
      records: [
        rec("u1", "2026-11-18", "present"),
        rec("u1", "2026-11-19", "half_day"),
        rec("u1", "2026-11-20", "leave"),
      ],
    });
    expect(matrix.dates).toHaveLength(4);
    const row = matrix.rows[0];
    expect(row.days["2026-11-18"]).toBe("P");
    expect(row.days["2026-11-19"]).toBe("H");
    expect(row.days["2026-11-20"]).toBe("L");
    expect(row.days["2026-11-21"]).toBe("WO");
    expect(row.present).toBe(1);
    expect(row.half).toBe(1);
    expect(row.leave).toBe(1);
    expect(row.weeklyOff).toBe(1);
    expect(row.payableLike).toBe(2.5);

    const sheet = timesheetToSpreadsheetRows(matrix);
    expect(sheet[0].Code).toBe("E1");
    expect(sheet[0].Present).toBe(1);
  });

  it("marks unmarked past weekdays as absent", () => {
    const matrix = buildAttendanceTimesheet({
      periodStart: "2026-11-17", // Mon
      periodEnd: "2026-11-17",
      asOfDate: "2026-11-20",
      employees: [
        {
          employeeId: "u1",
          employeeCode: "E1",
          employeeName: "Test User",
          department: "Tech",
        },
      ],
      records: [],
    });
    expect(matrix.rows[0].days["2026-11-17"]).toBe("A");
    expect(matrix.rows[0].absent).toBe(1);
  });
});
