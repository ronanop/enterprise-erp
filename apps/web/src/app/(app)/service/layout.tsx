"use client";

import type { ReactNode } from "react";
import { Suspense } from "react";

import { ModuleAccessGuard } from "@/components/layout/module-access-guard";
import { ServiceFieldEngineerLayoutGuard } from "@/components/service/service-field-engineer-layout-guard";

export default function ServiceLayout({ children }: { children: ReactNode }) {
  return (
    <ModuleAccessGuard moduleKey="service">
      <Suspense
        fallback={<div className="min-w-0 max-w-full overflow-x-clip">{children}</div>}
      >
        <ServiceFieldEngineerLayoutGuard>
          <div className="min-w-0 max-w-full overflow-x-clip">{children}</div>
        </ServiceFieldEngineerLayoutGuard>
      </Suspense>
    </ModuleAccessGuard>
  );
}
