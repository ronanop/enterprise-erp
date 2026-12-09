"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Save, UserCog } from "lucide-react";

import { ApproverMultiSelect } from "@/components/crm/sales/approver-multi-select";
import { Button } from "@/components/ui/button";
import { formatApiError } from "@/services/api-client";
import {
  listApprovalStepOwnerCandidates,
  listApprovalStepOwners,
  replaceApprovalStepOwners,
  type ApprovalStepOwnerCandidate,
  type ApprovalStepOwnersGroup,
} from "@/services/sales-crm-service";

type OwnerOption = { id: string; label: string; name: string; email: string };

/** CRM sales-process order for Default task owners rows. */
const CRM_FLOW_STEP_ORDER = [
  "boq_attachment",
  "sow_attachment",
  "boq_approval",
  "sow_approval",
  "cloud_discount",
  "quote_send_for_approval",
  "po_finance",
  "po_legal",
  "po_management",
  "service_scope",
  "ovf_provide_freight",
  "ovf_provide_supporting_items",
  "ovf_price_supporting_items",
  "ovf_provide_service_visits",
  "ovf_send_for_approval",
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toOption(id: string, name: string, email: string): OwnerOption {
  const rawName = (name || "").trim();
  const rawEmail = (email || "").trim();
  // Never treat a raw user id as a human-readable name (stale / deleted owners).
  const safeName = rawName && !UUID_RE.test(rawName) ? rawName : "";
  const display = safeName || rawEmail || "Unknown user";
  return {
    id: String(id),
    name: display,
    email: rawEmail,
    label: rawEmail && display !== rawEmail ? `${display} (${rawEmail})` : display,
  };
}

export function CrmDefaultTaskOwnersPanel() {
  const [groups, setGroups] = useState<ApprovalStepOwnersGroup[]>([]);
  const [candidates, setCandidates] = useState<ApprovalStepOwnerCandidate[]>([]);
  const [draft, setDraft] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ownerGroups, ownerCandidates] = await Promise.all([
        listApprovalStepOwners(),
        listApprovalStepOwnerCandidates().catch(() => [] as ApprovalStepOwnerCandidate[]),
      ]);
      setGroups(ownerGroups);
      setCandidates(ownerCandidates);
      setDraft(
        Object.fromEntries(
          ownerGroups.map((g) => [g.step_key, g.owners.map((o) => String(o.user_id))]),
        ),
      );
    } catch (err) {
      setError(formatApiError(err, "Failed to load default task owners"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const orderedGroups = useMemo(() => {
    const byKey = new Map(groups.map((g) => [g.step_key, g]));
    const ordered: ApprovalStepOwnersGroup[] = [];
    for (const key of CRM_FLOW_STEP_ORDER) {
      const row = byKey.get(key);
      if (row) ordered.push(row);
    }
    for (const row of groups) {
      if (!CRM_FLOW_STEP_ORDER.includes(row.step_key as (typeof CRM_FLOW_STEP_ORDER)[number])) {
        ordered.push(row);
      }
    }
    return ordered;
  }, [groups]);

  const allKnownOptions = useMemo(() => {
    const byId = new Map<string, OwnerOption>();
    for (const user of candidates) {
      byId.set(String(user.id), toOption(user.id, user.display_name, user.email));
    }
    // Already-configured owners (including stale / deleted) so chips stay labeled.
    for (const group of groups) {
      for (const owner of group.owners) {
        const id = String(owner.user_id);
        if (!byId.has(id)) {
          byId.set(id, toOption(id, owner.display_name, owner.email));
        }
      }
    }
    return byId;
  }, [candidates, groups]);

  function optionsForStep(selectedIds: string[]): OwnerOption[] {
    const byId = new Map(allKnownOptions);
    for (const id of selectedIds) {
      if (!byId.has(id)) {
        byId.set(id, toOption(id, "", ""));
      }
    }
    return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
  }

  function setOwners(stepKey: string, userIds: string[]) {
    setDraft((current) => ({ ...current, [stepKey]: userIds.map(String) }));
    setMessage(null);
  }

  async function saveStep(stepKey: string) {
    setSavingKey(stepKey);
    setError(null);
    setMessage(null);
    try {
      await replaceApprovalStepOwners(stepKey, draft[stepKey] ?? []);
      setMessage("Default task owners saved.");
      await load();
    } catch (err) {
      setError(formatApiError(err, "Failed to save step owners"));
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/70 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <UserCog className="size-4" />
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground">Default task owners</p>
            <p className="text-[11px] text-muted-foreground">
              Admin-only. Below-threshold Quote send-for-approval and OVF send-for-approval
              use these managers; healthy-margin quotes go to the creator’s My Jobs.
            </p>
          </div>
        </div>
      </div>

      {error ? (
        <div className="mx-4 mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {message ? (
        <div className="mx-4 mt-3 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-sm text-foreground">
          {message}
        </div>
      ) : null}

      <div className="erp-scroll overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead>
            <tr className="border-b border-border/80 bg-muted/60 text-xs font-semibold tracking-wide text-foreground uppercase">
              <th className="px-4 py-2.5">Step</th>
              <th className="px-4 py-2.5">Team</th>
              <th className="px-4 py-2.5">Default owners</th>
              <th className="px-4 py-2.5 text-right">Save</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                  Loading step owners…
                </td>
              </tr>
            ) : (
              orderedGroups.map((group, index) => {
                const selected = draft[group.step_key] ?? [];
                const pool = optionsForStep(selected);
                return (
                  <tr
                    key={group.step_key}
                    className="border-b border-border/50 align-top last:border-0 hover:bg-accent/20"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground">
                          {index + 1}
                        </span>
                        <p className="font-medium text-foreground">{group.label}</p>
                      </div>
                    </td>
                    <td className="px-4 py-3 capitalize text-muted-foreground">{group.team_role}</td>
                    <td className="min-w-[280px] px-4 py-3">
                      {pool.length === 0 ? (
                        <span className="text-xs text-muted-foreground">
                          No active users in this tenant yet
                        </span>
                      ) : (
                        <ApproverMultiSelect
                          options={pool}
                          value={selected}
                          onChange={(ids) => setOwners(group.step_key, ids)}
                          placeholder="Search and select users"
                        />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="cursor-pointer"
                        disabled={savingKey === group.step_key}
                        onClick={() => void saveStep(group.step_key)}
                      >
                        <Save className="size-3.5" />
                        {savingKey === group.step_key ? "Saving…" : "Save"}
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
