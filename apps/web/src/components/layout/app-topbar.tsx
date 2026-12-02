"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LogIn, LogOut } from "lucide-react";

import { ServiceNotificationsBell } from "@/components/layout/service-notifications-bell";
import { ServiceApprovalPopup } from "@/components/service/service-approval-popup";
import { Button } from "@/components/ui/button";
import { clearTokens, isAuthenticated } from "@/lib/auth";
import { authService } from "@/services/api-client";

export function AppTopbar() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    setSignedIn(isAuthenticated());
  }, []);

  async function handleLogout() {
    try {
      await authService.logout();
    } catch {
      clearTokens();
    }
    setSignedIn(false);
  }

  return (
    <>
      <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-4 border-b border-border/80 bg-card/80 px-4 backdrop-blur-md supports-backdrop-filter:bg-card/70 sm:px-6">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium tracking-tight">Workspace</p>
        </div>

        <div className="flex items-center gap-2">
          {signedIn ? <ServiceNotificationsBell /> : null}
          {signedIn ? (
            <Button variant="outline" size="sm" className="shadow-none" onClick={() => void handleLogout()}>
              <LogOut className="size-3.5" />
              Sign out
            </Button>
          ) : (
            <Link
              href="/login"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
            >
              <LogIn className="size-3.5" />
              Sign in
            </Link>
          )}
        </div>
      </header>
      {signedIn ? <ServiceApprovalPopup /> : null}
    </>
  );
}
