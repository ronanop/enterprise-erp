"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Clock3, RotateCcw, Save, Shield } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { WorkspacePage, WorkspaceSection } from "@/components/shared/workspace-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { cn } from "@/lib/utils";
import {
  listApprovalSla,
  resetApprovalSla,
  saveApprovalSla,
  type ApprovalSlaItem,
} from "@/services/approval-sla-service";
import { formatApiError } from "@/services/api-client";

const MODULE_ORDER = ["crm", "procurement", "hr", "projects"] as const;

function NumField({
  id,
  label,
  value,
  onChange,
  max,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
  max: number;
}) {
  return (
    <div className="min-w-[4.5rem]">
      <Label htmlFor={id} className="text-[11px] text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={0}
        max={max}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => {
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : 0);
        }}
        className="mt-1 h-8 cursor-pointer tabular-nums transition-colors duration-200"
      />
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-3.5 cursor-pointer rounded border-border accent-primary"
      />
      <span>{label}</span>
    </label>
  );
}

export function ApprovalSettingsPage() {
  const { user, loading: authLoading } = useAuthUser();
  const allowed = isErpAdmin(user?.userType);

  const [rows, setRows] = useState<ApprovalSlaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await listApprovalSla());
      setDirty(false);
    } catch (err) {
      setError(formatApiError(err, "Failed to load Approval Settings"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!allowed) return;
    void load();
  }, [allowed, load]);

  const grouped = useMemo(() => {
    const map = new Map<string, ApprovalSlaItem[]>();
    for (const row of rows) {
      const list = map.get(row.module) ?? [];
      list.push(row);
      map.set(row.module, list);
    }
    return MODULE_ORDER.filter((key) => map.has(key)).map((key) => ({
      key,
      label: map.get(key)?.[0]?.module_label ?? key,
      items: map.get(key) ?? [],
    }));
  }, [rows]);

  function patch(key: string, partial: Partial<ApprovalSlaItem>) {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...partial } : row)));
    setDirty(true);
    setNotice(null);
  }

  async function onSave() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await saveApprovalSla(
        rows.map((row) => ({
          key: row.key,
          enabled: row.enabled,
          due_days: row.due_days,
          due_hours: row.due_hours,
          due_minutes: row.due_minutes,
          response_hours: row.has_response_sla ? row.response_hours : null,
          response_minutes: row.has_response_sla ? row.response_minutes : null,
          alert_email: row.alert_email,
          alert_in_app: row.alert_in_app,
        })),
      );
      setRows(saved);
      setDirty(false);
      setNotice("Approval Settings saved. New My Jobs tasks use these windows.");
    } catch (err) {
      setError(formatApiError(err, "Failed to save Approval Settings"));
    } finally {
      setSaving(false);
    }
  }

  async function onReset() {
    if (!window.confirm("Reset all approval SLAs to product defaults?")) return;
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      setRows(await resetApprovalSla());
      setDirty(false);
      setNotice("Approval Settings reset to defaults.");
    } catch (err) {
      setError(formatApiError(err, "Failed to reset Approval Settings"));
    } finally {
      setResetting(false);
    }
  }

  if (authLoading) {
    return (
      <WorkspacePage>
        <PageHeader title="Approval Settings" description="Loading…" />
      </WorkspacePage>
    );
  }

  if (!allowed) {
    return (
      <WorkspacePage>
        <PageHeader
          title="Approval Settings"
          description="Platform and tenant administrators only."
        />
        <WorkspaceSection title="Access restricted" icon={Shield}>
          <Button asChild className="cursor-pointer transition-colors duration-200">
            <Link href="/admin">Back to Admin panel</Link>
          </Button>
        </WorkspaceSection>
      </WorkspacePage>
    );
  }

  return (
    <WorkspacePage>
      <PageHeader
        title="Approval Settings"
        description="Set how long each approval type may take. Past the window = time breach (in-app alert + email)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              asChild
              variant="outline"
              className="cursor-pointer transition-colors duration-200"
            >
              <Link href="/admin">
                <ArrowLeft className="size-3.5" aria-hidden />
                Admin panel
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={resetting || loading || saving}
              onClick={() => void onReset()}
              className="cursor-pointer transition-colors duration-200"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              Reset defaults
            </Button>
            <Button
              type="button"
              disabled={!dirty || saving || loading}
              onClick={() => void onSave()}
              className="cursor-pointer transition-colors duration-200"
            >
              <Save className="size-3.5" aria-hidden />
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        }
      />

      {error ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      ) : null}

      <WorkspaceSection
        title="SLA windows"
        subtitle="Days + hours + minutes from task creation. Attachment types also have a short response window."
        icon={Clock3}
      >
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading approval types…</p>
        ) : (
          <div className="space-y-6">
            {grouped.map((group) => (
              <div key={group.key} className="space-y-2">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {group.label}
                </h3>
                <div className="overflow-x-auto rounded-xl border border-border/70">
                  <table className="w-full min-w-[720px] border-collapse text-left text-[13px]">
                    <thead className="bg-muted/60 text-xs tracking-wide text-muted-foreground uppercase">
                      <tr>
                        <th className="px-3 py-2 font-medium">Approval type</th>
                        <th className="px-3 py-2 font-medium">Due in</th>
                        <th className="px-3 py-2 font-medium">Response</th>
                        <th className="px-3 py-2 font-medium">Alerts</th>
                        <th className="px-3 py-2 font-medium">On</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.items.map((row) => (
                        <tr
                          key={row.key}
                          className={cn(
                            "border-t border-border/60 align-top transition-colors duration-200",
                            !row.enabled && "bg-muted/30 opacity-70",
                          )}
                        >
                          <td className="px-3 py-2.5">
                            <div className="font-medium text-foreground">{row.label}</div>
                            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                              {row.description}
                            </p>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap gap-2">
                              <NumField
                                id={`${row.key}-days`}
                                label="Days"
                                value={row.due_days}
                                max={365}
                                onChange={(n) => patch(row.key, { due_days: n })}
                              />
                              <NumField
                                id={`${row.key}-hours`}
                                label="Hours"
                                value={row.due_hours}
                                max={168}
                                onChange={(n) => patch(row.key, { due_hours: n })}
                              />
                              <NumField
                                id={`${row.key}-mins`}
                                label="Mins"
                                value={row.due_minutes}
                                max={59}
                                onChange={(n) => patch(row.key, { due_minutes: n })}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            {row.has_response_sla ? (
                              <div className="flex flex-wrap gap-2">
                                <NumField
                                  id={`${row.key}-rh`}
                                  label="Hours"
                                  value={row.response_hours ?? 0}
                                  max={168}
                                  onChange={(n) => patch(row.key, { response_hours: n })}
                                />
                                <NumField
                                  id={`${row.key}-rm`}
                                  label="Mins"
                                  value={row.response_minutes ?? 0}
                                  max={59}
                                  onChange={(n) => patch(row.key, { response_minutes: n })}
                                />
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-col gap-1.5">
                              <Toggle
                                checked={row.alert_in_app}
                                onChange={(v) => patch(row.key, { alert_in_app: v })}
                                label="In-app"
                              />
                              <Toggle
                                checked={row.alert_email}
                                onChange={(v) => patch(row.key, { alert_email: v })}
                                label="Email"
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Toggle
                              checked={row.enabled}
                              onChange={(v) => patch(row.key, { enabled: v })}
                              label={row.enabled ? "Enabled" : "Off"}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </WorkspaceSection>
    </WorkspacePage>
  );
}
