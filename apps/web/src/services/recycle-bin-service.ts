import { ApiClientError, apiClient } from "@/services/api-client";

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
