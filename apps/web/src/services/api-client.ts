import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getRequestAccessToken,
  isAccessTokenExpired,
  redirectToLogin,
  setTokens,
} from "@/lib/auth";
import { clampListPageSize, rewriteHrmsApiPath } from "@/lib/hrms-api";
import { env, getApiUrl, resolveApiUrl, setApiUrl } from "@/utils/env";
import type { ApiResponse, ErrorResponse, TokenData, UserProfile } from "@/types/api";

/** Rewrite technical / permission / infra errors into plain language for toasts and forms. */
export function humanizeUserError(
  message: string,
  opts?: { status?: number; fallback?: string },
): string {
  const fallback =
    (opts?.fallback || "").trim() || "Something went wrong. Try again.";
  const msg = (message || "").trim();
  if (!msg) return fallback;

  const status = opts?.status;
  const lower = msg.toLowerCase();

  // Login / credential failures are also 401 — do not call those "session expired".
  if (
    lower.includes("invalid credentials") ||
    lower.includes("invalid email") ||
    lower.includes("invalid password") ||
    lower.includes("incorrect password") ||
    lower.includes("wrong password") ||
    lower.includes("captcha verification failed")
  ) {
    if (lower.includes("captcha")) {
      return "CAPTCHA verification failed. Try again.";
    }
    return "Invalid email, employee code, or password.";
  }

  if (
    status === 401 ||
    lower === "unauthorized" ||
    lower.includes("session expired") ||
    lower.includes("not authenticated")
  ) {
    return "Your session expired. Sign in again.";
  }

  // Org-scope 403s are not RBAC problems — say so instead of "ask an admin to grant access".
  if (/(company|branch) scope mismatch|no access to this (company|branch)|company context required/.test(lower)) {
    return "This record belongs to a different company or branch than the one you're working in. Switch company from the top-left selector and try again.";
  }

  if (
    status === 403 ||
    lower.includes("missing permission") ||
    lower === "forbidden" ||
    /^[a-z0-9_.:-]+:[a-z0-9_-]+$/i.test(msg)
  ) {
    if (
      lower.includes("don't have") ||
      lower.includes("do not have") ||
      lower.includes("ask an admin")
    ) {
      return msg;
    }
    return "You don't have permission to do this. Ask an admin to grant access.";
  }

  if (lower.includes("cannot reach the api") || lower.includes("failed to fetch")) {
    return "Cannot reach the server. Check your connection and try again.";
  }

  if (lower.includes("timed out") || lower.includes("timeout")) {
    return "The request timed out. Try again in a moment.";
  }

  if (lower.includes("invalid api response") || lower.includes("unexpected response")) {
    return "The server returned an unexpected response. Try again.";
  }

  if (lower.includes("internal server error")) {
    return "Something went wrong on the server. Try again in a moment.";
  }

  if (lower.includes("database") && lower.includes("unavailable")) {
    return "The system is temporarily unavailable. Try again in a moment.";
  }

  if (lower.includes("returned no id") || lower.includes("did not return an id")) {
    return "Save didn't complete correctly. Refresh and try again.";
  }

  if (lower.includes("invalid template response") || lower.includes("invalid assign response") || lower.includes("invalid return response")) {
    return "Save didn't complete correctly. Refresh and try again.";
  }

  if (lower.includes("data url")) {
    return "The uploaded file isn't valid. Choose the file again and retry.";
  }

  if (/\buuid\b/i.test(msg) && /(required|must be)/i.test(msg)) {
    return "Select a valid record and try again.";
  }

  if (/(to (the )?database|to storage)\b/i.test(msg)) {
    return fallback === "Something went wrong. Try again."
      ? "Couldn't save. Try again."
      : fallback;
  }

  if (
    /^(failed|error|request failed|save failed|action failed|delete failed|create failed|update failed|import failed|submit failed)$/i.test(
      msg,
    )
  ) {
    return fallback;
  }

  // Keep already-clear validation / business messages.
  return msg;
}

export class ApiClientError extends Error {
  /** Original server/client message before humanization (for permission matching). */
  public readonly rawMessage: string;

  constructor(
    message: string,
    public readonly status: number,
    public readonly errors: string[] = [],
  ) {
    super(humanizeUserError(message, { status }));
    this.name = "ApiClientError";
    this.rawMessage = message;
  }
}

/**
 * User-facing error text for toasts and inline form errors.
 * Prefer this over raw `err.message` so permission codes and infra jargon never show.
 */
export function formatApiError(err: unknown, fallback: string): string {
  const safeFallback =
    (fallback || "").trim() || "Something went wrong. Try again.";

  if (err instanceof ApiClientError) {
    const detail =
      err.errors.length > 0
        ? err.errors.filter((e) => e && !/missing permission/i.test(e)).join("; ")
        : "";
    // Message is already humanized in the constructor; append soft validation detail only when useful.
    if (detail && detail.length < 180 && !/traceback|sqlalchemy|psycopg/i.test(detail)) {
      const combined = `${err.message} (${detail})`;
      return humanizeUserError(combined, { status: err.status, fallback: safeFallback });
    }
    return err.message || safeFallback;
  }
  if (err instanceof Error && err.message.trim()) {
    return humanizeUserError(err.message, { fallback: safeFallback });
  }
  return safeFallback;
}

/** Alias — use in HR UI catch blocks. */
export function toUserMessage(err: unknown, fallback: string): string {
  return formatApiError(err, fallback);
}

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  auth?: boolean;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Abort the request after this many ms (biometric download can exceed default). */
  timeoutMs?: number;
  /**
   * Override API base for this call (e.g. direct :8000 for long ZK pulls that
   * time out through the Next.js rewrite proxy).
   */
  baseUrl?: string;
  /** Internal: skip one refresh retry to avoid loops. */
  _retried?: boolean;
  /** Internal: skip one API-base failover retry. */
  _apiFailover?: boolean;
  /**
   * Internal: omit Authorization header so a valid HttpOnly access cookie can
   * authenticate after a stale/invalid bearer caused 401 (avoids surprise logout).
   */
  _cookieOnly?: boolean;
};

function buildUrl(
  path: string,
  query?: RequestOptions["query"],
  baseUrl: string = getApiUrl(),
): string {
  const resolved = rewriteHrmsApiPath(path);
  const clamped = clampListPageSize(resolved, query);
  const base = `${baseUrl}${resolved}`;
  if (!clamped) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(clamped)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

let refreshInFlight: Promise<boolean> | null = null;
let apiBaseReady: Promise<string> | null = null;
const getInflight = new Map<string, Promise<ApiResponse<unknown>>>();

/** Global in-flight cap so dashboard Promise.all fans do not stampede nginx/API limits. */
const MAX_INFLIGHT_REQUESTS = 10;
let inflightRequests = 0;
const requestWaitQueue: Array<() => void> = [];

async function withRequestSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflightRequests >= MAX_INFLIGHT_REQUESTS) {
    await new Promise<void>((resolve) => {
      requestWaitQueue.push(resolve);
    });
  }
  inflightRequests += 1;
  try {
    return await fn();
  } finally {
    inflightRequests -= 1;
    const next = requestWaitQueue.shift();
    if (next) next();
  }
}

function ensureApiBase(): Promise<string> {
  if (!apiBaseReady) {
    apiBaseReady = resolveApiUrl().catch(() => getApiUrl());
  }
  return apiBaseReady;
}

async function failoverApiBase(): Promise<void> {
  const before = getApiUrl();
  const resolved = await resolveApiUrl(true);
  if (resolved === before && env.apiUrlFallback !== before) {
    setApiUrl(env.apiUrlFallback);
  }
  apiBaseReady = Promise.resolve(getApiUrl());
}

async function tryRefreshAccessToken(options?: { force?: boolean }): Promise<boolean> {
  // When force=true (after a 401), do not trust a still-unexpired memory bearer —
  // password change / session revoke leaves a live JWT pointing at a dead session.
  if (!options?.force && getAccessToken() && !isAccessTokenExpired()) {
    return true;
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        await ensureApiBase();

        const postRefresh = async (body: Record<string, string>) => {
          const response = await fetch(buildUrl("/auth/refresh"), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(body),
            credentials: "include",
            cache: "no-store",
          });
          const payload = (await response.json()) as ApiResponse<TokenData> | ErrorResponse;
          if (!response.ok || payload.success === false || !payload.data?.access_token) {
            return false;
          }
          setTokens(payload.data.access_token, payload.data.refresh_token);
          return true;
        };

        // Cookie-first. A stale in-memory refresh_token must NOT override the
        // HttpOnly cookie — the API used to prefer body, and refresh rotation
        // + reuse detection then revoked the whole session (surprise logout).
        if (await postRefresh({})) {
          return true;
        }
        const refreshToken = getRefreshToken();
        if (refreshToken) {
          return postRefresh({ refresh_token: refreshToken });
        }
        return false;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }

  return refreshInFlight;
}

/**
 * Foundation HTTP client for all API communication.
 * UI must never access the database directly (DG-01).
 */
export async function apiClient<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const method = (options.method ?? "GET").toUpperCase();
  const coalesce =
    method === "GET" && !options._retried && !options._apiFailover;
  const coalesceKey = coalesce
    ? `${getApiUrl()}|${rewriteHrmsApiPath(path)}|${JSON.stringify(
      clampListPageSize(rewriteHrmsApiPath(path), options.query) ?? {},
    )}`
    : null;
  if (coalesceKey) {
    const existing = getInflight.get(coalesceKey);
    if (existing) return existing as Promise<ApiResponse<T>>;
  }

  const pending = withRequestSlot(() => apiClientExecute<T>(path, options));
  if (coalesceKey) {
    getInflight.set(coalesceKey, pending as Promise<ApiResponse<unknown>>);
    void pending
      .finally(() => {
        getInflight.delete(coalesceKey);
      })
      .catch(() => undefined);
  }
  return pending;
}

async function apiClientExecute<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const {
    body,
    headers,
    auth = true,
    query,
    timeoutMs,
    baseUrl,
    _retried,
    _apiFailover,
    _cookieOnly,
    signal: outerSignal,
    ...rest
  } = options;
  // Prefer a non-expired bearer; otherwise omit so HttpOnly cookie can authenticate.
  if (auth && !_retried && !_cookieOnly && isAccessTokenExpired(getAccessToken())) {
    await tryRefreshAccessToken();
  }
  const token = auth && !_cookieOnly ? getRequestAccessToken() : null;
  const sentBearer = Boolean(token);

  if (!baseUrl) {
    await ensureApiBase();
  }

  const controller =
    typeof timeoutMs === "number" && timeoutMs > 0 ? new AbortController() : null;
  const timer =
    controller != null
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : null;
  const signal = controller?.signal ?? outerSignal;

  let response: Response;
  try {
    response = await fetch(buildUrl(path, query, baseUrl ? baseUrl.replace(/\/+$/, "") : getApiUrl()), {
      ...rest,
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "include",
      cache: "no-store",
    });
  } catch (err) {
    if (timer != null) window.clearTimeout(timer);
    if (controller?.signal.aborted) {
      throw new ApiClientError(
        `Request timed out after ${timeoutMs}ms`,
        0,
      );
    }
    if (!_apiFailover) {
      await failoverApiBase();
      return apiClient<T>(path, { ...options, _apiFailover: true });
    }
    throw new ApiClientError(
      "Cannot reach the API. Confirm the backend is running on port 8000.",
      0,
    );
  }
  if (timer != null) window.clearTimeout(timer);

  let payload: ApiResponse<T> | ErrorResponse;
  try {
    payload = (await response.json()) as ApiResponse<T> | ErrorResponse;
  } catch {
    throw new ApiClientError("Invalid API response", response.status);
  }

  if (auth && response.status === 401 && !_retried) {
    const refreshed = await tryRefreshAccessToken({ force: true });
    if (refreshed) {
      return apiClient<T>(path, { ...options, _retried: true, _cookieOnly: false });
    }
    // Stale/invalid bearer shadows a still-valid HttpOnly cookie — retry cookie-only.
    if (sentBearer && !_cookieOnly) {
      return apiClient<T>(path, { ...options, _retried: true, _cookieOnly: true });
    }
    // Refresh failed and there is no bearer to strip — session is gone.
    clearTokens();
  }

  if (!response.ok || payload.success === false) {
    const errorPayload = payload as ErrorResponse;
    // After a refresh/cookie-only retry still 401, drop the client session.
    if (auth && response.status === 401 && _retried) {
      clearTokens();
    }
    throw new ApiClientError(
      errorPayload.message ?? "API request failed",
      response.status,
      errorPayload.errors ?? [],
    );
  }

  return payload as ApiResponse<T>;
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as ErrorResponse;
    return payload.message ?? "API request failed";
  } catch {
    return "API request failed";
  }
}

/** Multipart upload. Do not set Content-Type - the browser must supply the boundary. */
export async function apiUpload<T>(
  path: string,
  formData: FormData,
  options: { _retried?: boolean; _apiFailover?: boolean } = {},
): Promise<ApiResponse<T>> {
  return withRequestSlot(() => apiUploadUnqueued(path, formData, options));
}

async function apiUploadUnqueued<T>(
  path: string,
  formData: FormData,
  options: { _retried?: boolean; _apiFailover?: boolean } = {},
): Promise<ApiResponse<T>> {
  if (!options._retried && isAccessTokenExpired(getAccessToken())) {
    await tryRefreshAccessToken();
  }
  const token = getRequestAccessToken();
  await ensureApiBase();
  let response: Response;
  try {
    response = await fetch(buildUrl(path), {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    if (!options._apiFailover) {
      await failoverApiBase();
      return apiUploadUnqueued<T>(path, formData, { ...options, _apiFailover: true });
    }
    throw new ApiClientError(
      "Cannot reach the API. Confirm the backend is running on port 8000.",
      0,
    );
  }

  if (response.status === 401 && !options._retried) {
    const refreshed = await tryRefreshAccessToken({ force: true });
    if (refreshed) {
      return apiUploadUnqueued<T>(path, formData, { _retried: true });
    }
    clearTokens();
  }

  let payload: ApiResponse<T> | ErrorResponse;
  try {
    payload = (await response.json()) as ApiResponse<T> | ErrorResponse;
  } catch {
    throw new ApiClientError("Invalid API response", response.status);
  }

  if (!response.ok || payload.success === false) {
    const errorPayload = payload as ErrorResponse;
    throw new ApiClientError(
      errorPayload.message ?? "API request failed",
      response.status,
      errorPayload.errors ?? [],
    );
  }
  return payload as ApiResponse<T>;
}

export type BlobFetchResult =
  | { kind: "legacy"; externalUrl: string }
  | { kind: "file"; blob: Blob; contentType: string; filename: string };

export async function apiGetBlob(
  path: string,
  query?: RequestOptions["query"],
  options: { _retried?: boolean; _apiFailover?: boolean; baseUrl?: string; timeoutMs?: number } = {},
): Promise<BlobFetchResult> {
  const token = getAccessToken();
  await ensureApiBase();
  const base = options.baseUrl ? options.baseUrl.replace(/\/+$/, "") : getApiUrl();
  const timeoutMs = options.timeoutMs ?? 45_000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetch(buildUrl(path, query, base), {
        method: "GET",
        headers: {
          Accept: "application/pdf,image/jpeg,image/png,application/json,*/*",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ApiClientError(
          "Document download timed out. Please try again.",
          0,
        );
      }
      if (!options._apiFailover) {
        await failoverApiBase();
        return apiGetBlob(path, query, { ...options, _apiFailover: true });
      }
      throw new ApiClientError(
        "Cannot reach the API. Confirm the backend is running on port 8000.",
        0,
      );
    }

    if (response.status === 401 && !options._retried) {
      const refreshed = await tryRefreshAccessToken({ force: true });
      if (refreshed) {
        return apiGetBlob(path, query, { ...options, _retried: true });
      }
      clearTokens();
      throw new ApiClientError(await parseErrorMessage(response), 401);
    }

    if (!response.ok) {
      throw new ApiClientError(await parseErrorMessage(response), response.status);
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      const payload = (await response.json()) as ApiResponse<{
        is_legacy?: boolean;
        external_url?: string;
      }>;
      const url = payload.data?.external_url;
      if (payload.data?.is_legacy && url) {
        return { kind: "legacy", externalUrl: url };
      }
      throw new ApiClientError(payload.message ?? "Document is not available for preview", 400);
    }

    let blob: Blob;
    try {
      blob = await response.blob();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ApiClientError(
          "Document download timed out. Please try again.",
          0,
        );
      }
      throw err;
    }
    const disposition = response.headers.get("content-disposition") || "";
    const match = /filename\*=UTF-8''([^;]+)|filename="([^"]+)"/i.exec(disposition);
    const filename = decodeURIComponent(match?.[1] || match?.[2] || "document");
    return {
      kind: "file",
      blob,
      contentType: response.headers.get("content-type") || blob.type || "application/octet-stream",
      filename,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export const healthService = {
  check: () => apiClient<Record<string, string>>("/health", { auth: false }),
};

export const authService = {
  /** `userId` is a work email or HRMS employee code. */
  login: (userId: string, password: string) =>
    apiClient<TokenData>(
      "/auth/login",
      {
        method: "POST",
        auth: false,
        // Send both keys: APIs that require `email` and clients that send `user_id`.
        body: { email: userId, user_id: userId, password },
      },
    ).then((res) => {
      if (res.data?.access_token) {
        setTokens(res.data.access_token, res.data.refresh_token ?? "");
      }
      return res;
    }),
  verifyMfa: (
    userId: string,
    otp: string,
    mfaChallengeToken: string,
    rememberDevice = true,
  ) =>
    apiClient<TokenData>("/auth/mfa/verify", {
      method: "POST",
      auth: false,
      body: {
        email: userId,
        user_id: userId,
        otp,
        mfa_challenge_token: mfaChallengeToken,
        remember_device: rememberDevice,
      },
    }).then((res) => {
      if (res.data?.access_token) {
        setTokens(res.data.access_token, res.data.refresh_token ?? "");
      }
      return res;
    }),
  resendMfa: (userId: string, mfaChallengeToken: string) =>
    apiClient<TokenData>("/auth/mfa/resend", {
      method: "POST",
      auth: false,
      body: {
        email: userId,
        user_id: userId,
        mfa_challenge_token: mfaChallengeToken,
      },
    }),
  me: () => apiClient<UserProfile>("/auth/me"),
  logout: async () => {
    try {
      await apiClient<null>("/auth/logout", { method: "POST" });
    } finally {
      clearTokens();
    }
  },
  forgotPassword: (userId: string) =>
    apiClient<null>("/auth/password/forgot", {
      method: "POST",
      auth: false,
      body: { user_id: userId },
    }),
  resetPassword: (token: string, newPassword: string) =>
    apiClient<null>("/auth/password/reset", {
      method: "POST",
      auth: false,
      body: { token, new_password: newPassword },
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    apiClient<TokenData>("/auth/password/change", {
      method: "POST",
      body: { current_password: currentPassword, new_password: newPassword },
    }).then((res) => {
      // Backend revokes the prior session and returns a fresh pair — must replace
      // in-memory bearer or the next /auth/me keeps the revoked session_id and 401s.
      if (res.data?.access_token) {
        setTokens(res.data.access_token, res.data.refresh_token);
      }
      return res;
    }),
};

export const contextService = {
  getContext: () =>
    apiClient<{
      tenant_id: string | null;
      user_id: string | null;
      company_id: string | null;
      branch_id: string | null;
      user_type?: string | null;
      all_companies?: boolean;
    }>("/auth/context"),
  listCompanies: () =>
    apiClient<
      Array<{
        id: string;
        company_code: string;
        company_name: string;
        legal_name?: string;
        status?: string;
      }>
    >("/auth/context/companies"),
  listBranches: (companyId: string) =>
    apiClient<OrgBranchOption[]>("/auth/context/branches", {
      query: { company_id: companyId },
    }),
  switchContext: (body: {
    company_id?: string | null;
    branch_id?: string | null;
    all_companies?: boolean;
  }) =>
    apiClient<{ company_id: string | null; branch_id: string | null; all_companies?: boolean }>(
      "/auth/context/switch",
      {
        method: "POST",
        body: {
          company_id: body.company_id ?? null,
          branch_id: body.branch_id ?? null,
          all_companies: body.all_companies ?? false,
        },
      },
    ),
};

export type ListQuery = Record<string, string | number | boolean | null | undefined>;

export const resourceService = {
  list: <T = Record<string, unknown>>(apiPath: string, query?: ListQuery) =>
    apiClient<T[] | T>(apiPath, { method: "GET", query }),

  get: <T = Record<string, unknown>>(apiPath: string, id: string) =>
    apiClient<T>(`${apiPath}/${id}`, { method: "GET" }),

  create: <T = Record<string, unknown>>(apiPath: string, body: unknown) =>
    apiClient<T>(apiPath, { method: "POST", body }),

  update: <T = Record<string, unknown>>(apiPath: string, id: string, body: unknown) =>
    apiClient<T>(`${apiPath}/${id}`, { method: "PATCH", body }),

  delete: <T = null>(apiPath: string, id: string) =>
    apiClient<T>(`${apiPath}/${id}`, { method: "DELETE" }),

  /** POST `/{apiPath}/{id}/{action}` - e.g. submit, approve, post, reverse */
  action: <T = Record<string, unknown>>(
    apiPath: string,
    id: string,
    action: string,
    body?: unknown,
  ) =>
    apiClient<T>(`${apiPath}/${id}/${action}`, {
      method: "POST",
      body: body ?? {},
    }),
};

/** Download a binary/file endpoint (CSV/PDF export). */
export async function downloadApiFile(
  path: string,
  query?: Record<string, string | number | boolean | null | undefined>,
  fallbackName = "export.bin",
  _retried = false,
  _apiFailover = false,
): Promise<void> {
  const token = getAccessToken();
  await ensureApiBase();
  let response: Response;
  try {
    response = await fetch(buildUrl(path, query), {
      method: "GET",
      headers: {
        Accept: "*/*",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      cache: "no-store",
    });
  } catch {
    if (!_apiFailover) {
      await failoverApiBase();
      return downloadApiFile(path, query, fallbackName, _retried, true);
    }
    throw new ApiClientError(
      "Cannot reach the API. Confirm the backend is running on port 8000.",
      0,
    );
  }

  if (response.status === 401 && !_retried) {
    const refreshed = await tryRefreshAccessToken({ force: true });
    if (refreshed) {
      return downloadApiFile(path, query, fallbackName, true, _apiFailover);
    }
    clearTokens();
    throw new ApiClientError("Session expired. Please sign in again.", 401);
  }

  if (!response.ok) {
    let message = "Download failed";
    try {
      const payload = (await response.json()) as ErrorResponse;
      message = payload.message ?? message;
    } catch {
      /* ignore */
    }
    throw new ApiClientError(message, response.status);
  }
  const blob = await response.blob();
  const cd = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(cd);
  const filename = match?.[1] ?? fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
