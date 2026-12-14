"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { WelcomeSplash } from "@/components/auth/welcome-splash";
import { PwaProvider } from "@/components/pwa/pwa-provider";
import { AuthSessionProvider } from "@/hooks/use-auth-user";
import {
  clearTokens,
  getAccessToken,
  isAuthenticated,
  markSessionPresent,
} from "@/lib/auth";
import {
  clearWelcomeSplash,
  peekWelcomeSplash,
  type WelcomeSplashPayload,
} from "@/lib/welcome-splash-session";
import { ApiClientError, apiClient } from "@/services/api-client";

const GATE_STARTED_KEY = "erp.auth.gate.startedAt";
const GATE_FAILSAFE_MS = 2_500;
const SESSION_PROBE_MS = 2_000;

function AuthGatePlaceholder({ message }: { message: string }) {
  return (
    <div className="flex min-h-dvh w-full items-center justify-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}

function isPublicAuthPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return (
    pathname.startsWith("/login") ||
    pathname.startsWith("/admin-login") ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/forgot-password") ||
    pathname.startsWith("/reset-password") ||
    pathname.startsWith("/change-password")
  );
}

function buildLoginHref(pathname: string | null): string {
  if (typeof window !== "undefined") {
    const path = pathname || window.location.pathname || "/home";
    const search = window.location.search || "";
    if (isPublicAuthPath(path)) return "/login";
    const next = `${path}${search}`;
    if (!next.startsWith("/") || next.startsWith("//")) return "/login";
    const loginBase =
      path === "/admin" || path.startsWith("/admin/") ? "/admin-login" : "/login";
    return `${loginBase}?next=${encodeURIComponent(next)}`;
  }
  return "/login";
}

function forceSignIn(pathname: string | null): void {
  if (typeof window === "undefined") return;
  if (isPublicAuthPath(window.location.pathname)) return;
  try {
    window.sessionStorage.removeItem(GATE_STARTED_KEY);
  } catch {
    /* ignore */
  }
  clearTokens();
  window.location.replace(buildLoginHref(pathname));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("session_probe_timeout")), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Auth shell for ERP routes.
 *
 * Important: do not use `useSearchParams` here — it suspends under the app
 * layout Suspense boundary, remounts this gate, cancels in-flight /auth/me
 * probes, and leaves the UI stuck on "Loading…".
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [phase, setPhase] = useState<"loading" | "redirect" | "ready">("loading");
  const [welcome, setWelcome] = useState<WelcomeSplashPayload | null>(null);

  useEffect(() => {
    let alive = true;
    setWelcome(peekWelcomeSplash());

    // Cross-remount failsafe: if we keep remounting before /auth/me finishes,
    // still bounce to login after GATE_FAILSAFE_MS wall time.
    const now = Date.now();
    let startedAt = now;
    try {
      const raw = window.sessionStorage.getItem(GATE_STARTED_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        startedAt = parsed;
      } else {
        window.sessionStorage.setItem(GATE_STARTED_KEY, String(now));
      }
    } catch {
      startedAt = now;
    }

    if (now - startedAt >= GATE_FAILSAFE_MS) {
      forceSignIn(pathname);
      return;
    }

    const failsafe = window.setTimeout(
      () => {
        forceSignIn(pathname);
      },
      Math.max(250, GATE_FAILSAFE_MS - (now - startedAt)),
    );

    async function resolveSession() {
      // No bearer and no session hint — skip API wait entirely.
      if (!getAccessToken() && !isAuthenticated()) {
        if (!alive) return;
        window.clearTimeout(failsafe);
        setPhase("redirect");
        forceSignIn(pathname);
        return;
      }

      try {
        await withTimeout(apiClient("/auth/me", { auth: true }), SESSION_PROBE_MS);
        if (!alive) return;
        window.clearTimeout(failsafe);
        try {
          window.sessionStorage.removeItem(GATE_STARTED_KEY);
        } catch {
          /* ignore */
        }
        markSessionPresent();
        setPhase("ready");
      } catch {
        if (!alive) return;
        window.clearTimeout(failsafe);
        setPhase("redirect");
        forceSignIn(pathname);
      }
    }

    void resolveSession();

    return () => {
      alive = false;
      window.clearTimeout(failsafe);
    };
  }, [pathname]);

  useEffect(() => {
    if (phase !== "ready") return;
    let cancelled = false;
    void withTimeout(
      apiClient<{ user?: { must_change_password?: boolean } }>("/auth/me", { auth: true }),
      SESSION_PROBE_MS,
    )
      .then((res) => {
        if (cancelled || !res.data?.user?.must_change_password) return;
        const next = buildLoginHref(pathname).includes("next=")
          ? (pathname || "/home")
          : pathname || "/home";
        window.location.replace(`/change-password?next=${encodeURIComponent(next)}`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [phase, pathname]);

  useEffect(() => {
    if (phase !== "ready") return;
    let lastCheckAt = 0;
    function onFocus() {
      const now = Date.now();
      if (now - lastCheckAt < 15_000) return;
      lastCheckAt = now;
      void apiClient("/auth/me", { auth: true })
        .then(() => {
          markSessionPresent();
        })
        .catch((err) => {
          if (err instanceof ApiClientError && err.status === 401) {
            forceSignIn(pathname);
          }
        });
    }
    function onAuthChange() {
      if (!isAuthenticated()) {
        forceSignIn(pathname);
      }
    }
    window.addEventListener("focus", onFocus);
    window.addEventListener("erp-auth-change", onAuthChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("erp-auth-change", onAuthChange);
    };
  }, [phase, pathname]);

  const finishWelcome = useCallback(() => {
    clearWelcomeSplash();
    setWelcome(null);
  }, []);

  if (phase === "loading") {
    return <AuthGatePlaceholder message="Loading…" />;
  }

  if (phase === "redirect") {
    return <AuthGatePlaceholder message="Redirecting to sign-in…" />;
  }

  return (
    <AuthSessionProvider>
      {welcome ? (
        <WelcomeSplash userName={welcome.userName} onComplete={finishWelcome} />
      ) : null}
      <PwaProvider />
      {children}
    </AuthSessionProvider>
  );
}
