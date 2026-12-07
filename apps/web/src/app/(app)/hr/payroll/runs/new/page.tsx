import { Suspense } from "react";

import { PayrollRunNewPage } from "@/components/hr/payroll/payroll-run-new-page";
import { HrLoadingBlock } from "@/components/hr/hr-primitives";

export default function NewPayrollRunPage() {
  return (
    <Suspense fallback={<HrLoadingBlock label="Loading payroll…" />}>
      <PayrollRunNewPage />
    </Suspense>
  );
}
