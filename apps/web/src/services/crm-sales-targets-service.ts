import { ApiClientError, apiClient } from "@/services/api-client";

const API = "/crm/sales-targets";

export type SalesTarget = {
  id: string;
  employee_id: string;
  employee_name: string | null;
  employee_code: string | null;
  fiscal_year: number;
  quarter: string;
  target_amount: string | number;
  notes: string | null;
  company_id: string;
  version: number;
};

export type SalesTargetComparison = {
  employee_id: string;
  employee_name: string | null;
  employee_code: string | null;
  fiscal_year: number;
  quarter: string;
  target_amount: string | number;
  achieved_amount: string | number;
  pipeline_amount: string | number;
  committed_amount: string | number;
  target_id: string | null;
};

function requireData<T>(data: T | null | undefined, fallback: string): T {
  if (data == null) throw new ApiClientError(fallback, 502);
  return data;
}

export async function listSalesTargets(params?: {
  fiscal_year?: number;
  quarter?: string;
}): Promise<SalesTarget[]> {
  const res = await apiClient<SalesTarget[]>(API, {
    method: "GET",
    query: {
      fiscal_year: params?.fiscal_year,
      quarter: params?.quarter,
    },
  });
  return requireData(res.data, "Sales targets returned no data");
}

export async function listSalesTargetComparison(params: {
  fiscal_year: number;
  quarter: string;
}): Promise<SalesTargetComparison[]> {
  const res = await apiClient<SalesTargetComparison[]>(`${API}/comparison`, {
    method: "GET",
    query: params,
  });
  return requireData(res.data, "Sales target comparison returned no data");
}

export async function upsertSalesTarget(body: {
  employee_id: string;
  fiscal_year: number;
  quarter: string;
  target_amount: number;
  notes?: string | null;
}): Promise<SalesTarget> {
  const res = await apiClient<SalesTarget>(API, {
    method: "PUT",
    body,
  });
  return requireData(res.data, "Upsert sales target returned no data");
}

export async function bulkUpsertSalesTargets(
  items: Array<{
    employee_id: string;
    fiscal_year: number;
    quarter: string;
    target_amount: number;
    notes?: string | null;
  }>,
): Promise<SalesTarget[]> {
  const res = await apiClient<SalesTarget[]>(`${API}/bulk`, {
    method: "POST",
    body: { items },
  });
  return requireData(res.data, "Bulk sales targets returned no data");
}

export async function deleteSalesTarget(targetId: string): Promise<void> {
  await apiClient<{ id: string }>(`${API}/${encodeURIComponent(targetId)}`, {
    method: "DELETE",
  });
}

/** Apr–Mar FY labeled by end calendar year. */
export function currentFiscalYear(d = new Date()): number {
  return d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear();
}
