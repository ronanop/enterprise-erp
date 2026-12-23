"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileLock2, Trash2, Upload } from "lucide-react";

import {
  CrmErrorBanner,
  CrmListPanel,
  CrmPage,
  CrmSerialTd,
  CrmSerialTh,
  CRM_TABLE_HEAD_ROW,
} from "@/components/crm/crm-ui";
import { CrmListToolbar } from "@/components/crm/sales/crm-list-toolbar";
import { CrmSortableTh, sortRows, useTableSort } from "@/components/crm/sales/crm-table-sort";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isCrmModuleAdmin } from "@/lib/crm/crm-module-access";
import { assertSafeUploadFile } from "@/lib/safe-attachment";
import { cn } from "@/lib/utils";
import { ApiClientError } from "@/services/api-client";
import {
  createAttachment,
  deleteAttachment,
  downloadAttachment,
  fileToBase64,
  getCompany,
  listAttachments,
  openAttachmentInNewTab,
  type Attachment,
  type Company,
} from "@/services/sales-crm-service";

const NDA_CATEGORY = "nda";

type SortKey = "document" | "uploaded" | "size";

function formatSize(size: number | null | undefined): string {
  if (size == null || size <= 0) return "-";
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUploadedAt(value: string | null | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Company account NDA documents (multiple uploads, company-level, not per deal). */
export function CompanyNdaPage({
  companyAccountId,
  embedded,
}: {
  companyAccountId: string;
  embedded?: boolean;
}) {
  const { user, adminModuleKeys } = useAuthUser();
  const canDelete = isCrmModuleAdmin(adminModuleKeys, user?.userType);
  const inputRef = useRef<HTMLInputElement>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [rows, setRows] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState("");
  const { sortBy, sortDir, onSort } = useTableSort<SortKey>("uploaded", "desc");
  const uploading = progress !== null;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [account, files] = await Promise.all([
        getCompany(companyAccountId),
        listAttachments("company", companyAccountId, NDA_CATEGORY),
      ]);
      setCompany(account);
      setRows(files);
    } catch (err) {
      setRows([]);
      setError(err instanceof ApiClientError ? err.message : "Failed to load NDA documents");
    } finally {
      setLoading(false);
    }
  }, [companyAccountId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function uploadFiles(files: File[]) {
    if (files.length === 0 || uploading) return;
    if (!company) {
      setError("Company account is still loading. Try again in a moment.");
      return;
    }
    setError(null);
    setNotice(null);
    const failed: string[] = [];
    setProgress({ done: 0, total: files.length });
    for (const [index, file] of files.entries()) {
      try {
        assertSafeUploadFile(file);
        const content_base64 = await fileToBase64(file);
        await createAttachment({
          entity_type: "company",
          entity_id: companyAccountId,
          branch_id: company.branch_id,
          company_id: company.company_id,
          file_name: file.name,
          category: NDA_CATEGORY,
          source: "upload",
          content_base64,
          content_type: file.type || "application/octet-stream",
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : "upload failed";
        failed.push(`${file.name}: ${reason}`);
      }
      setProgress({ done: index + 1, total: files.length });
    }
    setProgress(null);
    if (inputRef.current) inputRef.current.value = "";
    const uploaded = files.length - failed.length;
    if (uploaded > 0) {
      setNotice(`${uploaded} NDA document${uploaded === 1 ? "" : "s"} uploaded.`);
    }
    if (failed.length > 0) setError(`Could not upload ${failed.join("; ")}`);
    await load();
  }

  async function onOpen(row: Attachment) {
    setBusyId(row.id);
    try {
      await openAttachmentInNewTab(row);
    } catch {
      setError("Could not open this document.");
    } finally {
      setBusyId(null);
    }
  }

  async function onDownload(row: Attachment) {
    setBusyId(row.id);
    try {
      await downloadAttachment(row.id, row.file_name, row);
    } catch {
      setError("Could not download this document.");
    } finally {
      setBusyId(null);
    }
  }

  async function onDelete(row: Attachment) {
    if (!canDelete || !window.confirm(`Delete NDA document "${row.file_name}"?`)) return;
    setBusyId(row.id);
    setError(null);
    try {
      await deleteAttachment(row.id);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete document");
    } finally {
      setBusyId(null);
    }
  }

  const sorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q ? rows.filter((row) => row.file_name.toLowerCase().includes(q)) : rows;
    return sortRows(filtered, sortBy, sortDir, {
      document: (r) => r.file_name,
      uploaded: (r) => r.created_at ?? "",
      size: (r) => r.size,
    });
  }, [rows, query, sortBy, sortDir]);

  return (
    <CrmPage>
      {!embedded ? <PageHeader title="NDA" /> : null}

      {error ? <CrmErrorBanner>{error}</CrmErrorBanner> : null}
      {notice ? (
        <p role="status" className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground">
          {notice}
        </p>
      ) : null}

      <CrmListPanel>
        <CrmListToolbar
          title="NDA"
          subtitle="Non-disclosure agreements signed with this customer"
          icon={FileLock2}
          count={sorted.length}
          actions={
            <Button
              type="button"
              size="sm"
              className="h-8 cursor-pointer transition-colors duration-200"
              disabled={uploading || !company}
              onClick={() => inputRef.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {progress ? `Uploading ${progress.done}/${progress.total}…` : "Upload NDA"}
            </Button>
          }
          search={{ value: query, onChange: setQuery, placeholder: "Search NDA documents…" }}
        />
        <input
          ref={inputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose NDA documents"
          disabled={uploading}
          onChange={(e) => void uploadFiles(Array.from(e.target.files ?? []))}
        />

        <div className="border-b border-border/70 px-3 py-3 sm:px-4">
          <button
            type="button"
            disabled={uploading || !company}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void uploadFiles(Array.from(e.dataTransfer.files ?? []));
            }}
            className={cn(
              "flex w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center transition-colors duration-200",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
              dragging
                ? "border-primary bg-primary/5"
                : "border-border/80 bg-background hover:border-primary/60 hover:bg-muted/40",
            )}
          >
            <Upload className="size-4 text-muted-foreground" aria-hidden />
            <span className="text-xs font-medium text-foreground">
              {progress
                ? `Uploading ${progress.done} of ${progress.total}…`
                : "Drop NDA files here or click to choose (multiple allowed)"}
            </span>
            <span className="text-[11px] text-muted-foreground">PDF, Word, images · up to 25 MB each</span>
          </button>
        </div>

        <div className="erp-scroll overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className={CRM_TABLE_HEAD_ROW}>
                <CrmSerialTh />
                <CrmSortableTh label="Document" sortKey="document" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Uploaded On" sortKey="uploaded" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <CrmSortableTh label="Size" sortKey="size" activeKey={sortBy} dir={sortDir} onSort={onSort} />
                <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase text-muted-foreground">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loading && sorted.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    Loading…
                  </td>
                </tr>
              ) : sorted.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    {query ? "No NDA documents match your search." : "No NDA documents uploaded yet."}
                  </td>
                </tr>
              ) : (
                sorted.map((row, index) => (
                  <tr key={row.id} className="border-b border-border/50 last:border-0 hover:bg-accent/30">
                    <CrmSerialTd index={index} />
                    <td className="max-w-[360px] px-4 py-2.5 font-medium">
                      <button
                        type="button"
                        className="block max-w-full cursor-pointer truncate text-left text-primary transition-opacity duration-200 hover:underline hover:opacity-80"
                        disabled={busyId === row.id}
                        onClick={() => void onOpen(row)}
                        title={row.file_name}
                      >
                        {row.file_name}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-muted-foreground tabular-nums">
                      {formatUploadedAt(row.created_at)}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground tabular-nums">
                      {formatSize(row.size)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 cursor-pointer px-2 text-[11px] transition-colors duration-200"
                          disabled={busyId === row.id}
                          aria-label={`Download ${row.file_name}`}
                          onClick={() => void onDownload(row)}
                        >
                          <Download className="size-3" aria-hidden />
                          Download
                        </Button>
                        {canDelete ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 cursor-pointer px-2 text-[11px] text-destructive transition-colors duration-200 hover:text-destructive"
                            disabled={busyId === row.id}
                            aria-label={`Delete ${row.file_name}`}
                            onClick={() => void onDelete(row)}
                          >
                            <Trash2 className="size-3" aria-hidden />
                            Delete
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CrmListPanel>
    </CrmPage>
  );
}
