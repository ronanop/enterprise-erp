import { NextRequest, NextResponse } from "next/server";

import {
  buildUpstreamAuthHeaders,
  upstreamApiBase,
} from "@/lib/upstream-api-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Attachment decides (base64 PDF) often exceed Next's default ~30s rewrite. */
export const maxDuration = 180;

/**
 * My Jobs decide (BOQ/SOW attach) bypasses Next's default rewrite proxy
 * (~30s hang → ClientDisconnect → "Server error while saving").
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ taskId: string }> },
) {
  const { taskId } = await ctx.params;
  const url = `${upstreamApiBase()}/api/v1/crm/my-jobs/${encodeURIComponent(taskId)}/decide`;
  const headers = buildUpstreamAuthHeaders(req, {
    contentType: "application/json",
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 160_000);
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
          ? "Submitting this attachment took too long. Try a smaller PDF or retry."
          : "Could not reach the API to submit this job. Try again.",
        errors: [],
      },
      { status: timedOut ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
