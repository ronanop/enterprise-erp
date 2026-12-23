"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Eye, EyeOff, LogIn } from "lucide-react";

import { AuthCardShell, AuthFormError } from "@/components/auth/auth-card-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { erpModules } from "@/config/modules";
import { getPostLoginRedirect } from "@/config/module-logins";
import { parseAuthMe } from "@/lib/auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { welcomeDisplayName } from "@/lib/welcome-display-name";
import { queueWelcomeSplash } from "@/lib/welcome-splash-session";
import { ApiClientError, apiClient, authService } from "@/services/api-client";

/** Non-admins land on their first assigned module (e.g. Incident Tickets only). */
function redirectForAssignedModules(moduleKeys: string[], adminModuleKeys: string[]): string | null {
  const assigned = [...new Set([...adminModuleKeys, ...moduleKeys])];
  if (assigned.length === 0) return null;
  // Prefer Incident Tickets when that is the only ops module granted.
  const preferred =
    assigned.find((key) => key === "incident-tickets") ??
    assigned.find((key) => key !== "service") ??
    assigned[0];
  return erpModules.find((m) => m.key === preferred)?.href ?? null;
}

function safeReturnPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  return value;
}

/** Admin panel / admin-login must not be a destination from employee sign-in. */
function isAdminDestination(path: string | null | undefined): boolean {
  if (!path) return false;
  return (
    path === "/admin" ||
    path.startsWith("/admin/") ||
    path === "/admin-login" ||
    path.startsWith("/admin-login")
  );
}

function employeeReturnPath(value: string | null): string | null {
  const path = safeReturnPath(value);
  if (!path || isAdminDestination(path)) return null;
  return path;
}

export default function LoginPage() {
  const searchParams = useSearchParams();
  const nextPath = employeeReturnPath(searchParams.get("next"));

  // Keep userId lightly synced for forgot-password link only. Username/password
  // stay mostly uncontrolled so browser autofill is not wiped by React state.
  const [userId, setUserId] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(searchParams.get("error"));

  useEffect(() => {
    // Break stale AuthGate / PWA cache loops that keep showing Loading….
    try {
      window.sessionStorage.removeItem("erp.auth.gate.startedAt");
    } catch {
      /* ignore */
    }
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) void reg.unregister();
    });
  }, []);

  async function finishSignIn() {
    let redirect = nextPath ?? "/home";
    let userName = "there";
    let mustChange = false;
    try {
      const profile = await authService.me();
      const parsed = parseAuthMe(profile.data);
      const { user } = parsed;
      const raw = (profile.data as { user?: { must_change_password?: boolean } } | null)?.user;
      mustChange = Boolean(raw?.must_change_password);
      if (user) {
        userName = welcomeDisplayName(user.displayName, user.email);
        if (!nextPath) {
          if (!isErpAdmin(user.userType)) {
            redirect =
              redirectForAssignedModules(parsed.moduleKeys, parsed.adminModuleKeys) ??
              (user.email ? getPostLoginRedirect(user.email) : "/home");
          } else {
            // Employee sign-in always opens the workspace. Admin panel is /admin-login.
            redirect = "/home";
          }
        }
      }
      if (isAdminDestination(redirect)) {
        redirect = "/home";
      }
    } catch {
      // Session cookie is set; AuthGate re-validates on the next page.
    }
    if (mustChange) {
      window.location.assign(`/change-password?next=${encodeURIComponent(redirect)}`);
      return;
    }
    queueWelcomeSplash(userName);
    // Hard navigation avoids AuthGate soft-router stalls after sign-in.
    window.location.assign(redirect);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    // Prefer live DOM values — browser autofill often fills inputs without firing React onChange,
    // which left the Sign-in button stuck disabled when it keyed off React state.
    const form = event.currentTarget;
    const data = new FormData(form);
    const idValue = String(
      data.get("employee_id") ?? data.get("username") ?? "",
    ).trim();
    const passwordValue = String(data.get("password") ?? "");
    const otpValue = String(data.get("otp") ?? otp).trim();
    if (!idValue) {
      setError("Enter your email ID or employee code.");
      return;
    }
    if (mfaRequired) {
      if (otpValue.length !== 6) {
        setError("Enter the 6-digit authenticator code.");
        return;
      }
    } else if (!passwordValue) {
      setError("Enter your password.");
      return;
    }
    setUserId(idValue);
    setOtp(otpValue);
    setError(null);
    setSubmitting(true);
    try {
      if (mfaRequired) {
        await apiClient("/auth/mfa/verify", {
          method: "POST",
          auth: false,
          body: {
            email: idValue,
            user_id: idValue,
            otp: otpValue,
          },
        });
        await finishSignIn();
        return;
      }
      const res = await authService.login(idValue, passwordValue);
      if (res.data?.mfa_required) {
        setMfaRequired(true);
        return;
      }
      await finishSignIn();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.status === 0
            ? "Cannot reach the server. Check your connection and try again."
            : err.message || "Invalid email, employee code, or password"
          : "Sign-in failed. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthCardShell
      description="Sign in with your work email ID or employee code."
      footer={
        <Link
          href="/admin-login"
          className="cursor-pointer font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Admin sign-in
        </Link>
      }
    >
      <form
        id="erp-employee-login-form"
        method="post"
        action="/login"
        className="space-y-5"
        onSubmit={(e) => void onSubmit(e)}
        noValidate
      >
        <AuthFormError message={error} />

        <div className="space-y-1.5">
          <Label htmlFor="login-user-id" className="text-sm font-medium">
            Email ID or Employee Code
          </Label>
          <Input
            id="login-user-id"
            name="employee_id"
            autoComplete="username"
            autoFocus
            required
            defaultValue=""
            disabled={mfaRequired || submitting}
            onInput={(e) => setUserId((e.target as HTMLInputElement).value)}
            placeholder="Email ID or Employee Code"
            className="h-11 transition-colors duration-200"
          />
        </div>

        {mfaRequired ? (
          <div className="space-y-1.5">
            <Label htmlFor="login-otp" className="text-sm font-medium">
              Authenticator code
            </Label>
            <Input
              id="login-otp"
              name="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={otp}
              disabled={submitting}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              placeholder="6-digit code"
              className="h-11 tracking-[0.3em] transition-colors duration-200"
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="login-password" className="mb-0 text-sm font-medium">
                Password
              </Label>
              <Link
                href={userId.trim() ? `/forgot-password?user=${encodeURIComponent(userId.trim())}` : "/forgot-password"}
                className="cursor-pointer text-xs font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <Input
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                defaultValue=""
                disabled={submitting}
                className="h-11 pr-11 transition-colors duration-200"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 flex w-11 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground transition-colors duration-200 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>
        )}

        <Button
          type="submit"
          className="mt-1 h-11 w-full cursor-pointer gap-2 font-medium transition-colors duration-200 disabled:pointer-events-auto"
          disabled={submitting}
        >
          <LogIn className="size-4" />
          {submitting ? "Signing in…" : mfaRequired ? "Verify" : "Sign in"}
        </Button>
      </form>
    </AuthCardShell>
  );
}
