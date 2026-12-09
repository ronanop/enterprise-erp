"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { UserPlus, Users, X } from "lucide-react";

import { CrmErrorBanner, CrmSection } from "@/components/crm/crm-ui";
import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canManageModuleUsers } from "@/lib/module-access";
import { ApiClientError } from "@/services/api-client";
import {
  grantCompanyAccess,
  listCompanyAccess,
  listCrmApprovalUsers,
  revokeCompanyAccess,
  type CompanyAccessGrant,
  type CrmApprovalUser,
} from "@/services/sales-crm-service";

const ROLE_OPTIONS = [
  { value: "sales", label: "Sales" },
  { value: "isr", label: "ISR" },
  { value: "other", label: "Other" },
] as const;

function roleLabel(role: string | null | undefined): string {
  const found = ROLE_OPTIONS.find((r) => r.value === role);
  return found?.label ?? (role ? role.toUpperCase() : "—");
}

export function CompanyAccessPanel({ companyAccountId }: { companyAccountId: string }) {
  const { user, adminModuleKeys, loading: authLoading } = useAuthUser();
  const isCrmAdmin = canManageModuleUsers("crm", adminModuleKeys, user?.userType);

  const [grants, setGrants] = useState<CompanyAccessGrant[]>([]);
  const [users, setUsers] = useState<CrmApprovalUser[]>([]);
  const [userId, setUserId] = useState("");
  const [memberRole, setMemberRole] = useState<"sales" | "isr" | "other">("sales");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isCrmAdmin) {
      setGrants([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [grantRows, userRows] = await Promise.all([
        listCompanyAccess(companyAccountId),
        listCrmApprovalUsers().catch(() => [] as CrmApprovalUser[]),
      ]);
      setGrants(grantRows);
      setUsers(userRows);
    } catch (err) {
      setGrants([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load account access");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId, isCrmAdmin]);

  useEffect(() => {
    if (authLoading) return;
    void load();
  }, [authLoading, load]);

  const grantedIds = useMemo(() => new Set(grants.map((g) => g.user_id)), [grants]);

  const availableUsers = useMemo(
    () => users.filter((u) => !grantedIds.has(u.id)),
    [users, grantedIds],
  );

  async function onGrant() {
    if (!userId) return;
    setBusy(true);
    setError(null);
    try {
      await grantCompanyAccess(companyAccountId, { user_id: userId, member_role: memberRole });
      setUserId("");
      setMemberRole("sales");
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to grant access");
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(targetUserId: string) {
    setBusy(true);
    setError(null);
    try {
      await revokeCompanyAccess(companyAccountId, targetUserId);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to revoke access");
    } finally {
      setBusy(false);
    }
  }

  if (authLoading || !isCrmAdmin) return null;

  return (
    <CrmSection title="Account access" icon={Users}>
      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}

      <div className="grid gap-3 sm:grid-cols-[1fr_140px_auto] sm:items-end">
        <FinanceField label="Tag Sales / ISR user">
          <FinanceSelect
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            disabled={busy || loading}
          >
            <option value="">Select user…</option>
            {availableUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.display_name || u.email}
                {u.email ? ` (${u.email})` : ""}
              </option>
            ))}
          </FinanceSelect>
        </FinanceField>
        <FinanceField label="Role">
          <FinanceSelect
            value={memberRole}
            onChange={(e) => setMemberRole(e.target.value as "sales" | "isr" | "other")}
            disabled={busy || loading}
          >
            {ROLE_OPTIONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </FinanceSelect>
        </FinanceField>
        <Button
          type="button"
          className="cursor-pointer transition-opacity duration-200 hover:opacity-90"
          disabled={busy || loading || !userId}
          onClick={() => void onGrant()}
        >
          <UserPlus className="size-3.5" />
          Grant access
        </Button>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-sm">
          <thead>
            <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-2 py-2 font-medium">User</th>
              <th className="px-2 py-2 font-medium">Role</th>
              <th className="px-2 py-2 font-medium">Source</th>
              <th className="px-2 py-2 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4} className="px-2 py-6 text-center text-muted-foreground">
                  Loading access…
                </td>
              </tr>
            ) : grants.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-2 py-6 text-center text-muted-foreground">
                  No tagged users yet. Grant Sales or ISR access above.
                </td>
              </tr>
            ) : (
              grants.map((grant) => (
                <tr key={grant.id} className="border-b border-border/50 last:border-0">
                  <td className="px-2 py-2.5">
                    <div className="font-medium text-foreground">
                      {grant.display_name || grant.email || grant.user_id}
                    </div>
                    {grant.email ? (
                      <div className="text-xs text-muted-foreground">{grant.email}</div>
                    ) : null}
                  </td>
                  <td className="px-2 py-2.5 text-muted-foreground">{roleLabel(grant.member_role)}</td>
                  <td className="px-2 py-2.5 text-muted-foreground">
                    {(grant.source || "").replaceAll("_", " ")}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="cursor-pointer text-destructive hover:text-destructive"
                      disabled={busy || grant.source === "creator"}
                      onClick={() => void onRevoke(grant.user_id)}
                      title={grant.source === "creator" ? "Creator access cannot be revoked here" : "Revoke"}
                    >
                      <X className="size-3.5" />
                      Revoke
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </CrmSection>
  );
}
