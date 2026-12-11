import { Suspense } from "react";

import { LeaveOtReportPage } from "@/components/hr/reports/leave-ot-report-page";

export default function CompOffAttendanceReportRoutePage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading report…</p>}>
      <LeaveOtReportPage variant="comp-off-attendance" />
    </Suspense>
  );
}
