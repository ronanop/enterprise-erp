import { getAccessToken } from "@/lib/auth";
import { ApiClientError, apiClient } from "@/services/api-client";
import { env } from "@/utils/env";

const API = "/incident-tickets/tickets";

export { ApiClientError };

export type IncidentTicket = {
  id: string;
  ticket_number: string;
  subject: string;
  description: string;
  category: string;
  priority: string;
  status: string;
  module_name: string | null;
  reporter_user_id: string;
  reporter_name: string | null;
  resolution_notes: string | null;
  source_id: string | null;
  start_time: string | null;
  completion_time: string | null;
  contact_email: string | null;
  contact_name: string | null;
  department_module: string | null;
  feedback: string | null;
  name_one: string | null;
  assigned_user_id: string | null;
  assigned_user_name: string | null;
  assigned_user_email: string | null;
  assigned_at: string | null;
  assigned_by: string | null;
  reply_message: string | null;
  solved_at: string | null;
  solved_by: string | null;
  company_id: string;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
};

export type IncidentAssigneeOption = {
  id: string;
  display_name: string;
  email: string;
  employee_code?: string | null;
};

export type IncidentTicketCreateInput = {
  subject: string;
  description: string;
  category?: string;
  priority?: string;
  module_name?: string | null;
  reporter_name?: string | null;
  source_id?: string | null;
  start_time?: string | null;
  completion_time?: string | null;
  contact_email?: string | null;
  contact_name?: string | null;
  department_module?: string | null;
  feedback?: string | null;
  name_one?: string | null;
};

export type IncidentTicketUpdateInput = {
  subject?: string;
  description?: string;
  category?: string;
  priority?: string;
  status?: string;
  module_name?: string | null;
  resolution_notes?: string | null;
  source_id?: string | null;
  start_time?: string | null;
  completion_time?: string | null;
  contact_email?: string | null;
  contact_name?: string | null;
  department_module?: string | null;
  feedback?: string | null;
  name_one?: string | null;
};

export function formatIncidentLabel(value: string | null | undefined): string {
  if (!value) return "—";
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export async function listIncidentTickets(query?: {
  q?: string;
  status?: string;
  priority?: string;
  category?: string;
  mine?: boolean;
  assigned_to_me?: boolean;
  page?: number;
  page_size?: number;
}): Promise<IncidentTicket[]> {
  const res = await apiClient<IncidentTicket[]>(API, {
    method: "GET",
    query: {
      q: query?.q,
      status: query?.status,
      priority: query?.priority,
      category: query?.category,
      mine: query?.mine ? true : undefined,
      assigned_to_me: query?.assigned_to_me ? true : undefined,
      page: query?.page ?? 1,
      page_size: query?.page_size ?? 200,
    },
  });
  return res.data ?? [];
}

export async function getIncidentTicket(id: string): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(`${API}/${id}`, { method: "GET" });
  if (!res.data) throw new ApiClientError("Incident ticket not found", 404);
  return res.data;
}

export async function createIncidentTicket(
  body: IncidentTicketCreateInput,
): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(API, { method: "POST", body });
  if (!res.data) throw new ApiClientError("Failed to create incident ticket", 500);
  return res.data;
}

export async function updateIncidentTicket(
  id: string,
  body: IncidentTicketUpdateInput,
): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(`${API}/${id}`, { method: "PATCH", body });
  if (!res.data) throw new ApiClientError("Failed to update incident ticket", 500);
  return res.data;
}

export async function deleteIncidentTicket(id: string): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(`${API}/${id}`, { method: "DELETE" });
  if (!res.data) throw new ApiClientError("Failed to delete incident ticket", 500);
  return res.data;
}

export async function listIncidentAssignees(): Promise<IncidentAssigneeOption[]> {
  const res = await apiClient<IncidentAssigneeOption[]>(`${API}/assignees`, { method: "GET" });
  return res.data ?? [];
}

export async function assignIncidentTicket(
  id: string,
  body: { assignee_user_id: string; note?: string | null },
): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(`${API}/${id}/assign`, {
    method: "POST",
    body,
  });
  if (!res.data) throw new ApiClientError("Failed to assign ticket", 500);
  return res.data;
}

export async function solveIncidentTicket(
  id: string,
  body: { reply_message: string; mark_solved?: boolean },
): Promise<IncidentTicket> {
  const res = await apiClient<IncidentTicket>(`${API}/${id}/solve`, {
    method: "POST",
    body: {
      reply_message: body.reply_message,
      mark_solved: body.mark_solved ?? true,
    },
  });
  if (!res.data) throw new ApiClientError("Failed to solve / reply ticket", 500);
  return res.data;
}

export type IncidentTicketImportResult = {
  created_count: number;
  error_count: number;
  created: IncidentTicket[];
  errors: Array<{ row: number; error: string }>;
};

async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function importIncidentTicketsExcel(
  file: File,
  reporterName?: string | null,
): Promise<IncidentTicketImportResult> {
  const name = file.name.toLowerCase();
  if (!name.endsWith(".xlsx") && !name.endsWith(".xlsm") && !name.endsWith(".xls")) {
    throw new ApiClientError("Please upload an Excel file (.xlsx)", 400);
  }
  const res = await apiClient<IncidentTicketImportResult>(`${API}/import-excel`, {
    method: "POST",
    body: {
      content_base64: await fileToBase64(file),
      reporter_name: reporterName || null,
    },
  });
  if (!res.data) throw new ApiClientError("Failed to import Excel", 500);
  return res.data;
}

export async function downloadIncidentImportTemplate(): Promise<void> {
  const token = getAccessToken();
  const response = await fetch(`${env.apiUrl}${API}/import-template.xlsx`, {
    method: "GET",
    headers: {
      Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new ApiClientError("Failed to download Excel template", response.status);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "incident-tickets-import-template.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
