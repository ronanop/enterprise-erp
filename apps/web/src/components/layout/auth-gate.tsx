"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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

/** Soft ceiling so a hung API does not leave the shell on "Loading…" forever. */
const SESSION_PROBE_MS = 20_000;
/** Only kick to login after this if we still have no usable session hint/token. */
const GATE_FAILSAFE_MS = 25_000;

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
    // Always employee sign-in. Sending /admin 401s to /admin-login trapped
    // employee-code logins in a loop after a hard navigation.
    return `/login?next=${encodeURIComponent(next)}`;
  }
  return "/login";
}

function forceSignIn(pathname: string | null): void {
  if (typeof window === "undefined") return;
  if (isPublicAuthPath(window.location.pathname)) return;
  clearTokens();
  window.location.replace(buildLoginHref(pathname));
}

function isConfirmedUnauthorized(err: unknown): boolean {
  return err instanceof ApiClientError && err.status === 401;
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
 * Important:
 * - Do not use `useSearchParams` here — it suspends under the app layout
 *   Suspense boundary and remounts this gate.
 * - Do not re-probe `/auth/me` on every pathname change with a short timeout —
 *   that logged users out under load (queue / slow API) after ~1–2 minutes of use.
 * - Only force login on a confirmed 401 (or no session at all). Timeouts and
 *   transient network errors must not clear a still-valid cookie session.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const [phase, setPhase] = useState<"loading" | "redirect" | "ready">("loading");
  const [welcome, setWelcome] = useState<WelcomeSplashPayload | null>(null);
  const passwordCheckDone = useRef(false);

  useEffect(() => {
    let alive = true;
    setWelcome(peekWelcomeSplash());

    const failsafe = window.setTimeout(() => {
      if (!alive) return;
      // Stuck loading: keep the session if we already have a hint/token.
      if (isAuthenticated() || getAccessToken()) {
        markSessionPresent();
        setPhase("ready");
        return;
      }
      setPhase("redirect");
      forceSignIn(pathnameRef.current);
    }, GATE_FAILSAFE_MS);

    async function resolveSession() {
      if (!getAccessToken() && !isAuthenticated()) {
        if (!alive) return;
        window.clearTimeout(failsafe);
        setPhase("redirect");
        forceSignIn(pathnameRef.current);
        return;
      }

      try {
        await withTimeout(apiClient("/auth/me", { auth: true }), SESSION_PROBE_MS);
        if (!alive) return;
        window.clearTimeout(failsafe);
        markSessionPresent();
        setPhase("ready");
      } catch (err) {
        if (!alive) return;
        window.clearTimeout(failsafe);
        if (isConfirmedUnauthorized(err)) {
          setPhase("redirect");
          forceSignIn(pathnameRef.current);
          return;
        }
        // Timeout / 5xx / offline: do not wipe a cookie session.
        if (isAuthenticated() || getAccessToken()) {
          markSessionPresent();
          setPhase("ready");
          return;
        }
        setPhase("redirect");
        forceSignIn(pathnameRef.current);
      }
    }

    void resolveSession();

    return () => {
      alive = false;
      window.clearTimeout(failsafe);
    };
  }, []);

  useEffect(() => {
    if (phase !== "ready" || passwordCheckDone.current) return;
    passwordCheckDone.current = true;
    let cancelled = false;
    void apiClient<{ user?: { must_change_password?: boolean } }>("/auth/me", { auth: true })
      .then((res) => {
        if (cancelled || !res.data?.user?.must_change_password) return;
        const next = pathnameRef.current || "/home";
        window.location.replace(`/change-password?next=${encodeURIComponent(next)}`);
      })
      .catch(() => {
        // Non-fatal — password gate can wait for a later navigation.
        passwordCheckDone.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [phase]);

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
          if (isConfirmedUnauthorized(err)) {
            forceSignIn(pathnameRef.current);
          }
        });
    }
    function onAuthChange() {
      if (!isAuthenticated()) {
        forceSignIn(pathnameRef.current);
      }
    }
    window.addEventListener("focus", onFocus);
    window.addEventListener("erp-auth-change", onAuthChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("erp-auth-change", onAuthChange);
    };
  }, [phase]);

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
