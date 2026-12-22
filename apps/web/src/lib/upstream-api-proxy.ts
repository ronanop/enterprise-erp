import type { NextRequest } from "next/server";

/** Resolve FastAPI origin for Next.js long-running route proxies. */
export function upstreamApiBase(): string {
  const explicit = process.env.API_INTERNAL_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const publicApi = process.env.NEXT_PUBLIC_API_URL?.trim() || "";
  if (publicApi && !publicApi.startsWith("/")) {
    return publicApi.replace(/\/api\/v1\/?$/, "").replace(/\/+$/, "");
  }
  return "http://127.0.0.1:8000";
}

/**
 * Auth + session-binding headers for upstream fetch.
 *
 * Node's fetch injects its own User-Agent when omitted; with
 * ACCESS_BIND_USER_AGENT that mismatches the browser session and returns
 * "Session binding mismatch — please sign in again".
 */
export function buildUpstreamAuthHeaders(
  req: NextRequest,
  opts?: { contentType?: string },
): Headers {
  const headers = new Headers();
  const auth = req.headers.get("authorization");
  const cookie = req.headers.get("cookie");
  if (auth) headers.set("authorization", auth);
  if (cookie) headers.set("cookie", cookie);

  // Always set UA (even empty) so undici does not substitute "node".
  headers.set("user-agent", req.headers.get("user-agent") ?? "");

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    headers.set("x-forwarded-for", xff);
  } else {
    const realIp = req.headers.get("x-real-ip");
    if (realIp) headers.set("x-forwarded-for", realIp);
  }

  headers.set("accept", "application/json");
  if (opts?.contentType) {
    headers.set("content-type", opts.contentType);
  }
  return headers;
}
