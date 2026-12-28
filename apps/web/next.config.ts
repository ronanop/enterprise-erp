import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// Load monorepo root `.env` so NEXT_PUBLIC_* stays in one place with API settings.
const configDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(configDir, "../..");
loadEnvConfig(repoRoot);
loadEnvConfig(configDir);

/** LAN / Wi-Fi IPv4 hosts so `next dev` hydrates when opened via http://<lan-ip>:3000. */
function lanDevOrigins(): string[] {
  const hosts = new Set<string>(["localhost", "127.0.0.1"]);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family !== "IPv4" || net.internal) continue;
      hosts.add(net.address);
    }
  }
  return [...hosts];
}

/** Upstream for same-origin `/api/v1` rewrites (browser → Next → API). */
function resolveApiProxyTarget(): string {
  const explicit = process.env.API_INTERNAL_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  // Local `next dev`: derive from NEXT_PUBLIC_API_URL (e.g. http://localhost:8000/api/v1).
  const publicApi = process.env.NEXT_PUBLIC_API_URL?.trim() || "";
  if (publicApi && !publicApi.startsWith("/")) {
    const origin = publicApi.replace(/\/api\/v1\/?$/, "").replace(/\/+$/, "");
    if (origin) return origin;
  }

  // Docker Compose sets API_INTERNAL_URL=http://api:8000; this is a last-resort local default.
  return "http://127.0.0.1:8000";
}

const apiInternalUrl = resolveApiProxyTarget();

const nextConfig: NextConfig = {
  // Next 16 blocks cross-origin /_next dev assets unless the LAN hostname is listed.
  // Without this, opening http://172.x.x.x:3000 renders HTML but never hydrates —
  // Sign in becomes a native GET reload back to /login?username=...&password=...
  allowedDevOrigins: lanDevOrigins(),
  typescript: {
    ignoreBuildErrors: true,
  },
  output: "standalone",
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts", "@base-ui/react"],
    // Rewritten /api/v1 bodies are truncated at 10MB by default. Base64 uploads
    // (25MB per file) need headroom; keep in sync with lib/crm/attachment-upload-limits.
    proxyClientMaxBodySize: "64mb",
  },
  env: {
    NEXT_PUBLIC_LAN_ORIGIN: `http://${
      lanDevOrigins().find((h) => h !== "localhost" && h !== "127.0.0.1") || "127.0.0.1"
    }:3000`,
  },
  // Same-origin /api/v1 when the UI is opened on :3000 (not only via nginx).
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${apiInternalUrl}/api/v1/:path*`,
      },
    ];
  },
  async headers() {
    // Auth HTML must not be cached — stale documents keep old login JS (422 email required).
    const noStore = [{ key: "Cache-Control", value: "no-store, no-cache, must-revalidate" }];
    return [
      { source: "/login", headers: noStore },
      { source: "/login/:path*", headers: noStore },
      { source: "/change-password", headers: noStore },
      { source: "/forgot-password", headers: noStore },
      { source: "/reset-password", headers: noStore },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
    ];
  },
};

export default nextConfig;
