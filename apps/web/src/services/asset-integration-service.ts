import { apiClient } from "@/services/api-client";

const BASE = "/assets/integration";

export type AssetIntegrationResource = {
  id: string;
  method: string;
  path: string;
  description: string;
  filters: string[];
};

export type AssetIntegrationSettings = {
  tenant_id: string;
  base_path: string;
  has_api_key: boolean;
  api_key_masked: string;
  expires_at: string | null;
  ttl_days: number | null;
  expired: boolean;
  allowed_ttl_days: number[];
  auth_header: string;
  tenant_header: string;
  resources: AssetIntegrationResource[];
  notes: string[];
  api_key?: string;
  message?: string;
};

export type AssetIntegrationTest = {
  ok: boolean;
  health: Record<string, unknown>;
  sample_total: number;
  expires_at?: string | null;
  ttl_days?: number | null;
};

function unwrap<T>(res: { data?: T } | T): T {
  if (res && typeof res === "object" && "data" in (res as object)) {
    return (res as { data: T }).data;
  }
  return res as T;
}

export async function loadAssetIntegrationSettings(): Promise<AssetIntegrationSettings> {
  return unwrap(await apiClient<AssetIntegrationSettings>(`${BASE}/settings`));
}

export async function rotateAssetIntegrationKey(
  ttlDays: number,
): Promise<AssetIntegrationSettings> {
  return unwrap(
    await apiClient<AssetIntegrationSettings>(`${BASE}/rotate-key`, {
      method: "POST",
      body: { ttl_days: ttlDays },
    }),
  );
}

export async function testAssetIntegration(): Promise<AssetIntegrationTest> {
  return unwrap(
    await apiClient<AssetIntegrationTest>(`${BASE}/test`, { method: "POST" }),
  );
}
