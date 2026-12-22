import { Suspense } from "react";

import { ServiceContractsPage } from "@/components/procurement/service-contracts-page";

export default function FinanceRcaPage() {
  return (
    <Suspense fallback={null}>
      <ServiceContractsPage />
    </Suspense>
  );
}