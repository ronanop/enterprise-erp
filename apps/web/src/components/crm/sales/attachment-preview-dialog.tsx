"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
  const srcDoc = useMemo(() => outlookBodySrcDoc(mail), [mail]);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [frameHeight, setFrameHeight] = useState(320);

  useEffect(() => {
    setFrameHeight(320);
  }, [srcDoc]);

  function fitFrame() {
    const doc = frameRef.current?.contentDocument;
    if (!doc?.body) return;
    const measure = () =>
      setFrameHeight(Math.max(160, doc.documentElement.scrollHeight, doc.body.scrollHeight));
    measure();
    doc.querySelectorAll("img").forEach((img) => {
      if (!img.complete) img.addEventListener("load", measure, { once: true });
    });
  }

  const senderName = mail.fromName || mail.from;
  const senderAddress = mailAddressOf(mail.from);

  return (
    <div className="overflow-hidden rounded-lg border border-border/70 bg-white">
      <div className="flex items-start gap-3 border-b border-border/60 px-4 py-3">
        {senderName ? (
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-sky-700 text-sm font-semibold text-white"
          >
            {mailInitials(senderName)}
          </span>
        ) : null}
        <div className="min-w-0 flex-1 space-y-0.5 text-[13px] leading-5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p className="min-w-0 truncate text-slate-900">
              <span className="font-semibold">{senderName || "Unknown sender"}</span>
              {senderAddress && senderAddress !== senderName ? (
                <span className="ml-1.5 text-slate-500">&lt;{senderAddress}&gt;</span>
              ) : null}
            </p>
            {mail.date ? <p className="shrink-0 text-xs text-slate-500">{mail.date}</p> : null}
          </div>
          {mail.to ? (
            <p className="text-slate-600">
              <span className="text-slate-500">To:</span> {mail.to}
            </p>
          ) : null}
          {mail.cc ? (
            <p className="text-slate-600">
              <span className="text-slate-500">Cc:</span> {mail.cc}
            </p>
          ) : null}
        </div>
      </div>

      {mail.attachments.length > 0 ? (
        <ul
          aria-label={`Attachments (${mail.attachments.length})`}
          className="flex flex-wrap gap-2 border-b border-border/60 px-4 py-2.5"
        >
          {mail.attachments.map((att, index) => (
            <li
              key={`${att.fileName}-${att.size}-${index}`}
              className="flex max-w-full items-center gap-2 rounded-md border border-slate-200 bg-slate-50 py-1 pr-1 pl-2.5 text-xs"
            >
              <Paperclip className="size-3.5 shrink-0 text-slate-500" />
              <button
                type="button"
                className="min-w-0 cursor-pointer text-left transition-colors duration-150 hover:text-sky-700 focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => onPreviewNested(att)}
                title={`View ${att.fileName}`}
              >
                <span className="block max-w-[220px] truncate font-medium text-slate-900">
                  {att.fileName}
                </span>
                <span className="block text-[11px] text-slate-500">{formatAttachmentSize(att.size)}</span>
              </button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="size-7 shrink-0 cursor-pointer p-0"
                aria-label={`View ${att.fileName}`}
                onClick={() => onPreviewNested(att)}
              >
                <Eye className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="size-7 shrink-0 cursor-pointer p-0"
                aria-label={`Download ${att.fileName}`}
                onClick={() => downloadOutlookNestedAttachment(att)}
              >
                <Download className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <iframe
        ref={frameRef}
        title="Mail body"
        srcDoc={srcDoc}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        onLoad={fitFrame}
        style={{ height: frameHeight }}
        className="block w-full border-0 bg-white"
      />
    </div>
  );
}

function mailAddressOf(value: string): string {
  const match = /<([^>]+)>\s*$/.exec(value);
  if (match) return match[1].trim();
  return value.includes("@") ? value.trim() : "";
}

function mailInitials(name: string): string {
  const cleaned = name.replace(/<[^>]*>/g, "").replace(/["']/g, "").trim();
  const base = cleaned.includes("@") ? cleaned.split("@")[0] : cleaned;
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  const initials = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || "?").slice(0, 2);
  return initials.toUpperCase();
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
