"use client";

import { useEffect, useSyncExternalStore } from "react";

import { useAuthUser } from "@/hooks/use-auth-user";
import { isErpAdmin } from "@/lib/module-access";
import {
  loadPlatformMyJobs,
  type PlatformMyJobModuleSection,
} from "@/services/platform-my-jobs-service";

export type PendingMyJobsCounts = {
  total: number;
  byModule: Record<string, number>;
};

const EMPTY: PendingMyJobsCounts = { total: 0, byModule: {} };
const REFRESH_MS = 120_000;
const MIN_GAP_MS = 30_000;

let snapshot: PendingMyJobsCounts = EMPTY;
let lastLoadedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot() {
  return snapshot;
}

function getServerSnapshot() {
  return EMPTY;
}

/** Push freshly loaded sections (e.g. from the My Jobs page) into the sidebar badge. */
export function publishPendingMyJobs(sections: PlatformMyJobModuleSection[]) {
  const byModule: Record<string, number> = {};
  let total = 0;
  for (const section of sections) {
    byModule[section.moduleKey] = section.jobs.length;
    total += section.jobs.length;
  }
  snapshot = { total, byModule };
  lastLoadedAt = Date.now();
  emit();
}

type LoadInput = Parameters<typeof loadPlatformMyJobs>[0];

function refresh(input: LoadInput, force = false): Promise<void> {
  if (inFlight) return inFlight;
  if (!force && Date.now() - lastLoadedAt < MIN_GAP_MS) return Promise.resolve();
  inFlight = loadPlatformMyJobs(input)
    .then(publishPendingMyJobs)
    .catch(() => undefined)
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Pending My Jobs counts shared by every sidebar. One cached load serves all
 * mounted sidebars; refreshes on an interval and when the tab regains focus.
 */
export function usePendingMyJobs(): PendingMyJobsCounts {
  const { user, moduleKeys, adminModuleKeys, status } = useAuthUser();
  const counts = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const userId = user?.id ?? null;
  const userType = user?.userType;
  const moduleKeyList = (moduleKeys ?? []).join(",");
  const adminKeyList = (adminModuleKeys ?? []).join(",");

  useEffect(() => {
    if (status !== "authenticated" || !userId) return;
    const input: LoadInput = {
      moduleKeys: moduleKeyList ? moduleKeyList.split(",") : [],
      adminModuleKeys: adminKeyList ? adminKeyList.split(",") : [],
      isErpAdmin: isErpAdmin(userType),
      currentUserId: userId,
    };
    void refresh(input);
    const timer = window.setInterval(() => void refresh(input, true), REFRESH_MS);
    const onFocus = () => void refresh(input);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [status, userId, userType, moduleKeyList, adminKeyList]);

  return counts;
}

/** Badge count for a My Jobs nav link, or undefined when the link is not a My Jobs inbox. */
export function pendingMyJobsBadge(href: string, counts: PendingMyJobsCounts): number | undefined {
  const path = href.split("?")[0].replace(/\/+$/, "");
  if (!path.endsWith("/my-jobs")) return undefined;
  if (path === "/crm/my-jobs") return counts.byModule.crm ?? 0;
  if (path === "/projects/my-jobs") return counts.byModule.projects ?? 0;
  return counts.total;
}
