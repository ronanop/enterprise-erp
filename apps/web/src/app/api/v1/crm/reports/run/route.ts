import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Coolify / Node max; CRM opportunity reports can exceed the default ~30s rewrite. */
export const maxDuration = 180;

function upstreamBase(): string {
  const explicit = process.env.API_INTERNAL_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const publicApi = process.env.NEXT_PUBLIC_API_URL?.trim() || "";
  if (publicApi && !publicApi.startsWith("/")) {
    return publicApi.replace(/\/api\/v1\/?$/, "").replace(/\/+$/, "");
  }
  return "http://127.0.0.1:8000";
}

/**
 * CRM report run bypasses Next's default rewrite proxy (~30s hang →
 * "Server error while saving") when opportunity Current Stage enrichment is heavy.
 */
export async function POST(req: NextRequest) {
  const url = `${upstreamBase()}/api/v1/crm/reports/run`;
  const headers = new Headers();
  const auth = req.headers.get("authorization");
  const cookie = req.headers.get("cookie");
  if (auth) headers.set("authorization", auth);
  if (cookie) headers.set("cookie", cookie);
  headers.set("accept", "application/json");
  headers.set("content-type", "application/json");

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
