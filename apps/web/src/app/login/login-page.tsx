"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { AppLogo } from "@/components/brand/app-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authService } from "@/services/api-client";
import { env } from "@/utils/env";

function MicrosoftIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 21 21" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [microsoftEnabled, setMicrosoftEnabled] = useState<boolean | null>(null);
  const [email, setEmail] = useState(env.demoEmail);
  const [password, setPassword] = useState(env.demoPassword);
  const [submitting, setSubmitting] = useState(false);

  const returnTo = searchParams.get("next")?.startsWith("/")
    ? searchParams.get("next")!
    : "/home";

  useEffect(() => {
    const oauthError = searchParams.get("error");
    if (oauthError) {
      setError(oauthError);
    }
  }, [searchParams]);

  const loadMicrosoftConfig = () => {
    setMicrosoftEnabled(null);
    void authService
      .microsoftConfig()
      .then((res) => {
        setMicrosoftEnabled(Boolean(res.data?.enabled));
        if (!searchParams.get("error")) setError(null);
      })
      .catch((err) => {
        setMicrosoftEnabled(null);
        setError(
          err instanceof Error
            ? err.message
            : "Cannot reach the API to check Microsoft sign-in.",
        );
      });
  };

  useEffect(() => {
    loadMicrosoftConfig();
  }, []);

  async function handlePasswordLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await authService.login(email.trim(), password);
      router.replace(returnTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_oklch(0.92_0.03_200)_0%,_oklch(0.985_0.004_220)_55%,_oklch(0.97_0.01_240)_100%)]"
      />

      <div className="relative w-full max-w-md animate-in fade-in-0 zoom-in-95 duration-300">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex justify-center">
            <AppLogo size={48} priority className="rounded-2xl shadow-md" />
          </div>
          <h1 className="text-2xl font-medium tracking-tight">{env.appName}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Sign in with email and password, or your organization Microsoft account.
          </p>
        </div>

        <div className="rounded-2xl border border-border/80 bg-card/95 p-6 shadow-lg backdrop-blur-sm">
          {error ? (
            <div className="mb-4 space-y-2">
              <p className="text-sm text-destructive">{error}</p>
              {searchParams.get("error") ? (
                <p className="text-xs text-muted-foreground">
                  Microsoft SSO needs a valid Entra app registration in tenant Cache Digitech. Use
                  email sign-in below for local access, or ask an admin to register the app and
                  update <code className="rounded bg-muted px-1">MICROSOFT_CLIENT_ID</code>.
                </p>
              ) : null}
            </div>
          ) : null}

          <form className="space-y-4" onSubmit={handlePasswordLogin}>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-10 cursor-text transition-colors duration-200"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 cursor-text transition-colors duration-200"
              />
            </div>
            <Button
              type="submit"
              className="h-11 w-full cursor-pointer font-medium transition-colors duration-200"
              disabled={submitting}
            >
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
          </form>

          <div className="relative my-5">
            <div className="absolute inset-0 flex items-center" aria-hidden>
              <div className="w-full border-t border-border/80" />
            </div>
            <div className="relative flex justify-center text-xs uppercase tracking-wide">
              <span className="bg-card px-2 text-muted-foreground">or</span>
            </div>
          </div>

          {microsoftEnabled === false ? (
            <p className="text-sm text-muted-foreground">
              Microsoft sign-in is not configured. Ask an administrator to set{" "}
              <code className="rounded bg-muted px-1 text-xs">MICROSOFT_CLIENT_ID</code> and related
              SSO settings on the API.
            </p>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full cursor-pointer gap-2 font-medium transition-colors duration-200"
              disabled={microsoftEnabled !== true}
              onClick={() => {
                window.location.href = authService.microsoftLoginUrl(returnTo);
              }}
            >
              <MicrosoftIcon className="size-4" />
              {microsoftEnabled === null && !error
                ? "Checking Microsoft…"
                : "Sign in with Microsoft"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
