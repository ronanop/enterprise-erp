"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  loadEssAdminAppSettings,
  type EssAdminAppSettings,
} from "@/services/employee-app-admin-service";

export function EmployeeAppSettingsPage() {
  const [data, setData] = useState<EssAdminAppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await loadEssAdminAppSettings());
    } catch (err) {
      setError(formatApiError(err, "Failed to load app settings"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const version = data?.app_version;

  return (
    <div className="space-y-4">
      <PageHeader
        title="App settings"
        description="End-to-end map of Employee App features to admin controls, live flags, and version policy."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              asChild
            >
              <Link href="/employee-app/feature-flags">Edit feature flags</Link>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
              asChild
            >
              <Link href="/employee-app/notifications">Test notification</Link>
            </Button>
          </div>
        }
      />

      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-border bg-card px-3 py-3">
          <p className="text-xs text-muted-foreground">Active push tokens</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
            {loading && !data ? "…" : (data?.active_device_tokens ?? 0)}
          </p>
        </div>
        <div className="rounded-md border border-border bg-card px-3 py-3">
          <p className="text-xs text-muted-foreground">Min app version</p>
          <p className="mt-1 text-lg font-semibold text-foreground">
            {loading && !data ? "…" : version?.min_version || "—"}
          </p>
        </div>
        <div className="rounded-md border border-border bg-card px-3 py-3">
          <p className="text-xs text-muted-foreground">Latest app version</p>
          <p className="mt-1 text-lg font-semibold text-foreground">
            {loading && !data ? "…" : version?.latest_version || "—"}
          </p>
        </div>
      </div>

      <section className="overflow-x-auto rounded-md border border-border bg-card">
        <div className="border-b border-border px-3 py-2">
          <h2 className="text-sm font-semibold text-foreground">Feature map</h2>
          <p className="text-xs text-muted-foreground">
            Mobile surfaces ↔ admin control. Flag-gated areas respect Feature flags.
          </p>
        </div>
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Area</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Mobile features</th>
              <th className="px-3 py-2 font-medium">Admin</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-muted-foreground">
                  Loading…
                </td>
              </tr>
            ) : (
              (data?.feature_map ?? []).map((row) => (
                <tr key={row.area} className="border-t border-border align-top">
                  <td className="px-3 py-3">
                    <p className="font-medium text-foreground">{row.area}</p>
                    {row.flag_key ? (
                      <p className="text-xs text-muted-foreground">flag: {row.flag_key}</p>
                    ) : (
                      <p className="text-xs text-muted-foreground">always available</p>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={
                        row.enabled
                          ? "rounded-sm bg-emerald-500/10 px-1.5 py-0.5 text-xs font-medium text-emerald-700"
                          : "rounded-sm bg-amber-500/10 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                      }
                    >
                      {row.enabled ? "On" : "Off"}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <ul className="flex flex-wrap gap-1.5">
                      {row.mobile.map((item) => (
                        <li
                          key={item}
                          className="rounded-sm border border-border bg-muted/30 px-1.5 py-0.5 text-xs text-foreground"
                        >
                          {item}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-3 py-3">
                    <Link
                      href={row.admin_href}
                      className="cursor-pointer text-sm font-medium text-primary underline-offset-2 transition-colors duration-200 hover:underline"
                    >
                      {row.admin_label}
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {version ? (
        <section className="space-y-3 rounded-md border border-border bg-card p-4">
          <h2 className="text-sm font-semibold text-foreground">Version & force-update policy</h2>
          <p className="text-xs text-muted-foreground">{version.note}</p>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Package (iOS / Android)</dt>
              <dd className="font-mono text-xs text-foreground">
                {version.package_ios} / {version.package_android}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Min iOS build</dt>
              <dd className="tabular-nums text-foreground">{version.min_ios_build || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Min Android versionCode</dt>
              <dd className="tabular-nums text-foreground">
                {version.min_android_version_code || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Min web build</dt>
              <dd className="tabular-nums text-foreground">{version.min_web_build || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Force web update</dt>
              <dd className="text-foreground">{version.force_web_update ? "Yes" : "No"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Source</dt>
              <dd className="text-foreground">{version.source}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Update message</dt>
              <dd className="text-foreground">{version.message || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">iOS store URL</dt>
              <dd className="truncate text-xs text-foreground">{version.ios_store_url || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Android store URL</dt>
              <dd className="truncate text-xs text-foreground">
                {version.android_store_url || "—"}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
    </div>
  );
}
