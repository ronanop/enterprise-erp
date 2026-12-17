import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  getRequestAccessToken,
  isAccessTokenExpired,
  setTokens,
} from "@/lib/auth";
import { clearFaceVerified } from "@/lib/face-auth";
import { essUnreachableMessage, warmEssApi } from "@/lib/api-warmup";
import {
  FETCH_TIMEOUT_MS,
  UPLOAD_FETCH_TIMEOUT_MS,
  fetchWithRetry,
} from "@/lib/fetch-retry";

const UPLOAD_PATH_MARKERS = [
  "/ess/stories",
  "/ess/feed/posts",
  "/ess/documents",
  "/ess/tasks",
  "/photo",
  "/upload",
  "/crm/my-jobs",
  "/decide",
  "/procurement/scm",
];

function timeoutForPath(path: string): number {
  const lower = path.toLowerCase();
  if (UPLOAD_PATH_MARKERS.some((marker) => lower.includes(marker))) {
    return UPLOAD_FETCH_TIMEOUT_MS;
  }
  return FETCH_TIMEOUT_MS;
}
import { mockApi } from "@/data/mock-ess";
import type {
  ApiResponse,
  ErrorResponse,
  EssCompanyLookup,
  TokenData,
  UserProfile,
} from "@/types/api";
import { env } from "@/utils/env";

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly errors: string[] = [],
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  auth?: boolean;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Internal: skip one refresh retry to avoid loops. */
  _retried?: boolean;
};

function buildUrl(path: string, query?: RequestOptions["query"]): string {
  const base = `${env.apiUrl}${path}`;
  if (!query) return base;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

/** Outcome of a silent refresh attempt. */
export type RefreshSessionResult =
  | "valid"
  | "refreshed"
  | "rejected"
  | "unavailable";

let refreshInFlight: Promise<RefreshSessionResult> | null = null;

/**
 * Silent refresh using the persisted refresh token.
 * Access JWTs are long-lived in ESS prod; refresh still runs proactively so
 * sessions slide forward without bouncing users to login.
 */
async function tryRefreshAccessToken(): Promise<RefreshSessionResult> {
  if (getAccessToken() && !isAccessTokenExpired()) {
    return "valid";
  }

  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    return "rejected";
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const response = await fetch(buildUrl("/auth/refresh"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ refresh_token: refreshToken }),
          signal: controller.signal,
        });
        const text = await response.text();
        let payload: ApiResponse<TokenData> | ErrorResponse;
        try {
          payload = (
            text
              ? JSON.parse(text)
              : { success: false, message: "Empty API response" }
          ) as ApiResponse<TokenData> | ErrorResponse;
        } catch {
          return "unavailable";
        }
        if (
          !response.ok ||
          payload.success === false ||
          !payload.data?.access_token
        ) {
          // Dead refresh / revoked session — drop persisted tokens.
          if (response.status === 401 || response.status === 403) {
            await clearTokens();
            return "rejected";
          }
          return "unavailable";
        }
        await setTokens(
          payload.data.access_token,
          payload.data.refresh_token ?? undefined,
        );
        return "refreshed";
      } catch {
        return "unavailable";
      } finally {
        clearTimeout(timer);
        refreshInFlight = null;
      }
    })();
  }

  return refreshInFlight;
}

function refreshSucceeded(result: RefreshSessionResult): boolean {
  return result === "valid" || result === "refreshed";
}

export async function apiClient<T>(
  path: string,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const { body, headers, auth = true, query, _retried, ...rest } = options;

  if (auth && !_retried && isAccessTokenExpired(getAccessToken())) {
    await tryRefreshAccessToken();
  }

  const token = auth ? getRequestAccessToken() ?? getAccessToken() : null;

  let response: Response;
  try {
    response = await fetchWithRetry(
      buildUrl(path, query),
      {
        ...rest,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(headers as Record<string, string> | undefined),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { timeoutMs: timeoutForPath(path) },
    );
  } catch {
    void warmEssApi();
    throw new ApiClientError(essUnreachableMessage(), 0);
  }

  if (auth && response.status === 401 && !_retried) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshSucceeded(refreshed)) {
      return apiClient<T>(path, { ...options, _retried: true });
    }
  }

  const text = await response.text();
  let payload: ApiResponse<T> | ErrorResponse;
  try {
    payload = (
      text
        ? JSON.parse(text)
        : { success: false, message: "Empty API response" }
    ) as ApiResponse<T> | ErrorResponse;
  } catch {
    const preview = text.trim().slice(0, 120);
    const hint = preview.startsWith("<")
      ? "Server returned HTML (check API URL)."
      : preview || `HTTP ${response.status}`;
    throw new ApiClientError(`Invalid API response: ${hint}`, response.status);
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

export async function apiClientBytes(
  path: string,
  options: { _retried?: boolean } = {},
): Promise<Uint8Array> {
  if (!options._retried && isAccessTokenExpired(getAccessToken())) {
    await tryRefreshAccessToken();
  }
  const token = getRequestAccessToken() ?? getAccessToken();
  let response: Response;
  try {
    response = await fetchWithRetry(buildUrl(path), {
      method: "GET",
      headers: {
        Accept: "*/*",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch {
    void warmEssApi();
    throw new ApiClientError(essUnreachableMessage(), 0);
  }

  if (response.status === 401 && !options._retried) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshSucceeded(refreshed)) {
      return apiClientBytes(path, { _retried: true });
    }
  }

  if (!response.ok) {
    throw new ApiClientError(
      `Download failed (HTTP ${response.status})`,
      response.status,
    );
  }
  const buf = await response.arrayBuffer();
  return new Uint8Array(buf);
}

export const authService = {
  login: async (email: string, password: string) => {
    if (env.useMock) {
      try {
        const res = await mockApi.login(email, password);
        if (res.data?.access_token) {
          await setTokens(
            res.data.access_token,
            res.data.refresh_token ?? undefined,
          );
        }
        return res;
      } catch (err) {
        throw new ApiClientError(
          err instanceof Error ? err.message : "Login failed",
          400,
        );
      }
    }

    return apiClient<TokenData>("/auth/login", {
      method: "POST",
      auth: false,
      body: { email, password },
    }).then(async (res) => {
      if (res.data?.access_token) {
        await setTokens(
          res.data.access_token,
          res.data.refresh_token ?? undefined,
        );
      }
      return res;
    });
  },

  lookupCompany: (company_code: string) =>
    apiClient<EssCompanyLookup>("/auth/ess/company", {
      method: "POST",
      auth: false,
      body: { company_code },
    }),

  essLogin: async (body: {
    company_code: string;
    email: string;
    password: string;
    captcha_id?: string;
    captcha_answer?: string;
  }) =>
    apiClient<TokenData>("/auth/ess/login", {
      method: "POST",
      auth: false,
      body,
    }).then(async (res) => {
      if (res.data?.access_token) {
        await setTokens(
          res.data.access_token,
          res.data.refresh_token ?? undefined,
        );
      }
      return res;
    }),

  /** ESS mobile only — request email OTP (does not change ERP password). */
  essForgotPassword: async (body: {
    company_code: string;
    email: string;
  }) => {
    if (env.useMock) {
      try {
        return await mockApi.essForgotPassword(body.email);
      } catch (err) {
        throw new ApiClientError(
          err instanceof Error ? err.message : "Could not send reset code",
          400,
        );
      }
    }
    return apiClient<null>("/auth/ess/password/forgot", {
      method: "POST",
      auth: false,
      body,
    });
  },

  /** ESS mobile only — verify OTP and set new app password. */
  essResetPassword: async (body: {
    company_code: string;
    email: string;
    otp: string;
    new_password: string;
  }) => {
    if (env.useMock) {
      try {
        return await mockApi.essResetPassword(body);
      } catch (err) {
        throw new ApiClientError(
          err instanceof Error ? err.message : "Could not reset password",
          400,
        );
      }
    }
    return apiClient<null>("/auth/ess/password/reset", {
      method: "POST",
      auth: false,
      body,
    });
  },

  me: () =>
    env.useMock ? mockApi.meProfile() : apiClient<UserProfile>("/auth/me"),

  /** Force a silent refresh (e.g. cold start before first API call). */
  refreshSession: (): Promise<RefreshSessionResult> => tryRefreshAccessToken(),

  logout: async () => {
    try {
      if (env.useMock) {
        await mockApi.logout();
      } else {
        await apiClient<null>("/auth/logout", { method: "POST" });
      }
    } catch {
      // Offline / expired token - still sign out locally.
    } finally {
      await clearTokens();
      await clearFaceVerified();
    }
  },
};
