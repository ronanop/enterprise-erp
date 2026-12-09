"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatApiError } from "@/services/api-client";
import {
  loadEssAdminDeviceTokens,
  sendEssAdminTestNotification,
  type EssAdminDeviceToken,
  type EssAdminTestNotificationResult,
} from "@/services/employee-app-admin-service";

export function EmployeeAppNotificationsPage() {
  const [tokens, setTokens] = useState<EssAdminDeviceToken[]>([]);
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("iConnect Plus test");
  const [body, setBody] = useState("Test notification from Employee App admin.");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EssAdminTestNotificationResult | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await loadEssAdminDeviceTokens({ page: 1, page_size: 100 });
      setTokens(res.items);
    } catch (err) {
      setError(formatApiError(err, "Failed to load device tokens"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const uniqueEmails = useMemo(() => {
    const set = new Set<string>();
    for (const row of tokens) {
      if (row.user_email) set.add(row.user_email);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [tokens]);

  async function sendTest() {
    setSending(true);
    setError(null);
    setResult(null);
    try {
      const res = await sendEssAdminTestNotification({
        email: email.trim() || undefined,
        title: title.trim() || undefined,
        body: body.trim() || undefined,
      });
      setResult(res);
    } catch (err) {
      setError(formatApiError(err, "Test notification failed"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Notifications"
        description="Send a test push to a signed-in employee device. Tokens register when the mobile app opens with notifications enabled."
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="cursor-pointer transition-colors duration-200"
            asChild
          >
            <Link href="/employee-app/device-tokens">View all tokens</Link>
          </Button>
        }
      />

      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="space-y-3 rounded-md border border-border bg-card p-4">
          <h2 className="text-sm font-semibold text-foreground">Send test push</h2>
          <div className="space-y-2">
            <Label htmlFor="ess-test-email">User email</Label>
            <Input
              id="ess-test-email"
              list="ess-token-emails"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="employee@company.com"
              className="transition-colors duration-200"
              autoComplete="off"
            />
            <datalist id="ess-token-emails">
              {uniqueEmails.map((addr) => (
                <option key={addr} value={addr} />
              ))}
            </datalist>
            <p className="text-xs text-muted-foreground">
              {loading
                ? "Loading registered emails…"
                : `${uniqueEmails.length} user(s) with device tokens available.`}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ess-test-title">Title</Label>
            <Input
              id="ess-test-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              className="transition-colors duration-200"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ess-test-body">Body</Label>
            <Textarea
              id="ess-test-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={500}
              rows={3}
              className="transition-colors duration-200"
            />
          </div>
          <Button
            type="button"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            disabled={sending || !email.trim()}
            onClick={() => void sendTest()}
          >
            {sending ? "Sending…" : "Send test notification"}
          </Button>
        </section>

        <section className="space-y-3 rounded-md border border-border bg-card p-4">
          <h2 className="text-sm font-semibold text-foreground">Last result</h2>
          {!result ? (
            <p className="text-sm text-muted-foreground">
              Results appear here after a send. Expo Push is used for ExponentPushToken devices;
              FCM is used when configured for other native tokens.
            </p>
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-foreground">{result.message}</p>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <dt>User</dt>
                <dd className="text-foreground">{result.user_email ?? result.user_id}</dd>
                <dt>Tokens considered</dt>
                <dd className="tabular-nums text-foreground">{result.tokens_considered}</dd>
                <dt>Tokens sent</dt>
                <dd className="tabular-nums text-foreground">{result.tokens_sent}</dd>
              </dl>
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full min-w-[420px] text-left text-xs">
                  <thead className="border-b border-border bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">Platform</th>
                      <th className="px-2 py-1.5 font-medium">Suffix</th>
                      <th className="px-2 py-1.5 font-medium">Status</th>
                      <th className="px-2 py-1.5 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.results.map((row) => (
                      <tr key={row.token_id} className="border-t border-border">
                        <td className="px-2 py-1.5">{row.platform}</td>
                        <td className="px-2 py-1.5 font-mono">…{row.token_suffix}</td>
                        <td className="px-2 py-1.5">
                          {row.ok ? "Sent" : row.skipped ? "Skipped" : "Failed"}
                          {row.provider ? ` (${row.provider})` : ""}
                        </td>
                        <td className="max-w-[220px] truncate px-2 py-1.5 text-muted-foreground">
                          {row.detail ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="overflow-x-auto rounded-md border border-border bg-card">
        <div className="border-b border-border px-3 py-2">
          <h2 className="text-sm font-semibold text-foreground">Recent device tokens</h2>
        </div>
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">User</th>
              <th className="px-3 py-2 font-medium">Platform</th>
              <th className="px-3 py-2 font-medium">Active</th>
              <th className="px-3 py-2 font-medium">Token</th>
              <th className="px-3 py-2 font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-muted-foreground">
                  Loading…
                </td>
              </tr>
            ) : tokens.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-muted-foreground">
                  No device tokens yet. Open the ESS app while signed in to register one.
                </td>
              </tr>
            ) : (
              tokens.slice(0, 25).map((row) => (
                <tr key={row.id} className="border-t border-border">
                  <td className="px-3 py-2">{row.user_email ?? "—"}</td>
                  <td className="px-3 py-2">{row.platform}</td>
                  <td className="px-3 py-2">{row.is_active ? "Yes" : "No"}</td>
                  <td className="px-3 py-2 font-mono text-xs">…{row.token_suffix}</td>
                  <td className="px-3 py-2">
                    {row.user_email ? (
                      <button
                        type="button"
                        className="cursor-pointer text-xs font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                        onClick={() => setEmail(row.user_email ?? "")}
                      >
                        Use email
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}
