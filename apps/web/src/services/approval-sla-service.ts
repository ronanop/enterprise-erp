/** Admin Approval Settings — configurable SLA windows per approval type. */

import { apiClient } from "@/services/api-client";

export type ApprovalSlaItem = {
  key: string;
  label: string;
  module: string;
  module_label: string;
  description: string;
  has_response_sla: boolean;
  crm_action: string | null;
  enabled: boolean;
  due_days: number;
  due_hours: number;
  due_minutes: number;
  response_hours: number | null;
  response_minutes: number | null;
  alert_email: boolean;
  alert_in_app: boolean;
};

export type ApprovalSlaItemUpdate = {
  key: string;
  enabled: boolean;
  due_days: number;
  due_hours: number;
  due_minutes: number;
  response_hours?: number | null;
  response_minutes?: number | null;
  alert_email: boolean;
  alert_in_app: boolean;
};

const API = "/approval-sla";

export async function listApprovalSla(): Promise<ApprovalSlaItem[]> {
  const res = await apiClient<ApprovalSlaItem[]>(API);
  return Array.isArray(res.data) ? res.data : [];
}

export async function saveApprovalSla(items: ApprovalSlaItemUpdate[]): Promise<ApprovalSlaItem[]> {
  const res = await apiClient<ApprovalSlaItem[]>(API, {
    method: "PUT",
    body: { items },
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function resetApprovalSla(): Promise<ApprovalSlaItem[]> {
  const res = await apiClient<ApprovalSlaItem[]>(`${API}/reset`, { method: "POST" });
  return Array.isArray(res.data) ? res.data : [];
}

export function formatSlaDuration(item: Pick<ApprovalSlaItem, "due_days" | "due_hours" | "due_minutes">): string {
  const parts: string[] = [];
  if (item.due_days) parts.push(`${item.due_days}d`);
  if (item.due_hours) parts.push(`${item.due_hours}h`);
  if (item.due_minutes) parts.push(`${item.due_minutes}m`);
  return parts.length ? parts.join(" ") : "—";
}
