"use client";

import { useEffect, useState } from "react";

import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatApiError } from "@/services/api-client";
import {
  listEssDepartments,
  searchEssEmployees,
  transferEssTask,
  type EssDepartmentDirectoryItem,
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
  const [mode, setMode] = useState<"users" | "department">("users");
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [depts, setDepts] = useState<EssDepartmentDirectoryItem[]>([]);
  const [selectedPerson, setSelectedPerson] =
    useState<EssEmployeeDirectoryItem | null>(null);
  const [selectedDept, setSelectedDept] =
    useState<EssDepartmentDirectoryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setMode("users");
    setQuery("");
    setPeople([]);
    setDepts([]);
    setSelectedPerson(null);
    setSelectedDept(null);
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
      if (mode === "users") {
        void searchEssEmployees(query, { limit: 30 })
          .then(setPeople)
          .catch(() => setPeople([]));
      } else {
        void listEssDepartments(query)
          .then(setDepts)
          .catch(() => setDepts([]));
      }
    }, 200);
    return () => window.clearTimeout(t);
  }, [open, mode, query]);

  async function submit() {
    if (mode === "users" && !selectedPerson) {
      setError("Select a person.");
      return;
    }
    if (mode === "department" && !selectedDept) {
      setError("Select a department.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await transferEssTask(taskId, {
        assignment_mode: mode,
        assignee_employee_ids:
          mode === "users" && selectedPerson
            ? [selectedPerson.employee_id]
            : [],
        department_id:
          mode === "department" ? selectedDept!.department_id : null,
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
      description="Hand this assignment to another person or a department manager. They will get Accept / Reject / Transfer options."
      confirmLabel="Transfer"
      cancelLabel="Cancel"
      busy={busy}
      contentClassName="max-w-lg"
      onConfirm={() => void submit()}
      onCancel={close}
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Label>Transfer to</Label>
          <div className="flex gap-2">
            <Button
              type="button"
              variant={mode === "users" ? "default" : "outline"}
              size="sm"
              className="h-8 cursor-pointer transition-colors duration-200"
              onClick={() => {
                setMode("users");
                setSelectedDept(null);
              }}
            >
              Person
            </Button>
            <Button
              type="button"
              variant={mode === "department" ? "default" : "outline"}
              size="sm"
              className="h-8 cursor-pointer transition-colors duration-200"
              onClick={() => {
                setMode("department");
                setSelectedPerson(null);
              }}
            >
              Department
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "users" ? "Search people…" : "Search departments…"
            }
            className="h-9"
          />
          <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
            {mode === "users"
              ? people.map((p) => {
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
                })
              : depts.map((d) => {
                  const on = selectedDept?.department_id === d.department_id;
                  return (
                    <button
                      key={d.department_id}
                      type="button"
                      disabled={!d.assignable}
                      onClick={() => setSelectedDept(d)}
                      className={cn(
                        "flex w-full cursor-pointer items-start border-b border-border/60 px-3 py-2 text-left text-sm transition-colors duration-150 last:border-b-0 hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-50",
                        on && "bg-accent/60",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">
                          {d.department_name}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {d.head_name
                            ? `Head ${d.head_name}`
                            : "No head assigned"}
                        </span>
                      </span>
                    </button>
                  );
                })}
            {mode === "users" && people.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                No people found.
              </p>
            ) : null}
            {mode === "department" && depts.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">
                No departments found.
              </p>
            ) : null}
          </div>
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </ConfirmDialog>
  );
}
