import { apiClient } from "@/services/api-client";

/** Same ESS workplace-task contracts as the mobile PWA (`/ess/tasks*`). */

export type EssTaskScope = "all" | "assigned" | "created" | "transferred";

export type EssEmployeeDirectoryItem = {
  employee_id: string;
  employee_code: string;
  name: string;
  initials: string;
  company_code?: string;
  designation?: string;
  is_manager?: boolean;
  department_id?: string | null;
  department_name?: string;
};

export type EssDepartmentDirectoryItem = {
  department_id: string;
  department_code: string;
  department_name: string;
  company_code?: string;
  member_count?: number;
  head_employee_id?: string | null;
  head_name?: string;
  head_employee_code?: string;
  assignable: boolean;
};

export type EssTaskProofItem = {
  id: string;
  assignee_id: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  note?: string;
  download_path: string;
  created_at: string;
};

export type EssTaskMilestone = {
  key: string;
  label: string;
  done: boolean;
};

export type EssTaskAssigneeItem = {
  id: string;
  employee_id: string;
  employee_code: string;
  name: string;
  initials: string;
  status: string;
  responded_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  review_note?: string;
  submitted_at?: string | null;
  verified_at?: string | null;
  proofs?: EssTaskProofItem[];
  milestones?: EssTaskMilestone[];
};

export type EssTaskEventItem = {
  id: string;
  event_type: string;
  label: string;
  detail?: string;
  actor_name?: string | null;
  created_at: string;
};

export type EssTaskItem = {
  id: string;
  title: string;
  description: string;
  deadline: string | null;
  status: string;
  assignment_mode: "users" | "department" | string;
  department_id?: string | null;
  department_name?: string;
  department_code?: string;
  can_reassign_within_department?: boolean;
  can_verify?: boolean;
  creator_employee_id: string;
  creator_name: string;
  creator_initials: string;
  creator_employee_code?: string;
  assignee_count: number;
  assignees: EssTaskAssigneeItem[];
  my_assignee_status: string | null;
  events?: EssTaskEventItem[];
  created_at: string;
};

export type EssTaskCreate = {
  title: string;
  description?: string;
  deadline?: string | null;
  assignment_mode: "users" | "department";
  assignee_employee_ids?: string[];
  department_id?: string | null;
};

export type EssTaskTransfer = {
  assignment_mode: "users" | "department";
  assignee_employee_ids?: string[];
  department_id?: string | null;
  note?: string;
};

export type EssTaskProofFileInput = {
  file_base64: string;
  file_name: string;
  content_type?: string | null;
};

export type EssTaskCompleteBody = {
  note?: string;
  files: EssTaskProofFileInput[];
};

export type EssTaskRequestRedoBody = {
  reason: string;
  title?: string | null;
  description?: string | null;
  deadline?: string | null;
};

export async function searchEssEmployees(
  q: string,
  opts?: { departmentId?: string; limit?: number },
): Promise<EssEmployeeDirectoryItem[]> {
  const res = await apiClient<EssEmployeeDirectoryItem[]>("/ess/employees", {
    query: {
      q: q || undefined,
      department_id: opts?.departmentId,
      limit: opts?.limit ?? 30,
    },
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function listEssDepartments(q = ""): Promise<EssDepartmentDirectoryItem[]> {
  const res = await apiClient<EssDepartmentDirectoryItem[]>("/ess/departments", {
    query: { q: q || undefined },
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function listEssTasks(
  scope: EssTaskScope = "all",
  limit = 50,
): Promise<EssTaskItem[]> {
  const res = await apiClient<EssTaskItem[]>("/ess/tasks", {
    query: { scope, limit },
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function getEssTask(taskId: string): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}`);
  if (!res.data) throw new Error("Task not found");
  return res.data;
}

export async function createEssTask(body: EssTaskCreate): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>("/ess/tasks", {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error("Create failed");
  return res.data;
}

export async function acceptEssTask(taskId: string): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}/accept`, {
    method: "POST",
  });
  if (!res.data) throw new Error("Accept failed");
  return res.data;
}

export async function startEssTask(taskId: string): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}/start`, {
    method: "POST",
  });
  if (!res.data) throw new Error("Start failed");
  return res.data;
}

export async function declineEssTask(
  taskId: string,
  body: { reason: string },
): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}/decline`, {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error("Decline failed");
  return res.data;
}

export async function completeEssTask(
  taskId: string,
  body: EssTaskCompleteBody,
): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}/complete`, {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error("Submit failed");
  return res.data;
}

export async function verifyEssTaskAssignee(
  taskId: string,
  assigneeId: string,
): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(
    `/ess/tasks/${taskId}/assignees/${assigneeId}/verify`,
    { method: "POST" },
  );
  if (!res.data) throw new Error("Verify failed");
  return res.data;
}

export async function requestEssTaskRedo(
  taskId: string,
  assigneeId: string,
  body: EssTaskRequestRedoBody,
): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(
    `/ess/tasks/${taskId}/assignees/${assigneeId}/request-redo`,
    { method: "POST", body },
  );
  if (!res.data) throw new Error("Redo request failed");
  return res.data;
}

export async function transferEssTask(
  taskId: string,
  body: EssTaskTransfer,
): Promise<EssTaskItem> {
  const res = await apiClient<EssTaskItem>(`/ess/tasks/${taskId}/transfer`, {
    method: "POST",
    body,
  });
  if (!res.data) throw new Error("Transfer failed");
  return res.data;
}
