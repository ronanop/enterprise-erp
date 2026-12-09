"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { erpModules } from "@/config/modules";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canAccessHref } from "@/lib/module-access";

/**
 * Blocks a module shell when the signed-in user was not assigned that module.
 * Keeps Incident Tickets and Service Management independently gated.
 */
export function ModuleAccessGuard({
  moduleKey,
  children,
}: {
  moduleKey: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const { user, moduleKeys, adminModuleKeys, loading } = useAuthUser();
  const mod = erpModules.find((m) => m.key === moduleKey);
  const allowed =
    Boolean(mod) &&
    canAccessHref(mod!.href, moduleKeys, user?.userType, adminModuleKeys);

  useEffect(() => {
    if (loading) return;
    if (!allowed) router.replace("/home");
  }, [allowed, loading, router]);

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        Checking access…
      </div>
    );
  }
  if (!allowed) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        You do not have access to this module.
      </div>
    );
  }
  return <>{children}</>;
}
