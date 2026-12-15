"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  loadAssetIntegrationSettings,
  rotateAssetIntegrationKey,
  testAssetIntegration,
  type AssetIntegrationSettings,
  type AssetIntegrationTest,
} from "@/services/asset-integration-service";
import { getApiUrl, resolveApiUrl } from "@/utils/env";

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="cursor-pointer transition-colors duration-200"
      onClick={() => {
        void copyText(value).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        });
      }}
    >
      {copied ? <Check className="mr-1.5 size-3.5" /> : <Copy className="mr-1.5 size-3.5" />}
      {copied ? "Copied" : label}
    </Button>
  );
}

export function AssetIntegrationPage() {
  const [data, setData] = useState<AssetIntegrationSettings | null>(null);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [apiBase, setApiBase] = useState("");
  const [ttlDays, setTtlDays] = useState(90);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AssetIntegrationTest | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const base = await resolveApiUrl();
      setApiBase(base || getApiUrl());
      const settings = await loadAssetIntegrationSettings();
      setData(settings);
      if (settings.ttl_days && settings.allowed_ttl_days.includes(settings.ttl_days)) {
        setTtlDays(settings.ttl_days);
      }
    } catch (err) {
      setError(formatApiError(err, "Failed to load integration settings"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const integrationBase = useMemo(() => {
    const path = data?.base_path || "/api/v1/assets/integration";
    const root = (apiBase || "").replace(/\/+$/, "").replace(/\/api\/v1$/i, "");
    if (!root) return path.startsWith("http") ? path : "";
    return `${root}${path.startsWith("/") ? path : `/${path}`}`;
  }, [apiBase, data?.base_path]);

  const sampleCurl = useMemo(() => {
    if (!integrationBase || !data) return "";
    const key = freshKey || "<ASSET_INTEGRATION_KEY>";
    return [
      `curl -sS \\`,
      `  -H "X-Asset-Integration-Key: ${key}" \\`,
      `  -H "X-Tenant-Id: ${data.tenant_id}" \\`,
      `  "${integrationBase}/assigned-it-assets?page=1&page_size=100"`,
    ].join("\n");
  }, [data, freshKey, integrationBase]);

  async function onRotate() {
    setRotating(true);
    setError(null);
    setNotice(null);
    setTestResult(null);
    try {
      const next = await rotateAssetIntegrationKey(ttlDays);
      setData(next);
      setFreshKey(next.api_key || null);
      setNotice(next.message || "API key created. Store it now — it is shown only once.");
    } catch (err) {
      setError(formatApiError(err, "Failed to rotate API key"));
    } finally {
      setRotating(false);
    }
  }

  async function onTest() {
    setTesting(true);
    setError(null);
    try {
      setTestResult(await testAssetIntegration());
      setNotice("Connection test passed.");
    } catch (err) {
      setTestResult(null);
      setError(formatApiError(err, "Integration test failed"));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="HRMS Integration"
        description="API key with TTL for HRMS to pull assigned IT assets (name, serial, employee code, configuration)."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer gap-2 transition-colors duration-200"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            Refresh
          </Button>
        }
      />

      {error ? (
        <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-950" role="status">
          {notice}
        </p>
      ) : null}

      <section className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <KeyRound className="size-4 text-primary" aria-hidden />
          API key
        </div>
        <dl className="grid gap-3 sm:grid-cols-2 text-sm">
          <div>
            <dt className="text-muted-foreground">Status</dt>
            <dd className="font-medium">
              {loading
                ? "…"
                : data?.has_api_key
                  ? data.expired
                    ? "Expired — rotate a new key"
                    : "Active"
                  : "Not created"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Masked key</dt>
            <dd className="font-mono text-xs">{data?.api_key_masked || "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Expires</dt>
            <dd className="font-medium">
              {data?.expires_at ? new Date(data.expires_at).toLocaleString() : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">TTL</dt>
            <dd className="font-medium">{data?.ttl_days ? `${data.ttl_days} days` : "—"}</dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-muted-foreground">New key TTL (days)</span>
            <select
              className="h-9 rounded-md border border-input bg-background px-2 text-sm cursor-pointer"
              value={ttlDays}
              onChange={(e) => setTtlDays(Number(e.target.value))}
            >
              {(data?.allowed_ttl_days || [7, 30, 90, 180, 365]).map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            className="cursor-pointer gap-2 transition-colors duration-200"
            onClick={() => void onRotate()}
            disabled={rotating || loading}
          >
            {rotating ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
            {data?.has_api_key ? "Rotate key" : "Create key"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="cursor-pointer gap-2 transition-colors duration-200"
            onClick={() => void onTest()}
            disabled={testing || loading || !data?.has_api_key}
          >
            {testing ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
            Test connection
          </Button>
        </div>

        {freshKey ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
            <p className="text-sm font-medium text-amber-950">New API key (copy now)</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="break-all text-xs text-amber-950">{freshKey}</code>
              <CopyButton value={freshKey} label="Copy key" />
            </div>
          </div>
        ) : null}

        {testResult ? (
          <p className="text-sm text-muted-foreground">
            Test OK — sample assigned IT assets total: {testResult.sample_total}
          </p>
        ) : null}
      </section>

      <section className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <PlugZap className="size-4 text-primary" aria-hidden />
          Endpoint
        </div>
        <p className="text-sm text-muted-foreground">
          Base: <span className="font-mono text-foreground">{integrationBase || "—"}</span>
          {integrationBase ? <span className="ml-2 inline-block"><CopyButton value={integrationBase} /></span> : null}
        </p>
        <p className="text-sm">
          <span className="font-medium">GET</span>{" "}
          <code className="text-xs">/assigned-it-assets</code>
          {" — "}
          returns <code className="text-xs">asset_name</code>,{" "}
          <code className="text-xs">serial_number</code>,{" "}
          <code className="text-xs">employee_code</code>,{" "}
          <code className="text-xs">configuration</code>
        </p>
        {sampleCurl ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Example curl</span>
              <CopyButton value={sampleCurl} label="Copy curl" />
            </div>
            <pre className="overflow-x-auto rounded-lg bg-muted/60 p-3 text-xs leading-relaxed">
              {sampleCurl}
            </pre>
          </div>
        ) : null}
        {data?.notes?.length ? (
          <ul className="list-disc pl-5 text-sm text-muted-foreground space-y-1">
            {data.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
