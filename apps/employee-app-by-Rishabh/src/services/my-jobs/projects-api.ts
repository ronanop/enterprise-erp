import { apiClient } from "@/services/api-client";
import type { ProjectMyJob } from "./types";

function asArray<T>(data: T[] | T | null | undefined): T[] {
  if (Array.isArray(data)) return data;
  if (data == null) return [];
  return [data];
}

export async function listProjectMyJobs(): Promise<ProjectMyJob[]> {
  const res = await apiClient<ProjectMyJob[]>("/projects/my-jobs", {
    query: { page_size: "200" },
  });
  return asArray(res.data);
}
