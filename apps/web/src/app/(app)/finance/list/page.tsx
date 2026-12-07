import { Suspense } from "react";

import { PartiesListPage } from "@/components/finance/parties/parties-list-page";

export default function FinanceListPage() {
  // useSearchParams (the active tab) needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <PartiesListPage />
    </Suspense>
  );
}
