"use client";

import { useCallback, useEffect, useState } from "react";

import { useClientAuth } from "@/hooks/use-client-auth";
import { listScmQueueIds, peekScmQueueIdsFromCache } from "@/services/procurement-service";
import { getUnseenScmOvfIds } from "@/utils/scm-queue-seen";

const POLL_MS = 60_000;

function unreadFromIds(ids: string[] | null): number {
  return ids ? getUnseenScmOvfIds(ids).length : 0;
}

/**
 * Unseen SCM queue OVFs for the sidebar badge.
 *
 * Uses the lightweight `/scm/queue/ids` endpoint (not the full overview / queue build),
 * does not refetch on every route change, and only polls while the tab is visible.
 */
export function useScmQueueUnreadCount(): number {
  const signedIn = useClientAuth();
  const [count, setCount] = useState(() => unreadFromIds(peekScmQueueIdsFromCache()));

  const recompute = useCallback(() => {
    setCount(unreadFromIds(peekScmQueueIdsFromCache()));
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;

    const fetchIds = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void listScmQueueIds()
        .then(() => {
          if (!cancelled) recompute();
        })
        .catch(() => undefined);
    };

    // Defer the first fetch so it never competes with the page's own data requests.
    const first = window.setTimeout(fetchIds, 1500);
    const id = window.setInterval(fetchIds, POLL_MS);
    const onSeen = () => recompute();
    window.addEventListener("focus", onSeen);
    window.addEventListener("storage", onSeen);
    window.addEventListener("erp:scm-queue-seen", onSeen);
    document.addEventListener("visibilitychange", fetchIds);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(id);
      window.removeEventListener("focus", onSeen);
      window.removeEventListener("storage", onSeen);
      window.removeEventListener("erp:scm-queue-seen", onSeen);
      document.removeEventListener("visibilitychange", fetchIds);
    };
  }, [signedIn, recompute]);

  return count;
}
