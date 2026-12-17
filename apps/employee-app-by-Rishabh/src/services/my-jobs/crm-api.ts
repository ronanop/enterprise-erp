import { apiClient } from "@/services/api-client";
import type { ApprovalTask, DecideMyJobExtras } from "./types";

const CRM_MY_JOBS_API = "/crm/my-jobs";

function asArray<T>(data: T[] | T | null | undefined): T[] {
  if (Array.isArray(data)) return data;
  if (data == null) return [];
  return [data];
}

export async function listMyJobs(params?: {
  team_role?: string;
  status?: string;
  mine?: boolean;
  entity_type?: string;
  entity_id?: string;
}): Promise<ApprovalTask[]> {
  const res = await apiClient<ApprovalTask[]>(CRM_MY_JOBS_API, {
    query: {
      page_size: "200",
      ...(params?.team_role ? { team_role: params.team_role } : {}),
      ...(params?.status ? { status: params.status } : {}),
      ...(params?.mine === false ? { mine: "false" } : { mine: "true" }),
      ...(params?.entity_type ? { entity_type: params.entity_type } : {}),
      ...(params?.entity_id ? { entity_id: params.entity_id } : {}),
    },
  });
  return asArray(res.data);
}

export async function getMyJob(taskId: string): Promise<ApprovalTask> {
  const res = await apiClient<ApprovalTask>(`${CRM_MY_JOBS_API}/${taskId}`);
  if (!res.data) throw new Error("Job not found");
  return res.data;
}

export async function decideMyJob(
  id: string,
  decision: "approved" | "rejected",
  remark?: string,
  extras?: DecideMyJobExtras,
): Promise<ApprovalTask> {
  const res = await apiClient<ApprovalTask>(`${CRM_MY_JOBS_API}/${id}/decide`, {
    method: "POST",
    body: { decision, remark, ...extras },
  });
  if (!res.data) throw new Error("Decision failed");
  return res.data;
}

export async function respondMyJob(
  id: string,
  canSubmit: boolean,
  reason?: string,
): Promise<ApprovalTask> {
  const res = await apiClient<ApprovalTask>(`${CRM_MY_JOBS_API}/${id}/respond`, {
    method: "POST",
    body: { can_submit: canSubmit, reason },
  });
  if (!res.data) throw new Error("Response failed");
  return res.data;
}

export function myJobEntityHref(entityType: string, entityId: string): string {
  const t = (entityType || "").toLowerCase();
  if (t === "quote") return `/crm/quotes/${entityId}`;
  if (t === "ovf") return `/crm/ovf/${entityId}`;
  if (t === "blueprint" || t === "opportunity") {
    return `/crm/opportunities/${entityId}`;
  }
  if (t === "company_access") return `/crm/companies`;
  return "/crm/my-jobs";
}
