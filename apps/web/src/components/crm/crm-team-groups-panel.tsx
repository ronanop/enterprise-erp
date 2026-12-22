"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Users } from "lucide-react";

import { ApproverMultiSelect } from "@/components/crm/sales/approver-multi-select";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  addCrmTeamGroupMember,
  ensureCrmTeamGroups,
  listApprovalStepOwnerCandidates,
  listCrmTeamGroups,
  removeCrmTeamGroupMember,
  type ApprovalStepOwnerCandidate,
  type CrmTeamGroup,
} from "@/services/sales-crm-service";

/** CRM Users panel for North Team / Presales Head membership. */
export function CrmTeamGroupsPanel() {
  const [groups, setGroups] = useState<CrmTeamGroup[]>([]);
  const [candidates, setCandidates] = useState<ApprovalStepOwnerCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingUserId, setPendingUserId] = useState<Record<string, string[]>>({});

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const [groupRows, candidateRows] = await Promise.all([
        listCrmTeamGroups(),
        listApprovalStepOwnerCandidates(),
      ]);
      setGroups(groupRows);
      setCandidates(candidateRows);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function onEnsureDefaults() {
    setBusy(true);
    setError(null);
    try {
      const rows = await ensureCrmTeamGroups();
      setGroups(rows);
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      setBusy(false);
    }
  }

  async function onAdd(group: CrmTeamGroup) {
    const userIds = pendingUserId[group.id] ?? [];
    if (userIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      for (const userId of userIds) {
        await addCrmTeamGroupMember(group.id, {
          user_id: userId,
          role: group.code === "presales_head" ? "head" : "member",
        });
      }
      setPendingUserId((prev) => ({ ...prev, [group.id]: [] }));
      await load();
    } catch (err) {
      setError(formatApiError(err));
      setBusy(false);
    }
  }

  async function onRemove(groupId: string, memberId: string) {
    setBusy(true);
    setError(null);
    try {
      await removeCrmTeamGroupMember(groupId, memberId);
      await load();
    } catch (err) {
      setError(formatApiError(err));
      setBusy(false);
    }
  }

  const options = candidates.map((c) => ({
    id: c.id,
    label: c.email ? `${c.display_name} (${c.email})` : c.display_name,
    name: c.display_name,
    email: c.email || "",
  }));

  function memberLabel(userId: string): string {
    const hit = candidates.find((c) => c.id === userId);
    return hit ? (hit.email ? `${hit.display_name} (${hit.email})` : hit.display_name) : userId;
  }

  return (
    <section className="mt-6 space-y-3 rounded-xl border border-border/70 bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Users className="size-3.5" />
            Team groups
          </p>
          <p className="text-[11px] text-muted-foreground">
            North Team (Shishir) and Presales Head (Mrinay) visibility pools.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 cursor-pointer gap-1.5"
            disabled={busy}
            onClick={() => void onEnsureDefaults()}
          >
            Ensure North + Presales Head
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 cursor-pointer px-2"
            disabled={busy}
            onClick={() => void load()}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <ul className="space-y-3">
        {groups.map((group) => (
          <li key={group.id} className="rounded-lg border border-border/60 p-3">
            <p className="text-sm font-medium text-foreground">
              {group.name}{" "}
              <span className="text-[11px] font-normal text-muted-foreground">({group.code})</span>
            </p>
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {group.members.length === 0 ? <li>No members yet.</li> : null}
              {group.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2">
                  <span>
                    {memberLabel(m.user_id)} · {m.role}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 cursor-pointer px-2 text-destructive"
                    disabled={busy}
                    onClick={() => void onRemove(group.id, m.id)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="min-w-[220px] flex-1">
                <ApproverMultiSelect
                  value={pendingUserId[group.id] ?? []}
                  onChange={(ids) =>
                    setPendingUserId((prev) => ({ ...prev, [group.id]: ids }))
                  }
                  options={options}
                  placeholder="Add member…"
                />
              </div>
              <Button
                type="button"
                size="sm"
                className="h-8 cursor-pointer"
                disabled={busy || (pendingUserId[group.id] ?? []).length === 0}
                onClick={() => void onAdd(group)}
              >
                Add
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
