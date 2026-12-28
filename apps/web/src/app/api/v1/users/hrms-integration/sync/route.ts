import { NextRequest, NextResponse } from "next/server";

import {
  buildUpstreamAuthHeaders,
  upstreamApiBase,
} from "@/lib/upstream-api-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Coolify / Vercel-style max; local Node ignores but documents intent. */
export const maxDuration = 300;

/**
 * Long-running HRMS sync bypasses Next's default rewrite proxy (which resets
 * around ~30s with "socket hang up" → UI shows "Server error while saving").
 */
export async function POST(req: NextRequest) {
  const url = `${upstreamApiBase()}/api/v1/users/hrms-integration/sync`;
  const headers = buildUpstreamAuthHeaders(req, {
    contentType: "application/json",
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 280_000);
  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers,
      body: await req.text(),
      signal: controller.signal,
      cache: "no-store",
    });
    const body = await upstream.arrayBuffer();
    return new NextResponse(body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") || "application/json",
      },
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    return NextResponse.json(
      {
        success: false,
        message: timedOut
          ? "HRMS sync timed out after 4+ minutes. Try again; incremental sync should be faster."
          : "Failed to reach API for HRMS sync.",
      },
      { status: timedOut ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
