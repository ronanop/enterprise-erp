import { Suspense } from "react";

import { ObligationsPage } from "@/components/finance/obligations/obligations-page";

export default function AccountsPayablePage() {
  return (
    <Suspense fallback={null}>
      <ObligationsPage view="payable" />
    </Suspense>
  );
}
