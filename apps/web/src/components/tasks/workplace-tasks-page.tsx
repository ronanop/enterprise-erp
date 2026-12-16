"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ClipboardList, Plus, RefreshCw } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { WorkplaceTaskComposerDialog } from "@/components/tasks/workplace-task-composer-dialog";
import { WorkplaceTaskDetailDialog } from "@/components/tasks/workplace-task-detail-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import {
  essTaskStatusBadgeVariant,
  essTaskStatusLabel,
  formatEssTaskDateTime,
} from "@/lib/ess-task-status";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  listEssTasks,
  type EssTaskItem,
  type EssTaskScope,
} from "@/services/ess-workplace-tasks-service";

const SCOPES: { key: EssTaskScope; label: string }[] = [
  { key: "all", label: "All" },
  { key: "assigned", label: "Assigned to me" },
  { key: "created", label: "Created by me" },
  { key: "transferred", label: "Transferred to me" },
];

export function WorkplaceTasksPage() {
  const { user } = useAuthUser();
  const searchParams = useSearchParams();
  const [scope, setScope] = useState<EssTaskScope>("all");
  const [tasks, setTasks] = useState<EssTaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  useEffect(() => {
    const id = searchParams.get("taskId");
    if (id) {
      setScope("assigned");
      setDetailId(id);
    }
  }, [searchParams]);

  const load = useCallback(
    async (opts?: { soft?: boolean }) => {
      if (!opts?.soft) setLoading(true);
      setError(null);
      try {
        setTasks(await listEssTasks(scope));
      } catch (err) {
        setError(formatApiError(err, "Could not load tasks"));
      } finally {
        setLoading(false);
      }
    },
    [scope],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Tasks"
        description="Company-wide workplace tasks (same as the mobile ESS app). No module hierarchy — anyone can assign work to anyone."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 cursor-pointer gap-1.5 transition-colors duration-200"
              disabled={loading}
              onClick={() => void load({ soft: true })}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 cursor-pointer gap-1.5 transition-colors duration-200"
              onClick={() => setComposerOpen(true)}
            >
              <Plus className="h-3.5 w-3.5" />
              New task
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap gap-2">
        {SCOPES.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setScope(s.key)}
            className={cn(
              "h-8 cursor-pointer rounded-lg border px-3 text-xs font-medium transition-colors duration-200",
              scope === s.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      {error ? (
        <p className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-border bg-muted/50">
                <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Task
                </th>
                <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  From
                </th>
                <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Assignment
                </th>
                <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Due
                </th>
                <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {loading && tasks.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-3 py-10 text-center text-sm text-muted-foreground"
                  >
                    Loading tasks…
                  </td>
                </tr>
              ) : tasks.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-12 text-center">
                    <div className="mx-auto flex max-w-sm flex-col items-center gap-2">
                      <ClipboardList className="h-8 w-8 text-primary" />
                      <p className="text-sm font-semibold text-foreground">
                        No tasks yet
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Assign work to anyone in the company or to a department
                        manager. Assignees accept, start work when ready, then
                        submit proof for your review.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                tasks.map((item) => {
                  const status = item.my_assignee_status || item.status;
                  return (
                    <tr
                      key={item.id}
                      className="cursor-pointer border-b border-border/60 transition-colors duration-150 last:border-b-0 hover:bg-muted/40"
                      onClick={() => setDetailId(item.id)}
                    >
                      <td className="px-3 py-2.5">
                        <p className="font-medium text-foreground line-clamp-2">
                          {item.title}
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">
                        {item.creator_name}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">
                        {item.assignment_mode === "department"
                          ? `Dept · ${item.department_name || "—"}`
                          : `${item.assignee_count} assignee${
                              item.assignee_count === 1 ? "" : "s"
                            }`}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                        {item.deadline
                          ? formatEssTaskDateTime(item.deadline)
                          : "—"}
                      </td>
                      <td className="px-3 py-2.5">
                        <Badge variant={essTaskStatusBadgeVariant(status)}>
                          {essTaskStatusLabel(status)}
                        </Badge>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <WorkplaceTaskComposerDialog
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        onCreated={() => void load({ soft: true })}
      />
      <WorkplaceTaskDetailDialog
        taskId={detailId}
        open={Boolean(detailId)}
        employeeId={user?.employeeId}
        onClose={() => setDetailId(null)}
        onChanged={() => void load({ soft: true })}
      />
    </div>
  );
}
