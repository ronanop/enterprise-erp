"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Bell,
  CalendarDays,
  Flag,
  KeyRound,
  MessageSquare,
  RefreshCw,
  ScanFace,
  Settings2,
  Smartphone,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { isAuthenticated } from "@/lib/auth";
import { formatApiError } from "@/services/api-client";
import {
  loadEssAdminDashboard,
  type EssAdminDashboard,
} from "@/services/employee-app-admin-service";

const LINKS = [
  { href: "/employee-app/app-settings", label: "App settings map", icon: Settings2 },
  { href: "/employee-app/attendance", label: "Attendance & Leave", icon: CalendarDays },
  { href: "/employee-app/feed", label: "Feed moderation", icon: MessageSquare },
  { href: "/employee-app/feature-flags", label: "Feature flags", icon: Flag },
  { href: "/employee-app/face-settings", label: "Face settings", icon: ScanFace },
  { href: "/employee-app/notifications", label: "Notifications / test push", icon: Bell },
  { href: "/employee-app/device-tokens", label: "Device tokens", icon: Smartphone },
  { href: "/employee-app/integration", label: "Integration key", icon: KeyRound },
] as const;

export function EmployeeAppDashboard() {
  const [data, setData] = useState<EssAdminDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const authenticated = typeof window !== "undefined" ? isAuthenticated() : false;

  const load = useCallback(async () => {
    if (!authenticated) {
      setLoading(false);
      setError("Sign in to view Employee App admin.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setData(await loadEssAdminDashboard());
    } catch (err) {
      setError(formatApiError(err, "Failed to load dashboard"));
    } finally {
      setLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    void load();
  }, [load]);

  const kpis = [
    { label: "Punches today", value: data?.punches_today ?? 0 },
    { label: "Open leave", value: data?.open_leave_requests ?? 0 },
    { label: "Open WFH", value: data?.open_wfh_requests ?? 0 },
    { label: "Corrections", value: data?.open_attendance_corrections ?? 0 },
    { label: "Feed posts", value: data?.published_feed_posts ?? 0 },
    { label: "Stories", value: data?.active_stories ?? 0 },
    { label: "Device tokens", value: data?.active_device_tokens ?? 0 },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Employee App"
        description="Administer the mobile ESS backend and HRMS pull APIs."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="cursor-pointer transition-colors duration-200"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={`mr-1.5 size-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        }
      />

      {error ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-md border border-border bg-card px-3 py-3 shadow-sm"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {kpi.label}
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
              {loading && !data ? "—" : kpi.value}
            </p>
          </div>
        ))}
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {LINKS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-card px-3 py-3 text-sm font-medium text-foreground shadow-sm transition-colors duration-200 hover:bg-muted/60"
          >
            <Icon className="size-4 text-muted-foreground" />
            {label}
          </Link>
        ))}
      </div>
    </div>
  );
}
