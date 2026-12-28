import { NextRequest, NextResponse } from "next/server";

import {
  buildUpstreamAuthHeaders,
  upstreamApiBase,
} from "@/lib/upstream-api-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Coolify / Node max; CRM opportunity reports can exceed the default ~30s rewrite. */
export const maxDuration = 180;

/**
 * CRM report run bypasses Next's default rewrite proxy (~30s hang →
 * "Server error while saving") when opportunity Current Stage enrichment is heavy.
 */
export async function POST(req: NextRequest) {
  const url = `${upstreamApiBase()}/api/v1/crm/reports/run`;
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
          ? "This report took too long to generate. Try fewer columns or filters, then retry."
          : "Could not reach the API to run this report. Try again.",
        errors: [],
      },
      { status: timedOut ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
