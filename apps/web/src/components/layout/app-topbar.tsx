"use client";

import Link from "next/link";
import { LogIn } from "lucide-react";

import { AppTopbarNotifications } from "@/components/layout/app-topbar-notifications";
import { CompanyContextBadge } from "@/components/layout/company-context-badge";
import { usePageChromeTitleValue } from "@/components/layout/page-chrome-title";
import { ShellGlobalSearch } from "@/components/layout/shell-global-search";
import { useAuthUser } from "@/hooks/use-auth-user";

export function AppTopbar() {
  const { signedIn, loading } = useAuthUser();
  const showEntitySwitcher = signedIn;
  const pageTitle = usePageChromeTitleValue();

  return (
    <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-border/80 bg-card/80 px-4 backdrop-blur-md supports-backdrop-filter:bg-card/70 sm:gap-4 sm:px-6">
      {pageTitle ? (
        <h1
          className="max-w-[7.5rem] shrink-0 truncate text-sm font-semibold tracking-tight text-foreground sm:max-w-[12rem] md:max-w-[16rem] lg:max-w-[20rem]"
          title={pageTitle}
        >
          {pageTitle}
        </h1>
      ) : null}
      <ShellGlobalSearch className="min-w-0 flex-1" />

      <div className="flex shrink-0 items-center gap-2">
        {showEntitySwitcher ? <CompanyContextBadge /> : null}
        <AppTopbarNotifications />
        {!signedIn && !loading ? (
          <Link
            href="/login"
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground shadow-sm transition-opacity duration-200 hover:opacity-90"
          >
            <LogIn className="size-3.5" />
            Sign in
          </Link>
        ) : null}
      </div>
    </header>
  );
}
