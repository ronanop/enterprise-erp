import { apiClient } from "@/services/api-client";
import type { HrEssInboxItem } from "./types";

export async function loadHrEssInbox(opts?: {
  includeCompoff?: boolean;
}): Promise<HrEssInboxItem[]> {
  const res = await apiClient<HrEssInboxItem[]>("/hr/ess-inbox");
  const rows = Array.isArray(res.data) ? res.data : [];
  if (opts?.includeCompoff) return rows;
  return rows.filter((item) => item.category !== "compoff");
}

export async function runHrInboxAction(
  item: Pick<HrEssInboxItem, "api_path" | "source_id">,
  action: string,
): Promise<void> {
  const path = `${item.api_path}/${item.source_id}/${action}`;
  await apiClient(path, { method: "POST", body: {} });
}
