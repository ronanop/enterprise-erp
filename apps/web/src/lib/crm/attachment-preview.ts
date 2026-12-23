/** Shared attachment preview request bus + Outlook mail parsing helpers. */

import { outlookExportExtension } from "@/lib/crm/outlook-mail-export";
import { htmlFromEncapsulatedRtf } from "@/lib/crm/rtf-html";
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
  /** Sender display name (falls back to address) — used for the avatar. */
  fromName: string;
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
  const linked = escapeHtml(text).replace(
    /\bhttps?:\/\/[^\s<>"]+/g,
    (url) => `<a href="${url}">${url}</a>`,
  );
  return `<pre class="erp-plain">${linked}</pre>`;
}

function toBytes(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (typeof content === "string") return new TextEncoder().encode(content);
  if (content instanceof Uint8Array) {
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    return copy;
  }
  return new Uint8Array(content.slice(0));
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mimeType || "application/octet-stream"};base64,${btoa(binary)}`;
}

function normalizeCid(value: string): string {
  return value.trim().replace(/^<|>$/g, "").toLowerCase();
}

function htmlReferencesCid(html: string | null, cid: string): boolean {
  if (!html || !cid) return false;
  return html.toLowerCase().includes(`cid:${cid}`);
}

/** Swap `cid:` image references for inline data URLs so embedded images render. */
function inlineCidImages(html: string, images: Map<string, string>): string {
  if (images.size === 0) return html;
  return html.replace(/cid:([^"'\s)>]+)/gi, (match, cid: string) => images.get(normalizeCid(cid)) ?? match);
}

/** Outlook-style date, e.g. "Mon 21-12-2026 10:07 AM". */
function formatMailDate(value: Date | string | undefined | null): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value);
  const weekday = date.toLocaleDateString("en-GB", { weekday: "short" });
  const day = date.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric" });
  const time = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${weekday} ${day.replaceAll("/", "-")} ${time}`;
}

function formatMailbox(name: string | undefined | null, address: string | undefined | null): string {
  const n = (name || "").trim();
  const a = (address || "").trim();
  if (n && a && n.toLowerCase() !== a.toLowerCase()) return `${n} <${a}>`;
  return n || a;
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

// ---------------------------------------------------------------- .eml

type PostalAddress = { name: string; address?: string; group?: PostalAddress[] };

function formatPostalAddresses(list: PostalAddress[] | PostalAddress | undefined): string {
  const items = Array.isArray(list) ? list : list ? [list] : [];
  return items
    .flatMap((item) => (item.group ? item.group : [item]))
    .map((item) => formatMailbox(item.name, item.address))
    .filter(Boolean)
    .join("; ");
}

async function parseEml(buffer: ArrayBuffer): Promise<OutlookMailPreview> {
  const PostalMime = (await import("postal-mime")).default;
  const email = await PostalMime.parse(buffer, { attachmentEncoding: "arraybuffer" });

  const html = email.html?.trim() ? email.html : null;
  const images = new Map<string, string>();
  const attachments: OutlookMailAttachment[] = [];
  for (const att of email.attachments) {
    const bytes = toBytes(att.content);
    if (bytes.length === 0) continue;
    const mimeType = att.mimeType || guessMime(att.filename || "");
    const cid = att.contentId ? normalizeCid(att.contentId) : "";
    if (cid && mimeType.startsWith("image/") && htmlReferencesCid(html, cid)) {
      images.set(cid, bytesToDataUrl(bytes, mimeType));
      continue;
    }
    const fileName = (att.filename || "").trim() || (mimeType === "message/rfc822" ? "attached-mail.eml" : "attachment");
    attachments.push({
      fileName,
      mimeType,
      blob: new Blob([bytes as BlobPart], { type: mimeType }),
      size: bytes.byteLength,
    });
  }

  const sender = email.from as PostalAddress | undefined;
  return {
    kind: "outlook",
    subject: (email.subject || "").trim() || "(No subject)",
    fromName: (sender?.name || sender?.address || "").trim(),
    from: formatPostalAddresses(sender),
    to: formatPostalAddresses(email.to as PostalAddress[] | undefined),
    cc: formatPostalAddresses(email.cc as PostalAddress[] | undefined),
    date: formatMailDate(email.date),
    bodyHtml: html ? inlineCidImages(html, images) : null,
    bodyText: (email.text || "").trim(),
    attachments,
  };
}

// ---------------------------------------------------------------- .msg

type MsgReaderLike = {
  getFileData: () => MsgFileData;
  getAttachment: (meta: MsgAttachmentMeta) => { fileName?: string; content?: Uint8Array };
};

type MsgAttachmentMeta = {
  fileName?: string;
  fileNameShort?: string;
  attachMimeTag?: string;
  pidContentId?: string;
  attachmentHidden?: boolean;
};

type MsgRecipient = {
  name?: string;
  email?: string;
  smtpAddress?: string;
  recipType?: "to" | "cc" | "bcc";
};

type MsgFileData = {
  subject?: string;
  body?: string;
  bodyHtml?: string;
  html?: Uint8Array;
  compressedRtf?: Uint8Array;
  internetCodepage?: number;
  headers?: string;
  senderName?: string;
  senderEmail?: string;
  senderSmtpAddress?: string;
  displayTo?: string;
  displayCc?: string;
  clientSubmitTime?: string;
  messageDeliveryTime?: string;
  recipients?: MsgRecipient[];
  attachments?: MsgAttachmentMeta[];
};

function msgRecipients(data: MsgFileData, type: "to" | "cc", fallback?: string): string {
  const rows = (data.recipients || []).filter((r) => (r.recipType || "to") === type);
  if (rows.length === 0) return (fallback || "").trim();
  return rows
    .map((r) => formatMailbox(r.name, r.smtpAddress || (r.email?.includes("@") ? r.email : "")))
    .filter(Boolean)
    .join("; ");
}

function codepageCharset(codepage: number | undefined): string {
  if (!codepage || codepage === 65001) return "utf-8";
  return `windows-${codepage}`;
}

async function msgBodyHtml(data: MsgFileData): Promise<string | null> {
  if (data.bodyHtml?.trim()) return data.bodyHtml;
  if (data.html && data.html.length > 0) {
    return decodeBytes(data.html, codepageCharset(data.internetCodepage));
  }
  if (data.compressedRtf && data.compressedRtf.length > 0) {
    try {
      const { decompressRTF } = await import("@kenjiuno/decompressrtf");
      const rtfBytes = decompressRTF(Array.from(data.compressedRtf));
      const rtf = decodeBytes(new Uint8Array(rtfBytes), "latin1");
      return htmlFromEncapsulatedRtf(rtf);
    } catch {
      return null;
    }
  }
  return null;
}

async function parseMsg(buffer: ArrayBuffer): Promise<OutlookMailPreview> {
  const MsgReaderMod = await import("@kenjiuno/msgreader");
  const MsgReader = (MsgReaderMod as unknown as { default?: new (buf: ArrayBuffer) => MsgReaderLike }).default
    ?? (MsgReaderMod as unknown as new (buf: ArrayBuffer) => MsgReaderLike);
  const reader = new MsgReader(buffer);
  const data = reader.getFileData();

  const html = await msgBodyHtml(data);
  const images = new Map<string, string>();
  const attachments: OutlookMailAttachment[] = [];
  for (const meta of data.attachments || []) {
    try {
      const att = reader.getAttachment(meta);
      const bytes = att.content;
      if (!bytes || bytes.length === 0) continue;
      const copy = toBytes(bytes);
      const fileName = (att.fileName || meta.fileName || meta.fileNameShort || "attachment").trim() || "attachment";
      const mimeType = meta.attachMimeTag || guessMime(fileName);
      const cid = meta.pidContentId ? normalizeCid(meta.pidContentId) : "";
      if (cid && mimeType.startsWith("image/") && htmlReferencesCid(html, cid)) {
        images.set(cid, bytesToDataUrl(copy, mimeType));
        continue;
      }
      if (meta.attachmentHidden && cid) continue;
      attachments.push({
        fileName,
        mimeType,
        blob: new Blob([copy as BlobPart], { type: mimeType }),
        size: copy.byteLength,
      });
    } catch {
      // Skip unreadable nested attachment.
    }
  }

  let bodyText = (data.body || "").trim();
  if (!html && !bodyText && data.headers) bodyText = data.headers;

  const senderAddress = data.senderSmtpAddress || (data.senderEmail?.includes("@") ? data.senderEmail : "");
  return {
    kind: "outlook",
    subject: (data.subject || "").trim() || "(No subject)",
    fromName: (data.senderName || senderAddress || "").trim(),
    from: formatMailbox(data.senderName, senderAddress),
    to: msgRecipients(data, "to", data.displayTo),
    cc: msgRecipients(data, "cc", data.displayCc),
    date: formatMailDate(data.messageDeliveryTime || data.clientSubmitTime),
    bodyHtml: html ? inlineCidImages(html, images) : null,
    bodyText,
    attachments,
  };
}

// ---------------------------------------------------------------- entry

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

  if (ext === ".eml" || ext === ".mht" || ext === ".mhtml" || blob.type === "message/rfc822") {
    return parseEml(buffer);
  }

  const text = decodeBytes(new Uint8Array(buffer));
  const isHtml = ext === ".htm" || ext === ".html";
  return {
    kind: "outlook",
    subject: fileName,
    fromName: "",
    from: "",
    to: "",
    cc: "",
    date: "",
    bodyHtml: isHtml ? text : null,
    bodyText: isHtml ? "" : text,
    attachments: [],
  };
}

/** Outlook reading-pane defaults; the message's own styles load after and win. */
const OUTLOOK_BASE_STYLE = `<base target="_blank"><style>
html,body{margin:0;background:#fff}
body{padding:16px 20px;font-family:Aptos,Calibri,"Segoe UI",Arial,sans-serif;font-size:14.5px;line-height:1.45;color:#242424;overflow-wrap:break-word}
img{max-width:100%;height:auto}
table{max-width:100%}
a{color:#0f6cbd}
blockquote{margin:0 0 0 .8ex;border-left:1px solid #c8c8c8;padding-left:1ex}
pre.erp-plain{white-space:pre-wrap;font:inherit;margin:0}
</style>`;

export function outlookBodySrcDoc(mail: OutlookMailPreview): string {
  let body: string;
  if (mail.bodyHtml?.trim()) {
    body = mail.bodyHtml
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
      .replace(/\son\w+=(".*?"|'.*?'|[^\s>]+)/gi, "");
  } else {
    body = textToHtml(mail.bodyText || "(Empty message body)");
  }
  if (/<head[\s>]/i.test(body)) {
    return body.replace(/<head([^>]*)>/i, `<head$1><meta charset="utf-8">${OUTLOOK_BASE_STYLE}`);
  }
  if (/<html[\s>]/i.test(body)) {
    return body.replace(/<html([^>]*)>/i, `<html$1><head><meta charset="utf-8">${OUTLOOK_BASE_STYLE}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${OUTLOOK_BASE_STYLE}</head><body>${body}</body></html>`;
}

export function downloadOutlookNestedAttachment(att: OutlookMailAttachment): void {
  triggerBlobDownload(att.blob, att.fileName);
}
