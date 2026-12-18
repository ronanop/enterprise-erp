"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, Eye, FileWarning, Loader2, Paperclip, X } from "lucide-react";

import { DocumentPreviewContent } from "@/components/hr/shared/document-preview-content";
import { Button } from "@/components/ui/button";
import {
  downloadOutlookNestedAttachment,
  isOutlookMailFileName,
  outlookBodySrcDoc,
  parseOutlookMailPreview,
  type AttachmentPreviewRequest,
  type OutlookMailAttachment,
  type OutlookMailPreview,
} from "@/lib/crm/attachment-preview";
import { blobToDataUrl } from "@/lib/document-preview";
import { triggerBlobDownload } from "@/lib/safe-attachment";
import { cn } from "@/lib/utils";
import { env } from "@/utils/env";
import { getAccessToken } from "@/lib/auth";

type AttachmentPreviewDialogProps = {
  request: AttachmentPreviewRequest | null;
  onClose: () => void;
};

async function resolveBlob(request: AttachmentPreviewRequest): Promise<{
  blob: Blob;
  fileName: string;
  mimeType: string;
}> {
  if (request.blob) {
    return {
      blob: request.blob,
      fileName: request.fileName,
      mimeType: request.mimeType || request.blob.type || "application/octet-stream",
    };
  }

  const attachment = request.attachment;
  const source = attachment?.source ?? "upload";
  const path = attachment?.file_path?.trim() ?? "";
  if (attachment && (source !== "upload" || /^https?:\/\//i.test(path))) {
    const response = await fetch(path, { credentials: "include", cache: "no-store" });
    if (!response.ok) throw new Error(`Failed to open attachment (${response.status})`);
    const blob = await response.blob();
    return {
      blob,
      fileName: request.fileName || attachment.file_name || "document",
      mimeType: request.mimeType || blob.type || "application/octet-stream",
    };
  }

  const id = request.attachmentId || attachment?.id;
  if (!id) throw new Error("No attachment to preview");

  const token = getAccessToken();
  const response = await fetch(`${env.apiUrl}/crm/attachments/${id}/content`, {
    headers: {
      Accept: "*/*",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Failed to open attachment (${response.status})`);
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") || "";
  const dispositionName = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(disposition)?.[1];
  const headerName = dispositionName ? decodeURIComponent(dispositionName.replace(/"/g, "")) : "";
  const knownName = request.fileName || attachment?.file_name || "";
  const fileName =
    knownName && knownName !== "document" && knownName !== "download"
      ? knownName
      : headerName || knownName || "document";
  return {
    blob,
    fileName,
    mimeType: request.mimeType || blob.type || "application/octet-stream",
  };
}

export function AttachmentPreviewDialog({ request, onClose }: AttachmentPreviewDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [mimeType, setMimeType] = useState<string>("");
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [mail, setMail] = useState<OutlookMailPreview | null>(null);
  const [nestedPreview, setNestedPreview] = useState<{
    fileName: string;
    mimeType: string;
    dataUrl: string;
  } | null>(null);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDataUrl(null);
    setBlob(null);
    setMail(null);
    setNestedPreview(null);
    setFileName(request.fileName || "document");

    void (async () => {
      try {
        const resolved = await resolveBlob(request);
        if (cancelled) return;
        setFileName(resolved.fileName);
        setMimeType(resolved.mimeType);
        setBlob(resolved.blob);
        if (isOutlookMailFileName(resolved.fileName)) {
          const parsed = await parseOutlookMailPreview(resolved.blob, resolved.fileName);
          if (cancelled) return;
          setMail(parsed);
        } else {
          const url = await blobToDataUrl(resolved.blob);
          if (cancelled) return;
          setDataUrl(url);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not open this file");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [request]);

  useEffect(() => {
    if (!request) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (nestedPreview) setNestedPreview(null);
        else onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, nestedPreview, onClose]);

  const title = useMemo(() => {
    if (mail?.subject) return mail.subject;
    return fileName || "Document preview";
  }, [mail, fileName]);

  if (!request) return null;

  async function onPreviewNested(att: OutlookMailAttachment) {
    try {
      if (isOutlookMailFileName(att.fileName)) {
        // Nested Outlook mail: re-parse in place as main mail view.
        setLoading(true);
        setError(null);
        const parsed = await parseOutlookMailPreview(att.blob, att.fileName);
        setMail(parsed);
        setFileName(att.fileName);
        setMimeType(att.mimeType);
        setBlob(att.blob);
        setDataUrl(null);
        setNestedPreview(null);
      } else {
        const url = await blobToDataUrl(att.blob);
        setNestedPreview({
          fileName: att.fileName,
          mimeType: att.mimeType,
          dataUrl: url,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open nested file");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[2px] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200 sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="attachment-preview-title"
        className={cn(
          "flex max-h-[min(92vh,900px)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-xl",
          "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-200",
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/70 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
              Document preview
            </p>
            <h2
              id="attachment-preview-title"
              className="truncate text-base font-semibold tracking-tight text-foreground"
              title={title}
            >
              {title}
            </h2>
            {fileName && fileName !== title ? (
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{fileName}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {blob ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 cursor-pointer gap-1.5"
                onClick={() => triggerBlobDownload(blob, fileName || "download")}
              >
                <Download className="size-3.5" />
                Download
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 cursor-pointer px-2"
              aria-label="Close preview"
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex min-h-[240px] items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Opening file…
            </div>
          ) : error ? (
            <div className="flex min-h-[200px] flex-col items-center justify-center gap-3 text-center">
              <FileWarning className="size-8 text-muted-foreground" />
              <p className="text-sm text-destructive">{error}</p>
              {blob ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="cursor-pointer"
                  onClick={() => triggerBlobDownload(blob, fileName || "download")}
                >
                  Download file
                </Button>
              ) : null}
            </div>
          ) : mail ? (
            <OutlookMailView
              mail={mail}
              onPreviewNested={(att) => void onPreviewNested(att)}
            />
          ) : dataUrl ? (
            <DocumentPreviewContent
              fileName={fileName}
              dataUrl={dataUrl}
              mimeType={mimeType}
              nativePdf
            />
          ) : (
            <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <FileWarning className="size-8" />
              Nothing to preview.
            </div>
          )}
        </div>
      </div>

      {nestedPreview ? (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/55 p-3 sm:p-6"
          role="presentation"
          onClick={() => setNestedPreview(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="flex max-h-[min(90vh,860px)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
              <p className="truncate text-sm font-semibold">{nestedPreview.fileName}</p>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 cursor-pointer gap-1.5"
                  onClick={() => {
                    const bytes = nestedPreview.dataUrl;
                    void fetch(bytes)
                      .then((r) => r.blob())
                      .then((b) => triggerBlobDownload(b, nestedPreview.fileName));
                  }}
                >
                  <Download className="size-3.5" />
                  Download
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 cursor-pointer px-2"
                  onClick={() => setNestedPreview(null)}
                >
                  <X className="size-4" />
                </Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <DocumentPreviewContent
                fileName={nestedPreview.fileName}
                dataUrl={nestedPreview.dataUrl}
                mimeType={nestedPreview.mimeType}
                nativePdf
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OutlookMailView({
  mail,
  onPreviewNested,
}: {
  mail: OutlookMailPreview;
  onPreviewNested: (att: OutlookMailAttachment) => void;
}) {
  const srcDoc = outlookBodySrcDoc(mail);
  return (
    <div className="space-y-4">
      <dl className="grid gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5 text-xs sm:grid-cols-2">
        {mail.from ? (
          <div>
            <dt className="font-medium text-muted-foreground">From</dt>
            <dd className="text-foreground">{mail.from}</dd>
          </div>
        ) : null}
        {mail.to ? (
          <div>
            <dt className="font-medium text-muted-foreground">To</dt>
            <dd className="text-foreground">{mail.to}</dd>
          </div>
        ) : null}
        {mail.cc ? (
          <div>
            <dt className="font-medium text-muted-foreground">Cc</dt>
            <dd className="text-foreground">{mail.cc}</dd>
          </div>
        ) : null}
        {mail.date ? (
          <div>
            <dt className="font-medium text-muted-foreground">Date</dt>
            <dd className="text-foreground">{mail.date}</dd>
          </div>
        ) : null}
      </dl>

      <iframe
        title="Mail body"
        srcDoc={srcDoc}
        sandbox=""
        className="h-[min(48vh,420px)] w-full rounded-md border border-border/60 bg-white"
      />

      {mail.attachments.length > 0 ? (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Paperclip className="size-3.5" />
            Attachments ({mail.attachments.length})
          </p>
          <ul className="space-y-1.5">
            {mail.attachments.map((att) => (
              <li
                key={`${att.fileName}-${att.size}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{att.fileName}</p>
                  <p className="text-muted-foreground">
                    {(att.size / 1024).toFixed(1)} KB
                    {att.mimeType ? ` · ${att.mimeType}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1 px-2"
                    onClick={() => onPreviewNested(att)}
                  >
                    <Eye className="size-3" />
                    View
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 cursor-pointer gap-1 px-2"
                    onClick={() => downloadOutlookNestedAttachment(att)}
                  >
                    <Download className="size-3" />
                    Download
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No nested attachments in this mail export.</p>
      )}
    </div>
  );
}
