import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Coolify / Vercel-style max; local Node ignores but documents intent. */
export const maxDuration = 300;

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
 * Long-running AR/AP Excel import bypasses Next's default rewrite proxy
 * (which resets around ~30s with "socket hang up").
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ kind: string }> },
) {
  const { kind } = await ctx.params;
  if (kind !== "receivables" && kind !== "payables") {
    return NextResponse.json(
      { success: false, message: "Unknown obligations kind" },
      { status: 404 },
    );
  }

  const url = `${upstreamBase()}/api/v1/finance/obligations/${kind}/import`;
  const headers = new Headers();
  const auth = req.headers.get("authorization");
  const cookie = req.headers.get("cookie");
  if (auth) headers.set("authorization", auth);
  if (cookie) headers.set("cookie", cookie);
  headers.set("accept", "application/json");
  headers.set("content-type", "application/json");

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
          ? "Import timed out after several minutes. Try a smaller sheet or split the file."
          : "Failed to reach API for obligations import.",
        errors: [],
      },
      { status: timedOut ? 504 : 502 },
    );
  } finally {
    clearTimeout(timer);
  }
}
