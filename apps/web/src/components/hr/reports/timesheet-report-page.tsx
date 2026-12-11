"use client";

import { AttendanceTimesheetPanel } from "@/components/hr/attendance/attendance-timesheet-panel";
import { PageHeader } from "@/components/layout/page-header";

export function TimesheetReportPage() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <PageHeader
        title="Timesheet report"
        description="Monthly or pay-cycle attendance matrix for all employees. Export Excel or CSV."
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <AttendanceTimesheetPanel directory={null} />
      </div>
    </div>
  );
}
