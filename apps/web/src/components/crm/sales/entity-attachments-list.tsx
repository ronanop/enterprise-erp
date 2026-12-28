"use client";

import { useRef, useState } from "react";
import { Download, Eye, Plus, RefreshCw, Trash2 } from "lucide-react";

import {
  isVendorQuoteCategory,
  VendorQuoteDeleteButton,
} from "@/components/crm/sales/vendor-quote-delete-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { isCrmModuleAdmin } from "@/lib/crm/crm-module-access";
import { ApiClientError } from "@/services/api-client";
import {
  createAttachment,
  deleteAttachment,
  downloadAttachment,
  fileToBase64,
  openAttachmentInNewTab,
  type Attachment,
} from "@/services/sales-crm-service";

const DEFAULT_UPLOAD_CATEGORIES = [
  { value: "customer_po", label: "Customer PO" },
  { value: "vendor_quote", label: "Vendor quotation" },
  { value: "oem_quote", label: "OEM quote" },
  { value: "contract", label: "Contract" },
  { value: "other", label: "Other" },
] as const;

type Props = {
  attachments: Attachment[];
  entityType: string;
  entityId: string;
  branchId: string;
  companyId?: string | null;
  readOnly?: boolean;
  highlightCategory?: string | null;
  /** Categories offered when uploading a new file (OVF edit). */
  uploadCategories?: ReadonlyArray<{ value: string; label: string }>;
  onChanged: () => void | Promise<void>;
};

export function EntityAttachmentsList({
  attachments,
  entityType,
  entityId,
  branchId,
  companyId,
  readOnly,
  highlightCategory,
  uploadCategories = DEFAULT_UPLOAD_CATEGORIES,
  onChanged,
}: Props) {
  const { user, adminModuleKeys } = useAuthUser();
  const canDelete = isCrmModuleAdmin(adminModuleKeys, user?.userType);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<Attachment | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadCategory, setUploadCategory] = useState(uploadCategories[0]?.value ?? "other");

  async function onDelete(row: Attachment) {
    if (!canDelete) return;
    if (
      !window.confirm(
        `Delete attachment "${row.file_name}"? The related line item (if any) is not removed.`,
      )
    ) {
      return;
    }
    setBusyId(row.id);
    setError(null);
    try {
      await deleteAttachment(row.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete attachment");
    } finally {
      setBusyId(null);
    }
  }

  function onReplaceClick(row: Attachment) {
    replaceTargetRef.current = row;
    replaceInputRef.current?.click();
  }

  async function onReplaceFileSelected(file: File | null) {
    const target = replaceTargetRef.current;
    replaceTargetRef.current = null;
    if (!file || !target) return;

    setBusyId(target.id);
    setError(null);
    try {
      const content_base64 = await fileToBase64(file);
      await createAttachment({
        entity_type: entityType,
        entity_id: entityId,
        branch_id: branchId,
        company_id: companyId,
        file_name: file.name,
        category: target.category,
        content_base64,
        content_type: file.type || "application/octet-stream",
      });
      // Soft-delete of the prior file is CRM admin only.
      if (canDelete) {
        await deleteAttachment(target.id);
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to replace attachment");
    } finally {
      setBusyId(null);
      if (replaceInputRef.current) replaceInputRef.current.value = "";
    }
  }

  async function onUploadFilesSelected(files: File[]) {
    if (files.length === 0) return;
    setBusyId("upload");
    setError(null);
    const failures: string[] = [];
    let uploaded = 0;
    try {
      for (const file of files) {
        try {
          const content_base64 = await fileToBase64(file);
          await createAttachment({
            entity_type: entityType,
            entity_id: entityId,
            branch_id: branchId,
            company_id: companyId,
            file_name: file.name,
            category: uploadCategory || "other",
            content_base64,
            content_type: file.type || "application/octet-stream",
          });
          uploaded += 1;
        } catch (err) {
          const reason = err instanceof ApiClientError ? err.message : "Failed to upload attachment";
          failures.push(files.length > 1 ? `${file.name}: ${reason}` : reason);
        }
      }
      if (uploaded > 0) await onChanged();
      if (failures.length > 0) setError(failures.join(" · "));
    } finally {
      setBusyId(null);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  }

  async function onOpen(row: Attachment) {
    setBusyId(row.id);
    try {
      await openAttachmentInNewTab(row);
    } catch {
      window.alert("Could not open this attachment.");
    } finally {
      setBusyId(null);
    }
  }

  async function onDownload(row: Attachment) {
    setBusyId(row.id);
    try {
      await downloadAttachment(row.id, row.file_name, row);
    } catch {
      window.alert("Could not download this attachment.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-2">
      <input
        ref={replaceInputRef}
        type="file"
        className="sr-only"
        disabled={Boolean(busyId)}
        onChange={(e) => void onReplaceFileSelected(e.target.files?.[0] ?? null)}
      />
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        aria-label="Choose attachments"
        className="sr-only"
        disabled={Boolean(busyId)}
        onChange={(e) => void onUploadFilesSelected(Array.from(e.target.files ?? []))}
      />
      {error ? <p className="text-xs text-destructive">{error}</p> : null}

      {!readOnly ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border/80 bg-background/80 p-2">
          <select
            className="h-8 min-w-[9rem] cursor-pointer rounded-md border border-input bg-background px-2 text-[11px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            value={uploadCategory}
            disabled={Boolean(busyId)}
            onChange={(e) => setUploadCategory(e.target.value)}
            aria-label="Attachment category"
          >
            {uploadCategories.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 cursor-pointer px-2 text-[11px] transition-colors duration-200"
            disabled={Boolean(busyId)}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Plus className="size-3" />
            {busyId === "upload" ? "Uploading…" : "Upload attachments"}
          </Button>
        </div>
      ) : null}

      {attachments.length === 0 ? (
        <p className="text-xs text-muted-foreground">No files attached yet.</p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {attachments.map((row) => {
            const busy = busyId === row.id;
            const highlighted = Boolean(highlightCategory && row.category === highlightCategory);
            return (
              <li
                key={row.id}
                className={
                  highlighted
                    ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2"
                    : "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-1.5"
                }
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">{row.file_name}</p>
                  <Badge variant="secondary" className="mt-1 capitalize">
                    {isVendorQuoteCategory(row.category)
                      ? "Vendor quote"
                      : row.category.replaceAll("_", " ")}
                  </Badge>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 cursor-pointer px-2 text-[11px] transition-colors duration-200"
                    disabled={Boolean(busyId)}
                    onClick={() => void onOpen(row)}
                  >
                    <Eye className="size-3" />
                    {busy ? "…" : "Open"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 cursor-pointer px-2 text-[11px] transition-colors duration-200"
                    disabled={Boolean(busyId)}
                    onClick={() => void onDownload(row)}
                  >
                    <Download className="size-3" />
                    Download
                  </Button>
                  {!readOnly ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 cursor-pointer px-2 text-[11px]"
                        disabled={Boolean(busyId)}
                        onClick={() => onReplaceClick(row)}
                      >
                        <RefreshCw className="size-3" />
                        Replace
                      </Button>
                      {canDelete && !isVendorQuoteCategory(row.category) ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 cursor-pointer px-2 text-[11px] text-destructive hover:text-destructive"
                          disabled={Boolean(busyId)}
                          onClick={() => void onDelete(row)}
                        >
                          <Trash2 className="size-3" />
                          Delete
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  {canDelete && isVendorQuoteCategory(row.category) ? (
                    <VendorQuoteDeleteButton
                      attachmentId={row.id}
                      fileName={row.file_name}
                      entityType={row.entity_type}
                      disabled={Boolean(busyId)}
                      onDeleted={onChanged}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
