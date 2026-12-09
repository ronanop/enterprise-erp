"use client";

import type { ReactNode } from "react";

import { ModuleAccessGuard } from "@/components/layout/module-access-guard";

export default function IncidentTicketsLayout({ children }: { children: ReactNode }) {
  return <ModuleAccessGuard moduleKey="incident-tickets">{children}</ModuleAccessGuard>;
}
