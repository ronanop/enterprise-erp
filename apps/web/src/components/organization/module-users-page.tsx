"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles, UserPlus, Users } from "lucide-react";

import { UserAvatar } from "@/components/layout/user-avatar";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CrmDefaultTaskOwnersPanel } from "@/components/crm/crm-default-task-owners-panel";
import { CrmTeamGroupsPanel } from "@/components/crm/crm-team-groups-panel";
import { ProcurementApproversPanel } from "@/components/procurement/procurement-approvers-panel";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canManageModuleUsers, isErpAdmin, moduleTitle } from "@/lib/module-access";
import { formatApiError } from "@/services/api-client";
import { grantModuleAccess, type ModuleAccessRole } from "@/services/foundation-users-service";
import {
  addModuleMember,
  listAssignableModuleUsers,
  listModuleMembers,
  removeModuleMember,
  seedModuleDemoUsers,
  updateModuleMemberRole,
  updateModuleMemberServiceRole,
  type MarketingTeamRole,
  type ModuleDemoSeedResult,
  type ModuleUserOption,
  type ModuleUserRecord,
  type ServiceJobRole,
} from "@/services/module-users-service";

type Props = {
  moduleKey: string;
};

const SERVICE_JOB_ROLE_OPTIONS: { value: ServiceJobRole; label: string }[] = [
  { value: "service_engineer", label: "Service Engineer" },
  { value: "field_engineer", label: "Field Engineer" },
];

const MARKETING_TEAM_ROLE_OPTIONS: { value: MarketingTeamRole; label: string }[] = [
  { value: "marketing_head", label: "Marketing head" },
  { value: "marketing_associate", label: "Marketing associate" },
  { value: "video_editor", label: "Video editor" },
  { value: "graphic_designer", label: "Graphic designer" },
  { value: "content_creator", label: "Content creator" },
  { value: "approval_head", label: "Approval head" },
  { value: "supporting_member", label: "Supporting member" },
];

function normalizeMarketingRole(role: string | undefined | null): MarketingTeamRole {
  const known = MARKETING_TEAM_ROLE_OPTIONS.some((o) => o.value === role);
  if (known) return role as MarketingTeamRole;
  return "supporting_member";
}

const selectClassName =
  "h-9 min-w-[180px] cursor-pointer rounded-lg border border-input bg-background px-2.5 text-sm outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60";

export function ModuleUsersPage({ moduleKey }: Props) {
  const router = useRouter();
  const { user, adminModuleKeys, loading: authLoading } = useAuthUser();
  const allowed = canManageModuleUsers(moduleKey, adminModuleKeys, user?.userType);
  const title = moduleTitle(moduleKey);
  const isService = moduleKey === "service";
  const isMarketing = moduleKey === "marketing";
  const canAssignAdmin = isErpAdmin(user?.userType);

  const [members, setMembers] = useState<ModuleUserRecord[]>([]);
  const [options, setOptions] = useState<ModuleUserOption[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selectedAccess, setSelectedAccess] = useState<ModuleAccessRole>("member");
  const assigningAdmin = selectedAccess === "admin";
  const [selectedJobRole, setSelectedJobRole] = useState<ServiceJobRole>("service_engineer");
  const [selectedMarketingRole, setSelectedMarketingRole] =
    useState<MarketingTeamRole>("marketing_associate");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seedNotice, setSeedNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [memberRows, assignable] = await Promise.all([
        listModuleMembers(moduleKey),
        listAssignableModuleUsers(moduleKey),
      ]);
      setMembers(memberRows);
      setOptions(assignable);
      setSelectedId("");
      setSelectedAccess("member");
      setSelectedJobRole("service_engineer");
      setSelectedMarketingRole("marketing_associate");
    } catch (err) {
      setMembers([]);
      setOptions([]);
      setError(formatApiError(err, "Failed to load module users"));
    } finally {
      setLoading(false);
    }
  }, [moduleKey]);

  useEffect(() => {
    if (authLoading) return;
    if (!allowed) {
      router.replace(`/${moduleKey}`);
      return;
    }
    void load();
  }, [allowed, authLoading, load, moduleKey, router]);

  async function assignSelected() {
    if (!selectedId) return;
    setSaving(true);
    setError(null);
    try {
      if (assigningAdmin) {
        await grantModuleAccess(selectedId, moduleKey, "admin");
      } else {
        await addModuleMember(
          moduleKey,
          selectedId,
          isService ? selectedJobRole : undefined,
          isMarketing ? selectedMarketingRole : undefined,
        );
      }
      await load();
    } catch (err) {
      setError(formatApiError(err, "Could not assign user"));
    } finally {
      setSaving(false);
    }
  }

  async function changeServiceRole(userId: string, nextRole: ServiceJobRole) {
    setUpdatingUserId(userId);
    setError(null);
    try {
      const updated = await updateModuleMemberServiceRole(moduleKey, userId, nextRole);
      setMembers((prev) =>
        prev.map((row) => (row.user_id === userId ? { ...row, ...updated } : row)),
      );
    } catch (err) {
      setError(formatApiError(err, "Could not update role"));
      await load();
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function changeMarketingRole(userId: string, nextRole: MarketingTeamRole) {
    setUpdatingUserId(userId);
    setError(null);
    try {
      const updated = await updateModuleMemberRole(moduleKey, userId, nextRole);
      setMembers((prev) =>
        prev.map((row) => (row.user_id === userId ? { ...row, ...updated } : row)),
      );
    } catch (err) {
      setError(formatApiError(err, "Could not update role"));
      await load();
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function removeUser(userId: string) {
    setSaving(true);
    setError(null);
    try {
      await removeModuleMember(moduleKey, userId);
      await load();
    } catch (err) {
      setError(formatApiError(err, "Could not remove user"));
    } finally {
      setSaving(false);
    }
  }

  async function seedDemoUsers() {
    setSeeding(true);
    setError(null);
    setSeedNotice(null);
    try {
      const result: ModuleDemoSeedResult = await seedModuleDemoUsers(moduleKey);
      await load();
      const sample = result.accounts
        .slice(0, 3)
        .map((a) => a.email)
        .join(", ");
      setSeedNotice(
        `Seeded ${result.created} new / refreshed ${result.updated} demo users. Password: ${result.password}. Examples: ${sample}`,
      );
    } catch (err) {
      setError(formatApiError(err, "Could not seed demo users"));
    } finally {
      setSeeding(false);
    }
  }

  if (authLoading || !allowed) {
    return (
      <div className="space-y-3">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-40 animate-pulse rounded-xl bg-muted/60" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={isService ? "Service team" : "Users"}
        description={
          isService
            ? "As Service Head, assign HRMS employees and set their role to Service Engineer or Field Engineer. Only the ERP admin can make someone a module admin (Service Head)."
            : isMarketing
              ? "Assign marketing team members and set their role (head, associate, video editor, designer, approval head). Only the ERP admin can make someone a module admin."
              : `Assign HRMS onboarded employees as users of ${title}. Assigned users see this module in their ERP menu. Only the ERP admin can make someone a module admin.`
        }
      />

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {seedNotice ? (
        <div
          role="status"
          className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 text-sm text-foreground"
        >
          {seedNotice}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/70 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Users className="size-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">
                {isService ? "Service team members" : "Module users"}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {loading ? "Loading…" : `${members.length} assigned`}
              </p>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {isMarketing ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-9 cursor-pointer transition-colors duration-200"
                disabled={loading || saving || seeding}
                onClick={() => void seedDemoUsers()}
                title="Create HRMS demo employees for each marketing role and assign them here"
              >
                <Sparkles className="size-3.5" />
                {seeding ? "Seeding…" : "Seed demo users"}
              </Button>
            ) : null}
            <label className="sr-only" htmlFor={`${moduleKey}-assign-user`}>
              Select employee
            </label>
            <select
              id={`${moduleKey}-assign-user`}
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              disabled={loading || saving || options.length === 0}
              className={`${selectClassName} min-w-[220px]`}
            >
              <option value="">
                {options.length === 0 ? "No onboarded HRMS employees" : "Select employee…"}
              </option>
              {options.map((row) => (
                <option
                  key={row.user_id}
                  value={row.user_id}
                  disabled={Boolean(row.already_assigned)}
                >
                  {row.display_name}
                  {row.employee_code ? ` · ${row.employee_code}` : ""} ({row.email})
                  {row.already_assigned ? " — assigned" : ""}
                </option>
              ))}
            </select>
            <label className="sr-only" htmlFor={`${moduleKey}-assign-access`}>
              Select access
            </label>
            <select
              id={`${moduleKey}-assign-access`}
              value={selectedAccess}
              onChange={(e) => setSelectedAccess(e.target.value as ModuleAccessRole)}
              disabled={loading || saving}
              className={`${selectClassName} min-w-[120px]`}
              title={canAssignAdmin ? undefined : "Only the ERP admin can make someone a module admin"}
            >
              <option value="member">User</option>
              <option value="admin" disabled={!canAssignAdmin}>
                Admin
              </option>
            </select>
            {isService && !assigningAdmin ? (
              <>
                <label className="sr-only" htmlFor={`${moduleKey}-assign-role`}>
                  Select role
                </label>
                <select
                  id={`${moduleKey}-assign-role`}
                  value={selectedJobRole}
                  onChange={(e) => setSelectedJobRole(e.target.value as ServiceJobRole)}
                  disabled={loading || saving}
                  className={selectClassName}
                >
                  {SERVICE_JOB_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            {isMarketing && !assigningAdmin ? (
              <>
                <label className="sr-only" htmlFor={`${moduleKey}-assign-mkt-role`}>
                  Select marketing role
                </label>
                <select
                  id={`${moduleKey}-assign-mkt-role`}
                  value={selectedMarketingRole}
                  onChange={(e) =>
                    setSelectedMarketingRole(e.target.value as MarketingTeamRole)
                  }
                  disabled={loading || saving}
                  className={selectClassName}
                >
                  {MARKETING_TEAM_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="h-9 cursor-pointer"
              disabled={!selectedId || saving}
              onClick={() => void assignSelected()}
            >
              <UserPlus className="size-3.5" />
              {saving ? "Assigning…" : "Assign"}
            </Button>
          </div>
        </div>

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-border/80 bg-muted/60 text-xs font-semibold tracking-wide text-foreground uppercase">
                <th className="px-4 py-2.5">User</th>
                <th className="px-4 py-2.5">Email</th>
                <th className="px-4 py-2.5">Role</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                    Loading users…
                  </td>
                </tr>
              ) : members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">
                    No users assigned to this module yet.
                  </td>
                </tr>
              ) : (
                members.map((row) => {
                  const jobRole: ServiceJobRole =
                    row.service_job_role === "field_engineer"
                      ? "field_engineer"
                      : "service_engineer";
                  return (
                    <tr
                      key={row.user_id}
                      className="border-b border-border/50 last:border-0 hover:bg-accent/30"
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <UserAvatar
                            displayName={row.display_name}
                            size="sm"
                            className="!size-8 !text-[10px]"
                          />
                          <span className="font-medium text-foreground">{row.display_name}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-muted-foreground">{row.email}</td>
                      <td className="px-4 py-2.5">
                        {row.role === "admin" ? (
                          <Badge variant="secondary" className="font-normal">
                            Module admin
                          </Badge>
                        ) : isService ? (
                          <select
                            aria-label={`Role for ${row.display_name}`}
                            value={jobRole}
                            disabled={saving || updatingUserId === row.user_id}
                            onChange={(e) =>
                              void changeServiceRole(
                                row.user_id,
                                e.target.value as ServiceJobRole,
                              )
                            }
                            className="h-8 min-w-[160px] cursor-pointer rounded-md border border-input bg-background px-2 text-sm outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {SERVICE_JOB_ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : isMarketing ? (
                          <select
                            aria-label={`Marketing role for ${row.display_name}`}
                            value={normalizeMarketingRole(row.role)}
                            disabled={saving || updatingUserId === row.user_id}
                            onChange={(e) =>
                              void changeMarketingRole(
                                row.user_id,
                                e.target.value as MarketingTeamRole,
                              )
                            }
                            className="h-8 min-w-[180px] cursor-pointer rounded-md border border-input bg-background px-2 text-sm outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {MARKETING_TEAM_ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Badge variant="outline" className="font-normal">
                            User
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-2.5 capitalize text-muted-foreground">{row.status}</td>
                      <td className="px-4 py-2.5 text-right">
                        {row.role === "admin" ? (
                          <span className="text-xs text-muted-foreground">Assigned by ERP admin</span>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 cursor-pointer"
                            disabled={saving || updatingUserId === row.user_id}
                            onClick={() => void removeUser(row.user_id)}
                          >
                            Remove
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {moduleKey === "crm" ? (
        <>
          <CrmDefaultTaskOwnersPanel />
          <CrmTeamGroupsPanel />
        </>
      ) : null}
      {moduleKey === "procurement" ? <ProcurementApproversPanel /> : null}
    </div>
  );
}
