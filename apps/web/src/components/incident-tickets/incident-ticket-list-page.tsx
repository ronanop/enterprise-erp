"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Download, Plus, RefreshCw, Ticket, Upload } from "lucide-react";

import { FinanceStatusBadge } from "@/components/finance/finance-status-badge";
import { PageHeader } from "@/components/layout/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import { cn } from "@/lib/utils";
import {
  ApiClientError,
  downloadIncidentImportTemplate,
  formatIncidentLabel,
  importIncidentTicketsExcel,
  listIncidentTickets,
  type IncidentTicket,
} from "@/services/incident-ticket-service";

const STATUSES = ["", "open", "in_progress", "resolved", "closed"];

function formatTicketTime(value: string | null | undefined): string {
  if (!value) return "—";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return "—";
  // Store is UTC; show India local time for ops team.
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function IncidentTicketListPage() {
  const { user, adminModuleKeys } = useAuthUser();
  const canManage =
    isErpAdmin(user?.userType) || adminModuleKeys.includes("incident-tickets");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<IncidentTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [view, setView] = useState<"all" | "assigned">(canManage ? "all" : "assigned");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listIncidentTickets({
        q: q || undefined,
        status: status || undefined,
        assigned_to_me: !canManage || view === "assigned",
        page_size: 200,
      });
      setRows(data);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load incident tickets");
    } finally {
      setLoading(false);
    }
  }, [q, status, view, canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const sorted = useMemo(
    () => [...rows].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "")),
    [rows],
  );

  const onUploadExcel = async (file: File | null) => {
    if (!file) return;
    setImporting(true);
    setError(null);
    setImportMessage(null);
    try {
      const result = await importIncidentTicketsExcel(
        file,
        user?.displayName || user?.email,
      );
      const parts = [`Created ${result.created_count} ticket(s) from Excel.`];
      if (result.error_count > 0) {
        const sample = result.errors
          .slice(0, 3)
          .map((e) => `Row ${e.row}: ${e.error}`)
          .join(" · ");
        parts.push(`${result.error_count} row(s) failed. ${sample}`);
      }
      setImportMessage(parts.join(" "));
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to import Excel");
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Incident Tickets"
        actions={
          <div className="flex flex-wrap gap-2">
            {canManage ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer"
                  disabled={importing}
                  onClick={() =>
                    void downloadIncidentImportTemplate().catch((err) =>
                      setError(
                        err instanceof ApiClientError ? err.message : "Template download failed",
                      ),
                    )
                  }
                >
                  <Download className="size-3.5" />
                  Excel Template
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="cursor-pointer"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className={`size-3.5 ${importing ? "animate-pulse" : ""}`} />
                  {importing ? "Importing…" : "Upload Excel"}
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                  className="hidden"
                  onChange={(e) => void onUploadExcel(e.target.files?.[0] ?? null)}
                />
              </>
            ) : null}
            <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            {canManage ? (
              <Link
                href="/incident-tickets/new"
                className={cn(buttonVariants({ size: "sm" }), "cursor-pointer")}
              >
                <Plus className="size-3.5" />
                New Ticket
              </Link>
            ) : null}
          </div>
        }
      />

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {importMessage ? (
        <div className="rounded-md border border-sky-200/80 bg-sky-50 px-3 py-2 text-sm text-sky-950">
          {importMessage}
        </div>
      ) : null}

      <div className="rounded-lg border border-border/70 bg-card p-4 shadow-sm">
        {canManage ? (
          <div className="mb-4 flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={view === "all" ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => setView("all")}
            >
              All Tickets
            </Button>
            <Button
              type="button"
              size="sm"
              variant={view === "assigned" ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => setView("assigned")}
            >
              Assigned to Me
            </Button>
          </div>
        ) : (
          <p className="mb-4 text-sm text-muted-foreground">Showing tickets assigned to you.</p>
        )}

        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            placeholder="Search tickets…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search incident tickets"
          />
          <select
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            {STATUSES.filter(Boolean).map((s) => (
              <option key={s} value={s}>
                {formatIncidentLabel(s)}
              </option>
            ))}
          </select>
          <Button type="button" variant="secondary" size="sm" className="cursor-pointer" onClick={() => void load()}>
            Apply filters
          </Button>
        </div>

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead>
              <tr className="border-b border-border/70 bg-muted/40 text-[11px] tracking-wide text-muted-foreground uppercase">
                <th className="px-3 py-2">Ticket #</th>
                <th className="px-3 py-2">ID</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">Dept / Module</th>
                <th className="px-3 py-2">Assigned</th>
                {canManage ? (
                  <>
                    <th className="px-3 py-2">Assigned time</th>
                    <th className="px-3 py-2">Close time</th>
                  </>
                ) : null}
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Created</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td
                    colSpan={canManage ? 10 : 8}
                    className="px-3 py-8 text-center text-muted-foreground"
                  >
                    Loading…
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td
                    colSpan={canManage ? 10 : 8}
                    className="px-3 py-12 text-center text-muted-foreground"
                  >
                    <Ticket className="mx-auto mb-2 size-8 opacity-40" />
                    {canManage
                      ? "No incident tickets yet. Create one or upload an Excel file."
                      : "No tickets assigned to you yet."}
                  </td>
                </tr>
              ) : (
                sorted.map((row) => (
                  <tr key={row.id} className="border-b border-border/50 transition-colors duration-200 hover:bg-muted/30">
                    <td className="px-3 py-2 font-mono text-xs">
                      <Link
                        href={`/incident-tickets/${row.id}`}
                        className="cursor-pointer text-primary transition-colors duration-150 hover:underline"
                      >
                        {row.ticket_number}
                      </Link>
                    </td>
                    <td className="px-3 py-2 font-mono text-xs">{row.source_id ?? "—"}</td>
                    <td className="max-w-[160px] truncate px-3 py-2">
                      {row.contact_name ?? row.subject}
                    </td>
                    <td className="max-w-[180px] truncate px-3 py-2">{row.contact_email ?? "—"}</td>
                    <td className="max-w-[160px] truncate px-3 py-2">
                      {row.department_module ?? row.module_name ?? "—"}
                    </td>
                    <td className="px-3 py-2">{row.assigned_user_name ?? "—"}</td>
                    {canManage ? (
                      <>
                        <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                          {formatTicketTime(row.assigned_at)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">
                          {formatTicketTime(row.solved_at)}
                        </td>
                      </>
                    ) : null}
                    <td className="px-3 py-2">
                      <FinanceStatusBadge status={row.status} />
                    </td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      {row.created_at?.slice(0, 10) ?? "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
