"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Mail, Save, Send, Trash2 } from "lucide-react";

import { FinanceStatusBadge } from "@/components/finance/finance-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { cn } from "@/lib/utils";
import {
  ApiClientError,
  assignIncidentTicket,
  deleteIncidentTicket,
  formatIncidentLabel,
  getIncidentTicket,
  listIncidentAssignees,
  solveIncidentTicket,
  updateIncidentTicket,
  type IncidentAssigneeOption,
  type IncidentTicket,
} from "@/services/incident-ticket-service";

const STATUSES = ["open", "in_progress", "resolved", "closed"];

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-md border border-border/50 bg-background/80 px-3 py-2.5",
        className,
      )}
    >
      <label className="block space-y-1.5 text-sm">
        <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </span>
        {children}
      </label>
    </div>
  );
}

function buildSubject(fields: {
  contact_name: string;
  source_id: string;
  feedback: string;
}): string {
  const name = fields.contact_name.trim();
  const id = fields.source_id.trim();
  if (name && id) return `${name} — ${id}`.slice(0, 255);
  if (id) return `Feedback ${id}`.slice(0, 255);
  if (name) return `Feedback from ${name}`.slice(0, 255);
  if (fields.feedback.trim()) return fields.feedback.trim().slice(0, 80);
  return "Incident ticket";
}

function isTicketClosed(ticket: IncidentTicket | null | undefined): boolean {
  if (!ticket) return false;
  return (
    ticket.status === "resolved" ||
    ticket.status === "closed" ||
    Boolean(ticket.solved_at)
  );
}

export function IncidentTicketDetailPage({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const { user, adminModuleKeys } = useAuthUser();
  const canManage =
    isErpAdmin(user?.userType) || adminModuleKeys.includes("incident-tickets");
  const [ticket, setTicket] = useState<IncidentTicket | null>(null);
  const [assignees, setAssignees] = useState<IncidentAssigneeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showRevert, setShowRevert] = useState(false);

  const [sourceId, setSourceId] = useState("");
  const [startTime, setStartTime] = useState("");
  const [completionTime, setCompletionTime] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [departmentModule, setDepartmentModule] = useState("");
  const [feedback, setFeedback] = useState("");
  const [nameOne, setNameOne] = useState("");
  const [status, setStatus] = useState("open");

  const [assigneeId, setAssigneeId] = useState("");
  const [assignNote, setAssignNote] = useState("");
  const [replyMessage, setReplyMessage] = useState("");

  const currentUserId = user?.id ?? null;
  const closed = isTicketClosed(ticket);
  const isAssigned = Boolean(ticket?.assigned_user_id);
  const canEditFields = canManage && !isAssigned && !closed;
  const canReassign = canManage && !closed;

  const isAssignee = useMemo(() => {
    if (!ticket?.assigned_user_id || !currentUserId) return false;
    return ticket.assigned_user_id === currentUserId;
  }, [ticket?.assigned_user_id, currentUserId]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const assigneesPromise = canManage
        ? listIncidentAssignees().catch(() => [] as IncidentAssigneeOption[])
        : Promise.resolve([] as IncidentAssigneeOption[]);
      const [row, users] = await Promise.all([getIncidentTicket(ticketId), assigneesPromise]);
      setTicket(row);
      setSourceId(row.source_id ?? "");
      setStartTime(row.start_time ?? "");
      setCompletionTime(row.completion_time ?? "");
      setContactEmail(row.contact_email ?? "");
      setContactName(row.contact_name ?? "");
      setDepartmentModule(row.department_module ?? "");
      setFeedback(row.feedback ?? "");
      setNameOne(row.name_one ?? "");
      setStatus(row.status);
      setAssigneeId(row.assigned_user_id ?? "");
      setReplyMessage(row.reply_message ?? "");
      if (canManage) {
        setAssignees(users);
      }
    } catch (err) {
      setTicket(null);
      setError(err instanceof ApiClientError ? err.message : "Failed to load ticket");
    } finally {
      setLoading(false);
    }
  }, [ticketId, canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const onSave = async () => {
    if (!canEditFields) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const subject = buildSubject({
        contact_name: contactName,
        source_id: sourceId,
        feedback,
      });
      const description = feedback.trim() || "—";
      const updated = await updateIncidentTicket(ticketId, {
        subject,
        description,
        status,
        module_name: departmentModule.trim() || null,
        source_id: sourceId.trim() || null,
        start_time: startTime.trim() || null,
        completion_time: completionTime.trim() || null,
        contact_email: contactEmail.trim() || null,
        contact_name: contactName.trim() || null,
        department_module: departmentModule.trim() || null,
        feedback: feedback.trim() || null,
        name_one: nameOne.trim() || null,
      });
      setTicket(updated);
      setSuccess("Ticket saved");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update ticket");
    } finally {
      setSaving(false);
    }
  };

  const onStatusChange = async (nextStatus: string) => {
    setStatus(nextStatus);
    if (!ticket?.assigned_user_id || closed) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await updateIncidentTicket(ticketId, { status: nextStatus });
      setTicket(updated);
      setStatus(updated.status);
      setSuccess(`Status updated to ${formatIncidentLabel(updated.status)}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update status");
      setStatus(ticket.status);
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async () => {
    if (!window.confirm("Delete this incident ticket?")) return;
    setSaving(true);
    setError(null);
    try {
      await deleteIncidentTicket(ticketId);
      router.push("/incident-tickets");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete ticket");
      setSaving(false);
    }
  };

  const onAssignSend = async () => {
    if (!assigneeId) {
      setError("Select an HRMS user to assign / send this ticket");
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await assignIncidentTicket(ticketId, {
        assignee_user_id: assigneeId,
        note: assignNote.trim() || null,
      });
      setTicket(updated);
      setStatus(updated.status);
      setAssigneeId(updated.assigned_user_id ?? "");
      setAssignNote("");
      setSuccess(
        `Assigned to ${updated.assigned_user_name} — email sent. They can open Incident Tickets in ERP.`,
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to assign / send ticket");
    } finally {
      setSaving(false);
    }
  };

  const onRevertBack = async (markSolved: boolean) => {
    if (!replyMessage.trim()) {
      setError("Write what you did in the mail description before sending");
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await solveIncidentTicket(ticketId, {
        reply_message: replyMessage.trim(),
        mark_solved: markSolved,
      });
      setTicket(updated);
      setStatus(updated.status);
      setShowRevert(false);
      setSuccess(
        markSolved
          ? `Solved — mail sent to ${updated.contact_email}`
          : `Revert Back mail sent to ${updated.contact_email}`,
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to send Revert Back mail");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="py-12 text-center text-sm text-muted-foreground">Loading ticket…</div>;
  }

  if (!ticket) {
    return (
      <div className="space-y-4">
        <PageHeader title="Incident Ticket" />
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error ?? "Ticket not found"}
        </div>
        <Link
          href="/incident-tickets"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}
        >
          <ArrowLeft className="size-3.5" />
          Back to list
        </Link>
      </div>
    );
  }

  const headerTitle =
    ticket.contact_name || ticket.source_id
      ? [ticket.contact_name, ticket.source_id].filter(Boolean).join(" · ")
      : ticket.ticket_number;
  const fieldsLocked = !canEditFields;

  return (
    <div className="space-y-4">
      <PageHeader
        title={ticket.ticket_number}
        description={headerTitle}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link
              href="/incident-tickets"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}
            >
              <ArrowLeft className="size-3.5" />
              Back
            </Link>
            {canManage ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer text-destructive"
                  disabled={saving}
                  onClick={() => void onDelete()}
                >
                  <Trash2 className="size-3.5" />
                  Delete
                </Button>
                {canEditFields ? (
                  <Button
                    type="button"
                    size="sm"
                    className="cursor-pointer"
                    disabled={saving}
                    onClick={() => void onSave()}
                  >
                    <Save className="size-3.5" />
                    {saving ? "Saving…" : "Save"}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {success ? (
        <div className="rounded-md border border-emerald-200/80 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
          {success}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <FinanceStatusBadge status={ticket.status} />
        {ticket.assigned_user_name ? (
          <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
            Assigned: {ticket.assigned_user_name}
          </span>
        ) : null}
        <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
          Created: {ticket.created_at?.slice(0, 10) ?? "—"}
        </span>
        {canManage ? (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Status
            <select
              className="h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground disabled:opacity-70"
              value={status}
              disabled={closed || saving}
              onChange={(e) => {
                if (isAssigned) {
                  void onStatusChange(e.target.value);
                } else {
                  setStatus(e.target.value);
                }
              }}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {formatIncidentLabel(s)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
        <div className="border-b border-border/60 bg-muted/35 px-4 py-2.5">
          <h2 className="text-xs font-semibold tracking-[0.08em] text-foreground uppercase">
            Ticket Details
          </h2>
        </div>
        <div className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="ID">
            <Input value={sourceId} onChange={(e) => setSourceId(e.target.value)} disabled={fieldsLocked} />
          </Field>
          <Field label="Start Time">
            <Input value={startTime} onChange={(e) => setStartTime(e.target.value)} disabled={fieldsLocked} />
          </Field>
          <Field label="Completion Time">
            <Input
              value={completionTime}
              onChange={(e) => setCompletionTime(e.target.value)}
              disabled={fieldsLocked}
            />
          </Field>
          <Field label="Email">
            <Input
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              disabled={fieldsLocked}
            />
          </Field>
          <Field label="Name">
            <Input value={contactName} onChange={(e) => setContactName(e.target.value)} disabled={fieldsLocked} />
          </Field>
          <Field label="Department and Module">
            <Input
              value={departmentModule}
              onChange={(e) => setDepartmentModule(e.target.value)}
              disabled={fieldsLocked}
            />
          </Field>
          <Field label="Feedback" className="sm:col-span-2 lg:col-span-3">
            <textarea
              className="min-h-[120px] w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-sm break-words disabled:opacity-80"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              disabled={fieldsLocked}
            />
          </Field>
          <Field label="Name One" className="sm:col-span-2 lg:col-span-3">
            <Input value={nameOne} onChange={(e) => setNameOne(e.target.value)} disabled={fieldsLocked} />
          </Field>
        </div>
      </section>

      {canReassign ? (
        <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
          <div className="border-b border-border/60 bg-muted/35 px-4 py-2.5">
            <h2 className="text-xs font-semibold tracking-[0.08em] text-foreground uppercase">
              {isAssigned ? "Reassign & Send Email" : "Assign & Send Email (HRMS users)"}
            </h2>
          </div>
          <div className="grid gap-2 p-4 sm:grid-cols-2">
            {isAssigned ? (
              <div className="sm:col-span-2 space-y-1 text-sm">
                <p>
                  Currently assigned to{" "}
                  <span className="font-medium text-foreground">
                    {ticket.assigned_user_name || ticket.assigned_user_email}
                  </span>
                  {ticket.assigned_user_email ? (
                    <span className="text-muted-foreground"> · {ticket.assigned_user_email}</span>
                  ) : null}
                </p>
                {ticket.assigned_at ? (
                  <p className="text-xs text-muted-foreground">
                    Assigned{" "}
                    {new Date(ticket.assigned_at).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                      day: "2-digit",
                      month: "2-digit",
                      year: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                      hour12: false,
                    })}
                    . You can reassign until the ticket is closed.
                  </p>
                ) : null}
              </div>
            ) : null}
            <Field label={isAssigned ? "Reassign to HRMS user" : "Assign to HRMS user"}>
              <select
                className="h-9 w-full cursor-pointer rounded-md border border-border bg-background px-2.5 text-sm"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                disabled={loading && assignees.length === 0}
              >
                <option value="">
                  {loading && assignees.length === 0
                    ? "Loading HRMS users…"
                    : assignees.length === 0
                      ? "No HRMS assignees available"
                      : "Select HRMS user…"}
                </option>
                {assignees.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.employee_code
                      ? `${u.display_name} · ${u.employee_code} · ${u.email}`
                      : `${u.display_name} · ${u.email}`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Optional note to assignee">
              <Input
                value={assignNote}
                onChange={(e) => setAssignNote(e.target.value)}
                placeholder="Short note for the assignee"
              />
            </Field>
            <div className="sm:col-span-2">
              <Button
                type="button"
                size="sm"
                className="cursor-pointer"
                disabled={
                  saving ||
                  !assigneeId ||
                  (isAssigned && assigneeId === ticket.assigned_user_id)
                }
                onClick={() => void onAssignSend()}
              >
                <Send className="size-3.5" />
                {isAssigned ? "Reassign & send email" : "Send to assignee email"}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {isAssignee && !closed ? (
        <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
          <div className="border-b border-border/60 bg-muted/35 px-4 py-2.5">
            <h2 className="text-xs font-semibold tracking-[0.08em] text-foreground uppercase">
              Revert Back
            </h2>
          </div>
          <div className="space-y-3 p-4">
            <p className="text-sm text-muted-foreground">
              Write what you did, then send mail directly to the ticket contact (
              {ticket.contact_email ?? "no email"}).
            </p>
            {!showRevert ? (
              <Button
                type="button"
                size="sm"
                className="cursor-pointer"
                disabled={saving}
                onClick={() => setShowRevert(true)}
              >
                <Mail className="size-3.5" />
                Revert Back
              </Button>
            ) : (
              <>
                <Field label="Mail description (what you did)">
                  <textarea
                    className="min-h-[140px] w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm"
                    value={replyMessage}
                    onChange={(e) => setReplyMessage(e.target.value)}
                    placeholder="Describe the action you took…"
                    disabled={saving}
                  />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="cursor-pointer"
                    disabled={saving}
                    onClick={() => setShowRevert(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="cursor-pointer"
                    disabled={saving}
                    onClick={() => void onRevertBack(false)}
                  >
                    <Send className="size-3.5" />
                    Send mail
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="cursor-pointer"
                    disabled={saving}
                    onClick={() => void onRevertBack(true)}
                  >
                    Send mail &amp; mark solved
                  </Button>
                </div>
              </>
            )}
            {ticket.reply_message ? (
              <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm">
                <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  Last Revert Back
                </p>
                <p className="mt-1 whitespace-pre-wrap">{ticket.reply_message}</p>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {closed && ticket.reply_message ? (
        <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
          <div className="border-b border-border/60 bg-muted/35 px-4 py-2.5">
            <h2 className="text-xs font-semibold tracking-[0.08em] text-foreground uppercase">
              Closed
            </h2>
          </div>
          <div className="space-y-2 p-4 text-sm">
            {ticket.solved_at ? (
              <p className="text-xs text-muted-foreground">
                Closed at{" "}
                {new Date(ticket.solved_at).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                  hour12: false,
                })}
              </p>
            ) : null}
            <p className="whitespace-pre-wrap">{ticket.reply_message}</p>
          </div>
        </section>
      ) : null}
    </div>
  );
}
