import { apiClient } from "@/services/api-client";

const BASE = "/ess/admin";

export type EssAdminDashboard = {
  punches_today: number;
  open_leave_requests: number;
  open_wfh_requests: number;
  open_attendance_corrections: number;
  published_feed_posts: number;
  active_stories: number;
  active_device_tokens: number;
  feature_flags: Record<string, boolean>;
};

export type EssAdminPage<T> = {
  items: T[];
  total: number;
  page: number;
  page_size: number;
};

export type EssAdminAttendanceRow = {
  id: string;
  employee_code: string;
  employee_name: string;
  attendance_date: string;
  check_in_at: string | null;
  check_out_at: string | null;
  attendance_status: string;
  source: string;
  updated_at: string | null;
};

export type EssAdminLeaveRow = {
  id: string;
  kind: string;
  employee_code: string;
  employee_name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  document_number: string | null;
  reason: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type EssAdminFeedPost = {
  id: string;
  status: string;
  caption: string;
  author_employee_code: string | null;
  author_name: string | null;
  like_count: number;
  comment_count: number;
  created_at: string | null;
};

export type EssAdminFeedLike = {
  id: string;
  post_id: string;
  employee_id: string;
  employee_name: string;
  employee_code: string;
  created_at: string | null;
};

export type EssAdminStory = {
  id: string;
  status: string;
  author_employee_code: string | null;
  author_name: string | null;
  expires_at: string | null;
  created_at: string | null;
};

export type EssAdminFeatureFlags = {
  flags: { key: string; enabled: boolean; label: string }[];
  defaults: Record<string, boolean>;
};

export type EssAdminDeviceToken = {
  id: string;
  user_email: string | null;
  platform: string;
  is_active: boolean;
  token_suffix: string;
  updated_at: string | null;
};

export type EssIntegrationResource = {
  id: string;
  method: string;
  path: string;
  description: string;
  filters: string[];
  fields: string[];
  incremental: boolean;
};

export type EssAdminIntegration = {
  has_api_key: boolean;
  api_key_masked: string;
  tenant_id: string;
  base_path: string;
  auth_header: string;
  tenant_header: string;
  tenant_header_required: boolean;
  response_envelope: Record<string, string>;
  sync_guidance: string[];
  endpoints: string[];
  resources: EssIntegrationResource[];
  api_key?: string;
  message?: string;
};

export type EssAdminIntegrationTest = {
  ok: boolean;
  health: {
    ok: boolean;
    tenant_id: string;
    service: string;
    checked_at: string;
  };
  sample: {
    punches_today: number;
    open_leave_requests: number;
  };
  hint: string;
};

function unwrap<T>(res: { data?: T | null }): T {
  if (res.data == null) throw new Error("Empty API response");
  return res.data;
}

export async function loadEssAdminDashboard(): Promise<EssAdminDashboard> {
  return unwrap(await apiClient<EssAdminDashboard>(`${BASE}/dashboard`));
}

export async function loadEssAdminAttendance(query?: {
  page?: number;
  page_size?: number;
  from_date?: string;
  to_date?: string;
}): Promise<EssAdminPage<EssAdminAttendanceRow>> {
  return unwrap(
    await apiClient<EssAdminPage<EssAdminAttendanceRow>>(`${BASE}/attendance`, { query }),
  );
}

export async function loadEssAdminLeaveRequests(query?: {
  kind?: string;
  page?: number;
  page_size?: number;
  status?: string;
}): Promise<EssAdminPage<EssAdminLeaveRow>> {
  return unwrap(
    await apiClient<EssAdminPage<EssAdminLeaveRow>>(`${BASE}/leave-requests`, { query }),
  );
}

export async function approveEssAdminLeave(id: string): Promise<{ id: string; status: string }> {
  return unwrap(
    await apiClient<{ id: string; status: string }>(`${BASE}/leave-requests/${id}/approve`, {
      method: "POST",
    }),
  );
}

export async function rejectEssAdminLeave(id: string): Promise<{ id: string; status: string }> {
  return unwrap(
    await apiClient<{ id: string; status: string }>(`${BASE}/leave-requests/${id}/reject`, {
      method: "POST",
    }),
  );
}

export async function loadEssAdminFeedPosts(query?: {
  page?: number;
  page_size?: number;
}): Promise<EssAdminPage<EssAdminFeedPost>> {
  return unwrap(await apiClient<EssAdminPage<EssAdminFeedPost>>(`${BASE}/feed/posts`, { query }));
}

export async function hideEssAdminFeedPost(id: string): Promise<{ id: string; status: string }> {
  return unwrap(
    await apiClient<{ id: string; status: string }>(`${BASE}/feed/posts/${id}/hide`, {
      method: "POST",
    }),
  );
}

export async function loadEssAdminFeedPostLikes(
  postId: string,
): Promise<EssAdminFeedLike[]> {
  return unwrap(
    await apiClient<EssAdminFeedLike[]>(`${BASE}/feed/posts/${postId}/likes`),
  );
}

export async function loadEssAdminStories(query?: {
  page?: number;
  page_size?: number;
}): Promise<EssAdminPage<EssAdminStory>> {
  return unwrap(await apiClient<EssAdminPage<EssAdminStory>>(`${BASE}/stories`, { query }));
}

export async function hideEssAdminStory(id: string): Promise<{ id: string; status: string }> {
  return unwrap(
    await apiClient<{ id: string; status: string }>(`${BASE}/stories/${id}/hide`, {
      method: "POST",
    }),
  );
}

export async function loadEssAdminFeatureFlags(): Promise<EssAdminFeatureFlags> {
  return unwrap(await apiClient<EssAdminFeatureFlags>(`${BASE}/feature-flags`));
}

export async function saveEssAdminFeatureFlags(
  flags: Record<string, boolean>,
): Promise<EssAdminFeatureFlags> {
  return unwrap(
    await apiClient<EssAdminFeatureFlags>(`${BASE}/feature-flags`, {
      method: "PUT",
      body: { flags },
    }),
  );
}

export type EssFaceSettingsField = {
  key: string;
  label: string;
  type: "bool" | "float" | "int" | string;
  help?: string;
  min?: number;
  max?: number;
  step?: number;
};

export type EssFaceNearMiss = {
  at?: string;
  employee_id?: string;
  score?: number;
  threshold?: number;
  action?: string;
};

export type EssAdminFaceSettings = {
  effective: Record<string, boolean | number>;
  overrides: Record<string, boolean | number>;
  defaults: Record<string, boolean | number>;
  fields: EssFaceSettingsField[];
  updated_at?: string | null;
  near_misses?: EssFaceNearMiss[];
};

export async function loadEssAdminFaceSettings(): Promise<EssAdminFaceSettings> {
  return unwrap(await apiClient<EssAdminFaceSettings>(`${BASE}/face-settings`));
}

export async function saveEssAdminFaceSettings(
  settings: Record<string, boolean | number>,
): Promise<EssAdminFaceSettings> {
  return unwrap(
    await apiClient<EssAdminFaceSettings>(`${BASE}/face-settings`, {
      method: "PUT",
      body: { settings },
    }),
  );
}

export async function loadEssAdminDeviceTokens(query?: {
  page?: number;
  page_size?: number;
}): Promise<EssAdminPage<EssAdminDeviceToken>> {
  return unwrap(
    await apiClient<EssAdminPage<EssAdminDeviceToken>>(`${BASE}/device-tokens`, { query }),
  );
}

export type EssAdminFeatureMapRow = {
  area: string;
  flag_key: string | null;
  mobile: string[];
  admin_href: string;
  admin_label: string;
  enabled: boolean;
};

export type EssAdminAppVersionPolicy = {
  min_version: string;
  latest_version: string;
  min_ios_build: string;
  min_android_version_code: string;
  min_web_build: string;
  force_web_update: boolean;
  ios_store_url: string;
  android_store_url: string;
  message: string;
  package_ios: string;
  package_android: string;
  source: string;
  note: string;
};

export type EssAdminAppSettings = {
  feature_map: EssAdminFeatureMapRow[];
  feature_flags: Record<string, boolean>;
  active_device_tokens: number;
  app_version: EssAdminAppVersionPolicy;
};

export type EssAdminTestNotificationResult = {
  user_id: string;
  user_email: string | null;
  title: string;
  body: string;
  tokens_considered: number;
  tokens_sent: number;
  results: {
    token_id: string;
    platform: string;
    token_suffix: string;
    ok: boolean;
    skipped?: boolean;
    provider?: string;
    detail?: string;
    provider_response?: unknown;
  }[];
  message: string;
};

export async function loadEssAdminAppSettings(): Promise<EssAdminAppSettings> {
  return unwrap(await apiClient<EssAdminAppSettings>(`${BASE}/app-settings`));
}

export async function sendEssAdminTestNotification(payload: {
  user_id?: string;
  email?: string;
  title?: string;
  body?: string;
}): Promise<EssAdminTestNotificationResult> {
  return unwrap(
    await apiClient<EssAdminTestNotificationResult>(`${BASE}/notifications/test`, {
      method: "POST",
      body: payload,
    }),
  );
}

export async function loadEssAdminIntegration(): Promise<EssAdminIntegration> {
  return unwrap(await apiClient<EssAdminIntegration>(`${BASE}/integration`));
}

export async function rotateEssAdminIntegrationKey(): Promise<EssAdminIntegration> {
  return unwrap(
    await apiClient<EssAdminIntegration>(`${BASE}/integration/rotate-key`, { method: "POST" }),
  );
}

export async function testEssAdminIntegration(): Promise<EssAdminIntegrationTest> {
  return unwrap(
    await apiClient<EssAdminIntegrationTest>(`${BASE}/integration/test`, { method: "POST" }),
  );
}
