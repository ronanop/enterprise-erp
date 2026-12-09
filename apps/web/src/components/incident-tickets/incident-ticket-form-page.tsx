"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Save } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { cn } from "@/lib/utils";
import {
  ApiClientError,
  createIncidentTicket,
} from "@/services/incident-ticket-service";

function Field({
  label,
  required,
  children,
  className,
}: {
  label: string;
  required?: boolean;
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
          {required ? <span className="text-destructive"> *</span> : null}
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

export function IncidentTicketFormPage() {
  const router = useRouter();
  const { user, adminModuleKeys } = useAuthUser();
  const canManage =
    isErpAdmin(user?.userType) || adminModuleKeys.includes("incident-tickets");
  const [sourceId, setSourceId] = useState("");
  const [startTime, setStartTime] = useState("");
  const [completionTime, setCompletionTime] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [departmentModule, setDepartmentModule] = useState("");
  const [feedback, setFeedback] = useState("");
  const [nameOne, setNameOne] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedback.trim() && !contactName.trim() && !sourceId.trim()) {
      setError("Fill at least ID, Name, or Feedback");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const subject = buildSubject({
        contact_name: contactName,
        source_id: sourceId,
        feedback,
      });
      const description = feedback.trim() || "Manual ticket";
      const created = await createIncidentTicket({
        subject,
        description,
        reporter_name: contactName.trim() || null,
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
      router.push(`/incident-tickets/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to create ticket");
    } finally {
      setSaving(false);
    }
  };

  if (!canManage) {
    return (
      <div className="space-y-4">
        <PageHeader title="New Incident Ticket" />
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          Only Incident Tickets module admins can create tickets.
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

  return (
    <div className="space-y-4">
      <PageHeader
        title="New Incident Ticket"
        description="Same fields as the Excel headers — each ticket stores these details."
        actions={
          <Link
            href="/incident-tickets"
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}
          >
            <ArrowLeft className="size-3.5" />
            Back to list
          </Link>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <form onSubmit={(e) => void onSubmit(e)} className="space-y-4">
        <section className="overflow-hidden rounded-xl border border-border/80 bg-card shadow-sm">
          <div className="border-b border-border/60 bg-muted/35 px-4 py-2.5">
            <h2 className="text-xs font-semibold tracking-[0.08em] text-foreground uppercase">
              Ticket Details
            </h2>
          </div>
          <div className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="ID">
              <Input
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                placeholder="e.g. FB-1001"
              />
            </Field>
            <Field label="Start Time">
              <Input
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                placeholder="e.g. 2026-03-01 09:00"
              />
            </Field>
            <Field label="Completion Time">
              <Input
                value={completionTime}
                onChange={(e) => setCompletionTime(e.target.value)}
                placeholder="e.g. 2026-03-01 09:15"
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="user@example.com"
              />
            </Field>
            <Field label="Name">
              <Input
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                placeholder="Contact name"
              />
            </Field>
            <Field label="Department and Module">
              <Input
                value={departmentModule}
                onChange={(e) => setDepartmentModule(e.target.value)}
                placeholder="e.g. Finance / AR"
              />
            </Field>
            <Field label="Feedback" required className="sm:col-span-2 lg:col-span-3">
              <textarea
                className="min-h-[120px] w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-sm break-words"
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="Feedback / issue details"
              />
            </Field>
            <Field label="Name One" className="sm:col-span-2 lg:col-span-3">
              <Input
                value={nameOne}
                onChange={(e) => setNameOne(e.target.value)}
                placeholder="Name One"
              />
            </Field>
          </div>
        </section>

        <div className="flex justify-end gap-2">
          <Link
            href="/incident-tickets"
            className={cn(buttonVariants({ variant: "outline" }), "cursor-pointer")}
          >
            Cancel
          </Link>
          <Button type="submit" disabled={saving} className="cursor-pointer">
            <Save className="size-3.5" />
            {saving ? "Creating…" : "Create Ticket"}
          </Button>
        </div>
      </form>
    </div>
  );
}
