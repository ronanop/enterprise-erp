"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, LogIn } from "lucide-react";

import { AuthCardShell, AuthFormError } from "@/components/auth/auth-card-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getPostLoginRedirect } from "@/config/module-logins";
import { parseAuthMe } from "@/lib/auth-user";
import { welcomeDisplayName } from "@/lib/welcome-display-name";
import { queueWelcomeSplash } from "@/lib/welcome-splash-session";
import { ApiClientError, authService } from "@/services/api-client";

function safeReturnPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  return value;
}

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = safeReturnPath(searchParams.get("next"));

  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [mfaHint, setMfaHint] = useState<string | null>(null);
  const [rememberDevice, setRememberDevice] = useState(true);
  const [resending, setResending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(searchParams.get("error"));

  async function finishSignIn() {
    let redirect = nextPath ?? "/hr";
    let userName = "there";
    let mustChange = false;
    try {
      const profile = await authService.me();
      const { user } = parseAuthMe(profile.data);
      const raw = (profile.data as { user?: { must_change_password?: boolean } } | null)?.user;
      mustChange = Boolean(raw?.must_change_password);
      if (user) {
        userName = welcomeDisplayName(user.displayName, user.email);
        if (!nextPath) redirect = getPostLoginRedirect(user.email);
      }
    } catch {
      // Session cookie is set; AuthGate re-validates on the next page.
    }
    if (mustChange) {
      router.replace(`/change-password?next=${encodeURIComponent(redirect)}`);
      return;
    }
    queueWelcomeSplash(userName);
    router.replace(redirect);
    router.refresh();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (mfaRequired) {
        if (!mfaChallengeToken) {
          setError("Sign-in code expired. Sign in again.");
          setMfaRequired(false);
          setOtp("");
          return;
        }
        await authService.verifyMfa(
          userId.trim(),
          otp.trim(),
          mfaChallengeToken,
          rememberDevice,
        );
        setMfaChallengeToken(null);
        await finishSignIn();
        return;
      }
      const res = await authService.login(userId.trim(), password);
      if (res.data?.mfa_required) {
        setMfaRequired(true);
        setMfaChallengeToken(res.data.mfa_challenge_token ?? null);
        setMfaHint(res.data.mfa_destination_hint ?? null);
        setOtp("");
        return;
      }
      await finishSignIn();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.status === 0
            ? "Cannot reach the server. Check your connection and try again."
            : err.status === 429
              ? err.message || "Too many attempts. Try again shortly."
              : mfaRequired
                ? err.message || "Invalid or expired code. Try again."
                : err.message || "Invalid email, employee code, or password"
          : "Sign-in failed. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function onResendCode() {
    if (!mfaChallengeToken || resending || submitting) return;
    setError(null);
    setResending(true);
    try {
      const res = await authService.resendMfa(userId.trim(), mfaChallengeToken);
      if (res.data?.mfa_challenge_token) {
        setMfaChallengeToken(res.data.mfa_challenge_token);
      }
      if (res.data?.mfa_destination_hint) {
        setMfaHint(res.data.mfa_destination_hint);
      }
      setOtp("");
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message || "Could not resend the code."
          : "Could not resend the code.",
      );
    } finally {
      setResending(false);
    }
  }

  return (
    <AuthCardShell
      description={
        mfaRequired
          ? mfaHint
            ? `Enter the 6-digit code we sent to ${mfaHint}.`
            : "Enter the 6-digit code we sent to your email."
          : "Sign in with your work email ID or employee code."
      }
    >
      <form className="space-y-5" onSubmit={(e) => void onSubmit(e)} noValidate>
        <AuthFormError message={error} />

        <div className="space-y-1.5">
          <Label htmlFor="login-user-id" className="text-sm font-medium">
            Email ID or Employee Code
          </Label>
          <Input
            id="login-user-id"
            name="username"
            autoComplete="username"
            autoFocus={!mfaRequired}
            required
            value={userId}
            disabled={mfaRequired || submitting}
            onChange={(e) => setUserId(e.target.value)}
            placeholder="Email ID or Employee Code"
            className="h-11 transition-colors duration-200"
          />
        </div>

        {mfaRequired ? (
          <div className="space-y-1.5">
            <Label htmlFor="login-otp" className="text-sm font-medium">
              Email verification code
            </Label>
            <Input
              id="login-otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={6}
              required
              value={otp}
              disabled={submitting}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              placeholder="6-digit code"
              className="h-11 tracking-[0.3em] transition-colors duration-200"
            />
            <label className="flex cursor-pointer items-start gap-2 pt-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                className="mt-0.5 size-3.5 cursor-pointer accent-primary"
                checked={rememberDevice}
                disabled={submitting}
                onChange={(e) => setRememberDevice(e.target.checked)}
              />
              <span>Remember this device for 3 days (skip email code on next sign-in)</span>
            </label>
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                className="cursor-pointer text-xs text-muted-foreground transition-colors duration-200 hover:text-foreground"
                disabled={submitting}
                onClick={() => {
                  setMfaRequired(false);
                  setMfaChallengeToken(null);
                  setMfaHint(null);
                  setOtp("");
                  setError(null);
                }}
              >
                Back to password
              </button>
              <button
                type="button"
                className="cursor-pointer text-xs font-medium text-primary transition-colors duration-200 hover:underline disabled:opacity-50"
                disabled={resending || submitting}
                onClick={() => void onResendCode()}
              >
                {resending ? "Sending…" : "Resend code"}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="login-password" className="text-sm font-medium">
                Password
              </Label>
              <Link
                href={
                  userId.trim()
                    ? `/forgot-password?user=${encodeURIComponent(userId.trim())}`
                    : "/forgot-password"
                }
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
                value={password}
                disabled={submitting}
                onChange={(e) => setPassword(e.target.value)}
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
          className="mt-1 h-11 w-full cursor-pointer gap-2 font-medium transition-colors duration-200"
          disabled={submitting || !userId.trim() || (mfaRequired ? otp.length !== 6 : !password)}
        >
          <LogIn className="size-4" />
          {submitting ? "Signing in…" : mfaRequired ? "Verify code" : "Sign in"}
        </Button>
      </form>
    </AuthCardShell>
  );
}
