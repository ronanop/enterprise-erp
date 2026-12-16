"use client";

import { useEffect, useState } from "react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatApiError } from "@/services/api-client";
import {
  createEssTask,
  searchEssEmployees,
  type EssEmployeeDirectoryItem,
} from "@/services/ess-workplace-tasks-service";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
};

export function WorkplaceTaskComposerDialog({ open, onClose, onCreated }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [deadlineLocal, setDeadlineLocal] = useState("");
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [selectedPeople, setSelectedPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setTitle("");
    setDescription("");
    setDeadlineLocal("");
    setQuery("");
    setPeople([]);
    setSelectedPeople([]);
    setError(null);
    setBusy(false);
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      void searchEssEmployees(query, { limit: 30 })
        .then(setPeople)
        .catch(() => setPeople([]));
    }, 200);
    return () => window.clearTimeout(t);
  }, [open, query]);

  function togglePerson(p: EssEmployeeDirectoryItem) {
    setSelectedPeople((prev) => {
      if (prev.some((x) => x.employee_id === p.employee_id)) {
        return prev.filter((x) => x.employee_id !== p.employee_id);
      }
      return [...prev, p].slice(0, 25);
    });
  }

  async function submit() {
    const name = title.trim();
    if (!name) {
      setError("Task name is required.");
      return;
    }
    if (selectedPeople.length === 0) {
      setError("Select at least one person.");
      return;
    }

    let deadlineIso: string | null = null;
    if (deadlineLocal) {
      const d = new Date(deadlineLocal);
      if (Number.isNaN(d.getTime())) {
        setError("Invalid deadline.");
        return;
      }
      if (d.getTime() < Date.now()) {
        setError("Deadline cannot be in the past.");
        return;
      }
      deadlineIso = d.toISOString();
    }

    setBusy(true);
    setError(null);
    try {
      await createEssTask({
        title: name,
        description: description.trim(),
        deadline: deadlineIso,
        assignment_mode: "users",
        assignee_employee_ids: selectedPeople.map((p) => p.employee_id),
        department_id: null,
      });
      reset();
      onCreated();
      onClose();
    } catch (err) {
      setError(formatApiError(err, "Could not create task"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="New task"
      description="Assign work to people. Assignees accept, start work, then submit proof for review."
      confirmLabel="Create task"
      cancelLabel="Cancel"
      busy={busy}
      contentClassName="max-w-xl"
      onConfirm={() => void submit()}
      onCancel={close}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="task-title">Task name</Label>
          <Input
            id="task-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What needs to be done?"
            maxLength={200}
            className="h-9"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="task-desc">Description</Label>
          <Textarea
            id="task-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Details (optional)"
            maxLength={5000}
            rows={3}
            className="resize-y"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="task-deadline">Deadline (optional)</Label>
          <Input
            id="task-deadline"
            type="datetime-local"
            value={deadlineLocal}
            onChange={(e) => setDeadlineLocal(e.target.value)}
            className="h-9 cursor-pointer"
          />
        </div>

        <div className="space-y-1.5">
          <Label>Assign to</Label>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people…"
            className="h-9"
          />
          {selectedPeople.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Selected: {selectedPeople.map((p) => p.name).join(", ")}
            </p>
          ) : null}
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
            {people.map((p) => {
              const on = selectedPeople.some(
                (x) => x.employee_id === p.employee_id,
              );
              return (
                <button
                  key={p.employee_id}
                  type="button"
                  onClick={() => togglePerson(p)}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 border-b border-border/60 px-3 py-2 text-left text-sm transition-colors duration-150 last:border-b-0 hover:bg-muted/60",
                    on && "bg-accent/60",
                  )}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                    {p.initials || "?"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-foreground">
                      {p.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {p.employee_code}
                      {p.designation ? ` · ${p.designation}` : ""}
                      {p.department_name ? ` · ${p.department_name}` : ""}
                    </span>
                  </span>
                </button>
              );
            })}
            {people.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                No people found.
              </p>
            ) : null}
          </div>
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </ConfirmDialog>
  );
}
