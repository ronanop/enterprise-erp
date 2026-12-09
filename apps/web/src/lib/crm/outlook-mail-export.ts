/** Outlook Save As exports allowed for vendor / OEM quotation attach. */

export const OUTLOOK_MAIL_EXPORT_EXTENSIONS = [
  ".msg",
  ".eml",
  ".oft",
  ".txt",
  ".htm",
  ".html",
  ".mht",
  ".mhtml",
] as const;

export const OUTLOOK_MAIL_ACCEPT = [
  ...OUTLOOK_MAIL_EXPORT_EXTENSIONS,
  "application/vnd.ms-outlook",
  "message/rfc822",
  "text/plain",
  "text/html",
  "multipart/related",
  "message/rfc822",
].join(",");

export const OUTLOOK_MAIL_HINT =
  "Vendor quotation must be an Outlook Save As export (.msg, .eml, .oft, .txt, .htm, .mht).";

const MSG_VERSIONED_RE = /\.msg(?:\.\d+)?$/i;

/** Normalize Explorer ProgID-style names (Outlook.File.msg.15 → .msg). */
export function outlookExportExtension(fileName: string): string | null {
  const name = fileName.trim().toLowerCase();
  if (!name) return null;
  if (MSG_VERSIONED_RE.test(name)) return ".msg";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return name.slice(dot);
}

export function isOutlookMailExportFile(file: File): boolean {
  const ext = outlookExportExtension(file.name);
  if (ext && (OUTLOOK_MAIL_EXPORT_EXTENSIONS as readonly string[]).includes(ext)) {
    return true;
  }
  // Some Windows pickers expose Outlook Unicode MSG via MIME without a clean suffix.
  const mime = (file.type || "").toLowerCase();
  return (
    mime === "application/vnd.ms-outlook" ||
    mime.includes("ms-outlook") ||
    mime === "application/x-ole-storage"
  );
}

export function outlookContentType(file: File): string {
  const ext = outlookExportExtension(file.name);
  if (ext === ".msg" || ext === ".oft") return "application/vnd.ms-outlook";
  if (ext === ".eml") return "message/rfc822";
  if (ext === ".txt") return "text/plain";
  if (ext === ".htm" || ext === ".html") return "text/html";
  if (ext === ".mht" || ext === ".mhtml") return "multipart/related";
  return file.type || "application/octet-stream";
}
