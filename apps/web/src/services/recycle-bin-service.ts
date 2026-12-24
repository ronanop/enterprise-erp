import { getAccessToken } from "@/lib/auth";
import { ApiClientError, apiClient } from "@/services/api-client";
import { env } from "@/utils/env";

export type RecycleBinEntityType =
  | "lead"
  | "opportunity"
  | "quote"
  | "ovf"
  | "attachment"
  | "order";

export type RecycleBinItem = {
  id: string;
  entity_type: RecycleBinEntityType | string;
  display_name: string;
  company_id?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  days_remaining: number;
  meta?: Record<string, unknown> | null;
};

export type RecycleBinListResult = {
  items: RecycleBinItem[];
  retention_days: number;
  entity_types: string[];
};

export type RecycleBinPreviewField = {
  label: string;
  value: string;
};

export type RecycleBinPreviewAttachment = {
  id: string;
  file_name: string;
  category?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  content_type?: string | null;
  size?: number | null;
  source?: string | null;
  file_path?: string | null;
  is_deleted?: boolean;
};

export type RecycleBinPreview = {
  item: RecycleBinItem;
  fields: RecycleBinPreviewField[];
  lines: Record<string, string>[];
  attachments: RecycleBinPreviewAttachment[];
  parent?: {
    entity_type: string;
    id: string;
    display_name: string;
    is_deleted?: boolean;
  } | null;
};

type ModuleKey = "crm" | "procurement";

function basePath(module: ModuleKey): string {
  return module === "crm" ? "/crm/recycle-bin" : "/procurement/recycle-bin";
}

function unwrap<T>(res: { data: T | null | undefined }, fallback: string): T {
  if (res.data == null) {
    throw new ApiClientError(fallback, 502);
  }
  return res.data;
}

export async function listRecycleBin(
  module: ModuleKey,
  opts?: { entityType?: string; q?: string; limit?: number },
): Promise<RecycleBinListResult> {
  const params = new URLSearchParams();
  if (opts?.entityType) params.set("entity_type", opts.entityType);
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  if (opts?.limit) params.set("limit", String(opts.limit));
  const qs = params.toString();
  const res = await apiClient<RecycleBinListResult>(
    `${basePath(module)}${qs ? `?${qs}` : ""}`,
  );
  return unwrap(res, "Failed to load recycle bin");
}

export async function getRecycleBinPreview(
  module: ModuleKey,
  entityType: string,
  rowId: string,
): Promise<RecycleBinPreview> {
  const res = await apiClient<RecycleBinPreview>(
    `${basePath(module)}/${encodeURIComponent(entityType)}/${encodeURIComponent(rowId)}`,
  );
  return unwrap(res, "Failed to load recycle bin item");
}

export async function fetchRecycleBinAttachmentBlob(
  module: ModuleKey,
  rowId: string,
): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  const token = getAccessToken();
  const response = await fetch(
    `${env.apiUrl}${basePath(module)}/attachment/${encodeURIComponent(rowId)}/content`,
    {
      headers: {
        Accept: "*/*",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: "include",
      cache: "no-store",
    },
  );
  if (!response.ok) {
    let message = "Failed to open recycle bin file";
    try {
      const payload = (await response.json()) as { message?: string };
      if (payload.message?.trim()) message = payload.message.trim();
    } catch {
      // Keep the fallback when the error body is not JSON.
    }
    throw new ApiClientError(message, response.status);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") || "";
  const dispositionName = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(disposition)?.[1];
  const headerName = dispositionName
    ? decodeURIComponent(dispositionName.replace(/"/g, ""))
    : "";
  return {
    blob,
    fileName: headerName || "document",
    mimeType: blob.type || "application/octet-stream",
  };
}

export async function openRecycleBinAttachment(
  module: ModuleKey,
  attachment: RecycleBinPreviewAttachment,
): Promise<void> {
  const source = (attachment.source || "upload").trim();
  const path = (attachment.file_path || "").trim();
  if (source !== "upload" || /^https?:\/\//i.test(path)) {
    if (path) {
      window.open(path, "_blank", "noopener,noreferrer");
      return;
    }
  }

  const { requestAttachmentPreview } = await import("@/lib/crm/attachment-preview");
  if (!attachment.is_deleted) {
    const { openAttachmentInNewTab } = await import("@/services/sales-crm-service");
    await openAttachmentInNewTab(attachment.id, { fileName: attachment.file_name });
    return;
  }

  const file = await fetchRecycleBinAttachmentBlob(module, attachment.id);
  const handled = requestAttachmentPreview({
    fileName: attachment.file_name || file.fileName,
    mimeType: attachment.content_type || file.mimeType,
    blob: file.blob,
  });
  if (handled) return;
  const url = URL.createObjectURL(file.blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function restoreRecycleBinItem(
  module: ModuleKey,
  entityType: string,
  rowId: string,
): Promise<RecycleBinItem> {
  const res = await apiClient<RecycleBinItem>(
    `${basePath(module)}/${encodeURIComponent(entityType)}/${encodeURIComponent(rowId)}/restore`,
    { method: "POST" },
  );
  return unwrap(res, "Failed to restore item");
}

export async function permanentDeleteRecycleBinItem(
  module: ModuleKey,
  entityType: string,
  rowId: string,
): Promise<void> {
  await apiClient(
    `${basePath(module)}/${encodeURIComponent(entityType)}/${encodeURIComponent(rowId)}`,
    { method: "DELETE" },
  );
}
