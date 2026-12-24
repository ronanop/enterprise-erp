"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Eye, FileText } from "lucide-react";

import { ErrorBanner } from "@/components/shared/error-banner";
import { ListPanel, WorkspacePage, WorkspaceSection } from "@/components/shared/workspace-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ApiClientError } from "@/services/api-client";
import {
  getRecycleBinPreview,
  openRecycleBinAttachment,
  type RecycleBinPreview,
  type RecycleBinPreviewAttachment,
} from "@/services/recycle-bin-service";

function entityLabel(type: string): string {
  const map: Record<string, string> = {
    lead: "Lead",
    opportunity: "Opportunity",
    quote: "Quote",
    ovf: "OVF",
    attachment: "File",
    order: "Purchase order",
  };
  return map[type] ?? type;
}

function formatDeletedAt(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function lineColumns(entityType: string): { key: string; label: string }[] {
  if (entityType === "ovf") {
    return [
      { key: "line_no", label: "#" },
      { key: "side", label: "Side" },
      { key: "product_name", label: "Product" },
      { key: "item_code", label: "Item code" },
      { key: "qty", label: "Qty" },
      { key: "unit_price", label: "Unit price" },
      { key: "line_total", label: "Total" },
    ];
  }
  return [
    { key: "line_no", label: "#" },
    { key: "product_name", label: "Product" },
    { key: "item_code", label: "Item code" },
    { key: "qty", label: "Qty" },
    { key: "unit_sell", label: "Rate" },
    { key: "line_total", label: "Total" },
  ];
}

type Props = {
  module: "crm" | "procurement";
  entityType: string;
  rowId: string;
};

export function RecycleBinViewPage({ module, entityType, rowId }: Props) {
  const listHref = module === "crm" ? "/crm/recycle-bin" : "/procurement/recycle-bin";
  const [preview, setPreview] = useState<RecycleBinPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getRecycleBinPreview(module, entityType, rowId);
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiClientError ? err.message : "Failed to load recycle bin item");
    } finally {
      setLoading(false);
    }
  }, [module, entityType, rowId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openFile = useCallback(
    async (attachment: RecycleBinPreviewAttachment) => {
      setOpeningId(attachment.id);
      setError(null);
      try {
        await openRecycleBinAttachment(module, attachment);
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Failed to open file");
      } finally {
        setOpeningId(null);
      }
    },
    [module],
  );

  useEffect(() => {
    if (!preview || preview.item.entity_type !== "attachment") return;
    const file = preview.attachments[0];
    if (!file) return;
    void openFile(file);
    // Open the deleted file once the preview payload is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.item.id]);

  const title = preview?.item.display_name || entityLabel(entityType);
  const columns = useMemo(() => lineColumns(entityType), [entityType]);

  return (
    <WorkspacePage>
      <PageHeader
        title={title}
        description={`Read-only view of this deleted ${entityLabel(entityType).toLowerCase()}. Restore it from Recycle Bin to edit.`}
        backHref={listHref}
        backLabel="Recycle Bin"
        actions={
          preview?.item.entity_type === "attachment" && preview.attachments[0] ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="cursor-pointer transition-colors duration-200"
              disabled={openingId === preview.attachments[0].id}
              onClick={() => void openFile(preview.attachments[0]!)}
            >
              <Eye className="mr-1.5 size-3.5" />
              Open file
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      {loading && !preview ? (
        <ListPanel>
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">Loading record…</p>
        </ListPanel>
      ) : null}

      {preview ? (
        <>
          <div className="rounded-xl border border-amber-300/80 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Deleted {formatDeletedAt(preview.item.deleted_at)} · {preview.item.days_remaining} day
            {preview.item.days_remaining === 1 ? "" : "s"} left to restore
          </div>

          <WorkspaceSection title="Details" icon={FileText}>
            <dl className="grid gap-3 sm:grid-cols-2">
              {preview.fields.map((field) => (
                <div key={field.label} className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">{field.label}</dt>
                  <dd className="mt-0.5 break-words text-sm text-foreground">{field.value}</dd>
                </div>
              ))}
            </dl>
          </WorkspaceSection>

          {preview.parent ? (
            <WorkspaceSection title="Attached to" icon={FileText}>
              {preview.parent.is_deleted ? (
                <Link
                  href={`${listHref}/${encodeURIComponent(preview.parent.entity_type)}/${encodeURIComponent(preview.parent.id)}`}
                  className="cursor-pointer text-sm font-medium text-primary transition-colors duration-200 hover:underline"
                >
                  {preview.parent.display_name}
                </Link>
              ) : (
                <p className="text-sm text-foreground">{preview.parent.display_name}</p>
              )}
            </WorkspaceSection>
          ) : null}

          {preview.lines.length > 0 ? (
            <ListPanel>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-border/70 bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                      {columns.map((col) => (
                        <th key={col.key} className="px-3 py-2.5 font-semibold">
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.lines.map((line, index) => (
                      <tr key={`${line.line_no || index}`} className="border-b border-border/50">
                        {columns.map((col) => (
                          <td key={col.key} className="px-3 py-2.5 text-foreground">
                            {line[col.key] || "—"}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ListPanel>
          ) : null}

          {preview.item.entity_type !== "attachment" ? (
            <WorkspaceSection title="Files" icon={FileText}>
              {preview.attachments.length === 0 ? (
                <p className="text-sm text-muted-foreground">No files on this record.</p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {preview.attachments.map((file) => (
                    <li key={file.id} className="flex items-center justify-between gap-3 py-2">
                      <button
                        type="button"
                        className="min-w-0 cursor-pointer truncate text-left text-sm font-medium text-primary transition-colors duration-200 hover:underline"
                        disabled={openingId === file.id}
                        onClick={() => void openFile(file)}
                      >
                        {file.file_name}
                        {file.is_deleted ? (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            Deleted
                          </span>
                        ) : null}
                      </button>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {file.category || "file"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </WorkspaceSection>
          ) : null}
        </>
      ) : null}
    </WorkspacePage>
  );
}
