"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

import { WorkplaceTaskTransferDialog } from "@/components/tasks/workplace-task-transfer-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  essTaskStatusBadgeVariant,
  essTaskStatusLabel,
  formatEssTaskDateTime,
  formatEssTaskElapsed,
} from "@/lib/ess-task-status";
import { cn } from "@/lib/utils";
import { formatApiError } from "@/services/api-client";
import {
  acceptEssTask,
  completeEssTask,
  declineEssTask,
  getEssTask,
  requestEssTaskRedo,
  startEssTask,
  verifyEssTaskAssignee,
  type EssTaskItem,
} from "@/services/ess-workplace-tasks-service";
import { fileToBase64 } from "@/services/sales-crm-service";

type Props = {
  taskId: string | null;
  open: boolean;
  employeeId?: string;
  onClose: () => void;
  onChanged: () => void;
};

export function WorkplaceTaskDetailDialog({
  taskId,
  open,
  employeeId,
  onClose,
  onChanged,
}: Props) {
  const [task, setTask] = useState<EssTaskItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [redoReason, setRedoReason] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [tick, setTick] = useState(0);
  const [transferOpen, setTransferOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const myRow = useMemo(() => {
    if (!task || !employeeId) return null;
    return task.assignees.find((a) => a.employee_id === employeeId) ?? null;
  }, [task, employeeId]);

  async function load() {
    if (!taskId) return;
    setLoading(true);
    setError(null);
    try {
      setTask(await getEssTask(taskId));
    } catch (err) {
      setError(formatApiError(err, "Could not load task"));
      setTask(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open || !taskId) {
      setTask(null);
      setTransferOpen(false);
      setRejectReason("");
      setNote("");
      setRedoReason("");
      setError(null);
      return;
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on open/id only
  }, [open, taskId]);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
      onChanged();
    } catch (err) {
      setError(formatApiError(err, "Action failed"));
    } finally {
      setBusy(false);
    }
  }

  async function submitProof(files: FileList | null) {
    if (!taskId || !files?.length) return;
    const payload: {
      file_base64: string;
      file_name: string;
      content_type: string | null;
    }[] = [];
    for (const file of Array.from(files).slice(0, 5)) {
      payload.push({
        file_base64: await fileToBase64(file),
        file_name: file.name || `proof-${Date.now()}.bin`,
        content_type: file.type || null,
      });
    }
    await run(() => completeEssTask(taskId, { note: note.trim(), files: payload }));
    setNote("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  if (!open) return null;

  const status = myRow?.status || task?.my_assignee_status || task?.status;
  const startedAt = myRow?.started_at || null;
  void tick;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
        role="presentation"
        onClick={onClose}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="workplace-task-detail-title"
          className={cn(
            "flex max-h-[min(90vh,760px)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-xl shadow-slate-900/15",
            "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-200",
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
            <h2
              id="workplace-task-detail-title"
              className="text-[17px] font-semibold tracking-tight text-slate-900"
            >
              Task
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 cursor-pointer"
              onClick={onClose}
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {loading && !task ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Loading…
              </p>
            ) : task ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-start gap-2">
                    <h3 className="min-w-0 flex-1 text-base font-semibold text-foreground">
                      {task.title}
                    </h3>
                    <Badge variant={essTaskStatusBadgeVariant(status)}>
                      {essTaskStatusLabel(status)}
                    </Badge>
                  </div>
                  {task.description ? (
                    <p className="text-sm leading-relaxed text-muted-foreground whitespace-pre-wrap">
                      {task.description}
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    From {task.creator_name}
                    {task.deadline
                      ? ` · Due ${formatEssTaskDateTime(task.deadline)}`
                      : ""}
                  </p>
                  {task.assignment_mode === "department" ? (
                    <p className="text-xs text-muted-foreground">
                      Department: {task.department_name || "—"}
                    </p>
                  ) : null}
                </div>

                {startedAt &&
                status &&
                [
                  "started",
                  "in_progress",
                  "pending_verification",
                  "redo_requested",
                ].includes(status) ? (
                  <div className="rounded-xl border border-border bg-muted/40 px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Work timer
                    </p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums text-primary">
                      {formatEssTaskElapsed(startedAt)}
                    </p>
                  </div>
                ) : null}

                {status === "redo_requested" && myRow?.review_note ? (
                  <div className="rounded-xl border border-destructive/25 bg-destructive/10 px-4 py-3">
                    <p className="text-sm font-semibold text-destructive">
                      Your proof was rejected — please submit again
                    </p>
                    <p className="mt-1 text-sm text-foreground">
                      {myRow.review_note}
                    </p>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <p className="text-sm font-semibold text-foreground">
                    Assignees
                  </p>
                  {task.assignees.map((a) => (
                    <div
                      key={a.id}
                      className="rounded-xl border border-border bg-card px-3 py-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium">{a.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {essTaskStatusLabel(a.status)}
                            {a.started_at
                              ? ` · ${formatEssTaskElapsed(a.started_at)}`
                              : ""}
                          </p>
                          {a.status === "declined" && a.review_note ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              Reason: {a.review_note}
                            </p>
                          ) : null}
                        </div>
                        <Badge variant={essTaskStatusBadgeVariant(a.status)}>
                          {essTaskStatusLabel(a.status)}
                        </Badge>
                      </div>
                      {task.can_verify && a.status === "pending_verification" ? (
                        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            className="h-8 cursor-pointer transition-colors duration-200"
                            onClick={() =>
                              void run(() =>
                                verifyEssTaskAssignee(task.id, a.id),
                              )
                            }
                          >
                            Accept proof
                          </Button>
                          <Input
                            value={redoReason}
                            onChange={(e) => setRedoReason(e.target.value)}
                            placeholder="Reject reason"
                            className="h-9"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy || !redoReason.trim()}
                            className="h-8 cursor-pointer transition-colors duration-200"
                            onClick={() =>
                              void run(async () => {
                                await requestEssTaskRedo(task.id, a.id, {
                                  reason: redoReason.trim(),
                                });
                                setRedoReason("");
                              })
                            }
                          >
                            Reject proof
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>

                {status === "assigned" ? (
                  <div className="space-y-2 border-t border-border pt-4">
                    <p className="text-sm font-semibold">Your response</p>
                    <Button
                      type="button"
                      disabled={busy}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() =>
                        void run(() => acceptEssTask(task.id))
                      }
                    >
                      Accept
                    </Button>
                    <Textarea
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Reject reason (required)"
                      rows={2}
                    />
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={busy || !rejectReason.trim()}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() =>
                        void run(async () => {
                          await declineEssTask(task.id, {
                            reason: rejectReason.trim(),
                          });
                          setRejectReason("");
                        })
                      }
                    >
                      Reject
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() => setTransferOpen(true)}
                    >
                      Transfer to someone else
                    </Button>
                  </div>
                ) : null}

                {status === "accepted" ? (
                  <div className="space-y-2 border-t border-border pt-4">
                    <p className="text-sm font-semibold">Ready when you are</p>
                    <p className="text-xs text-muted-foreground">
                      You accepted this task. Start work to begin the timer, then
                      submit proof when done.
                    </p>
                    <Button
                      type="button"
                      disabled={busy}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() => void run(() => startEssTask(task.id))}
                    >
                      Start work
                    </Button>
                    <Textarea
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Reject reason (required)"
                      rows={2}
                    />
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={busy || !rejectReason.trim()}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() =>
                        void run(async () => {
                          await declineEssTask(task.id, {
                            reason: rejectReason.trim(),
                          });
                          setRejectReason("");
                        })
                      }
                    >
                      Reject task
                    </Button>
                  </div>
                ) : null}

                {status &&
                ["started", "in_progress", "redo_requested"].includes(
                  status,
                ) ? (
                  <div className="space-y-2 border-t border-border pt-4">
                    <Input
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Proof note (optional)"
                      className="h-9"
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) =>
                        void submitProof(e.target.files).finally(() => {
                          if (fileInputRef.current) {
                            fileInputRef.current.value = "";
                          }
                        })
                      }
                    />
                    <Button
                      type="button"
                      disabled={busy}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {busy ? "Submitting…" : "Submit proof"}
                    </Button>
                    <p className="pt-2 text-sm font-semibold">
                      Cannot continue?
                    </p>
                    <Textarea
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Reject reason (required)"
                      rows={2}
                    />
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={busy || !rejectReason.trim()}
                      className="h-9 cursor-pointer transition-colors duration-200"
                      onClick={() =>
                        void run(async () => {
                          await declineEssTask(task.id, {
                            reason: rejectReason.trim(),
                          });
                          setRejectReason("");
                        })
                      }
                    >
                      Reject task
                    </Button>
                  </div>
                ) : null}

                {task.can_reassign_within_department &&
                status !== "assigned" ? (
                  <p className="text-xs text-muted-foreground">
                    As department head you can still reassign within the team after
                    accepting, via Transfer when the task is pending accept.
                  </p>
                ) : null}

                {error ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : null}
              </div>
            ) : (
              <p className="py-10 text-center text-sm text-destructive">
                {error || "Task not found"}
              </p>
            )}
          </div>
        </div>
      </div>

      {taskId ? (
        <WorkplaceTaskTransferDialog
          open={transferOpen}
          taskId={taskId}
          onClose={() => setTransferOpen(false)}
          onTransferred={() => {
            void load();
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
