/** Shared attachment preview request bus + Outlook mail parsing helpers. */

import { outlookExportExtension } from "@/lib/crm/outlook-mail-export";
import { triggerBlobDownload } from "@/lib/safe-attachment";
import type { Attachment } from "@/services/sales-crm-service";

export const ATTACHMENT_PREVIEW_EVENT = "erp:attachment-preview";

export type AttachmentPreviewRequest = {
  fileName: string;
  mimeType?: string | null;
  blob?: Blob;
  attachmentId?: string;
  attachment?: Pick<Attachment, "id" | "file_name" | "source" | "file_path">;
};

export type OutlookMailAttachment = {
  fileName: string;
  mimeType: string;
  blob: Blob;
  size: number;
};

export type OutlookMailPreview = {
  kind: "outlook";
  subject: string;
  from: string;
  to: string;
  cc: string;
  date: string;
  bodyHtml: string | null;
  bodyText: string;
  attachments: OutlookMailAttachment[];
};

/** Dispatch in-app preview. Returns true when a host handled it. */
export function requestAttachmentPreview(detail: AttachmentPreviewRequest): boolean {
  if (typeof window === "undefined") return false;
  const event = new CustomEvent(ATTACHMENT_PREVIEW_EVENT, {
    detail,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

export function isOutlookMailFileName(fileName: string): boolean {
  const ext = outlookExportExtension(fileName);
  return Boolean(
    ext &&
      [".msg", ".eml", ".oft", ".txt", ".htm", ".html", ".mht", ".mhtml"].includes(ext),
  );
}

function decodeBytes(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function textToHtml(text: string): string {
  return `<pre style="white-space:pre-wrap;font-family:ui-sans-serif,system-ui,sans-serif;font-size:13px;line-height:1.5;margin:0">${escapeHtml(text)}</pre>`;
}

function headerValue(headers: string, name: string): string {
  const re = new RegExp(`^${name}:\\s*(.*)$`, "im");
  const match = headers.match(re);
  return (match?.[1] || "").trim();
}

function parseSimpleEml(raw: string): OutlookMailPreview {
  const split = raw.indexOf("\r\n\r\n") >= 0 ? raw.indexOf("\r\n\r\n") : raw.indexOf("\n\n");
  const headerBlock = split >= 0 ? raw.slice(0, split) : raw;
  const bodyRaw = split >= 0 ? raw.slice(split).replace(/^\r?\n\r?\n/, "") : "";
  const subject = headerValue(headerBlock, "Subject") || "(No subject)";
  const from = headerValue(headerBlock, "From");
  const to = headerValue(headerBlock, "To");
  const cc = headerValue(headerBlock, "Cc");
  const date = headerValue(headerBlock, "Date");
  const contentType = headerValue(headerBlock, "Content-Type").toLowerCase();
  const isHtml = contentType.includes("text/html") || /<html[\s>]/i.test(bodyRaw);
  return {
    kind: "outlook",
    subject,
    from,
    to,
    cc,
    date,
    bodyHtml: isHtml ? bodyRaw : null,
    bodyText: isHtml ? "" : bodyRaw,
    attachments: [],
  };
}

async function parseMsg(buffer: ArrayBuffer): Promise<OutlookMailPreview> {
  const MsgReaderMod = await import("@kenjiuno/msgreader");
  const MsgReader = (MsgReaderMod as { default?: new (buf: ArrayBuffer) => MsgReaderLike }).default
    ?? (MsgReaderMod as unknown as new (buf: ArrayBuffer) => MsgReaderLike);
  const reader = new MsgReader(buffer);
  const data = reader.getFileData() as MsgFileData;
  const attachments: OutlookMailAttachment[] = [];
  for (const meta of data.attachments || []) {
    try {
      const att = reader.getAttachment(meta) as { fileName?: string; content?: Uint8Array };
      const bytes = att.content;
      if (!bytes || bytes.length === 0) continue;
      const fileName = (att.fileName || meta.fileName || "attachment").trim() || "attachment";
      const mimeType = guessMime(fileName);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      attachments.push({
        fileName,
        mimeType,
        blob: new Blob([copy], { type: mimeType }),
        size: copy.byteLength,
      });
    } catch {
      // Skip unreadable nested attachment.
    }
  }

  let bodyHtml: string | null = null;
  let bodyText = (data.body || "").trim();
  const htmlRaw = data.bodyHtml;
  if (htmlRaw) {
    if (typeof htmlRaw === "string") {
      bodyHtml = htmlRaw;
    } else if (htmlRaw instanceof Uint8Array) {
      bodyHtml = decodeBytes(htmlRaw);
    }
  }
  if (!bodyHtml && !bodyText && data.headers) {
    bodyText = data.headers;
  }

  return {
    kind: "outlook",
    subject: (data.subject || "").trim() || "(No subject)",
    from: (data.senderEmail || data.senderName || "").trim(),
    to: (data.displayTo || "").trim(),
    cc: (data.displayCc || "").trim(),
    date: formatMsgDate(data.clientSubmitTime || data.deliverTime),
    bodyHtml,
    bodyText,
    attachments,
  };
}

type MsgReaderLike = {
  getFileData: () => MsgFileData;
  getAttachment: (meta: MsgAttachmentMeta) => { fileName?: string; content?: Uint8Array };
};

type MsgAttachmentMeta = {
  dataId?: number;
  fileName?: string;
  fileNameShort?: string;
  contentLength?: number;
  mimeType?: string;
};

type MsgFileData = {
  subject?: string;
  body?: string;
  bodyHtml?: string | Uint8Array;
  headers?: string;
  senderName?: string;
  senderEmail?: string;
  displayTo?: string;
  displayCc?: string;
  clientSubmitTime?: Date | string;
  deliverTime?: Date | string;
  attachments?: MsgAttachmentMeta[];
};

function formatMsgDate(value: Date | string | undefined): string {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toLocaleString();
  }
  const asDate = new Date(String(value));
  if (!Number.isNaN(asDate.getTime())) return asDate.toLocaleString();
  return String(value);
}

function guessMime(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".xlsx")) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (lower.endsWith(".msg")) return "application/vnd.ms-outlook";
  if (lower.endsWith(".eml")) return "message/rfc822";
  return "application/octet-stream";
}

/** Parse Outlook Save As export (.msg / .eml / .htm / .txt / .mht) for in-app preview. */
export async function parseOutlookMailPreview(
  blob: Blob,
  fileName: string,
): Promise<OutlookMailPreview> {
  const ext = outlookExportExtension(fileName) || "";
  const buffer = await blob.arrayBuffer();

  if (ext === ".msg" || ext === ".oft" || blob.type.includes("ms-outlook")) {
    return parseMsg(buffer);
  }

  const text = decodeBytes(new Uint8Array(buffer));
  if (ext === ".eml" || blob.type === "message/rfc822") {
    return parseSimpleEml(text);
  }

  if (ext === ".htm" || ext === ".html" || ext === ".mht" || ext === ".mhtml") {
    return {
      kind: "outlook",
      subject: fileName,
      from: "",
      to: "",
      cc: "",
      date: "",
      bodyHtml: text,
      bodyText: "",
      attachments: [],
    };
  }

  // .txt or unknown text export
  return {
    kind: "outlook",
    subject: fileName,
    from: "",
    to: "",
    cc: "",
    date: "",
    bodyHtml: null,
    bodyText: text,
    attachments: [],
  };
}

export function outlookBodySrcDoc(mail: OutlookMailPreview): string {
  if (mail.bodyHtml?.trim()) {
    // Strip scripts for safer sandboxed preview.
    const cleaned = mail.bodyHtml
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/\son\w+=(".*?"|'.*?'|[^\s>]+)/gi, "");
    return cleaned;
  }
  return textToHtml(mail.bodyText || "(Empty message body)");
}

export function downloadOutlookNestedAttachment(att: OutlookMailAttachment): void {
  triggerBlobDownload(att.blob, att.fileName);
}
