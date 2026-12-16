"use client";

import { useEffect, useState } from "react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatApiError } from "@/services/api-client";
import {
  searchEssEmployees,
  transferEssTask,
  type EssEmployeeDirectoryItem,
} from "@/services/ess-workplace-tasks-service";
import { cn } from "@/lib/utils";

type Props = {
  open: boolean;
  taskId: string;
  onClose: () => void;
  onTransferred: () => void;
};

export function WorkplaceTaskTransferDialog({
  open,
  taskId,
  onClose,
  onTransferred,
}: Props) {
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [selectedPerson, setSelectedPerson] =
    useState<EssEmployeeDirectoryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setQuery("");
    setPeople([]);
    setSelectedPerson(null);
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

  async function submit() {
    if (!selectedPerson) {
      setError("Select a person.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await transferEssTask(taskId, {
        assignment_mode: "users",
        assignee_employee_ids: [selectedPerson.employee_id],
        department_id: null,
      });
      reset();
      onTransferred();
      onClose();
    } catch (err) {
      setError(formatApiError(err, "Could not transfer task"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="Transfer task"
      description="Hand this assignment to another person. They will get Accept / Reject / Transfer options."
      confirmLabel="Transfer"
      cancelLabel="Cancel"
      busy={busy}
      contentClassName="max-w-lg"
      onConfirm={() => void submit()}
      onCancel={close}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label>Transfer to</Label>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people…"
            className="h-9"
          />
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
            {people.map((p) => {
              const on = selectedPerson?.employee_id === p.employee_id;
              return (
                <button
                  key={p.employee_id}
                  type="button"
                  onClick={() => setSelectedPerson(p)}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 border-b border-border/60 px-3 py-2 text-left text-sm transition-colors duration-150 last:border-b-0 hover:bg-muted/60",
                    on && "bg-accent/60",
                  )}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                    {p.initials || "?"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{p.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {p.employee_code}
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
