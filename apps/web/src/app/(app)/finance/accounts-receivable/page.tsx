import { Suspense } from "react";

import { ObligationsPage } from "@/components/finance/obligations/obligations-page";

export default function AccountsReceivablePage() {
  return (
    <Suspense fallback={null}>
      <ObligationsPage view="receivable" />
    </Suspense>
  );
}
