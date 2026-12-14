import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { AuthGate } from "@/components/layout/auth-gate";

export default function AppLayout({ children }: { children: ReactNode }) {
  // Do not wrap AuthGate in Suspense — useSearchParams-driven Suspense remounts
  // cancelled the session probe and left the UI stuck on "Loading…".
  return (
    <AuthGate>
      <AppShell>{children}</AppShell>
    </AuthGate>
  );
}
