import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import {
  ESS_FOREGROUND_POLL_MS,
  invalidateWarmForHrmsScope,
  scopeMatches,
  subscribeHrmsEssRefresh,
} from "@/lib/hrms-realtime";

type Options = {
  /** Scopes that should trigger refresh (e.g. attendance, leave, od). */
  scopes: string[];
  employeeId?: string | null;
  enabled?: boolean;
  pollMs?: number;
  onRefresh: () => void | Promise<void>;
};

/**
 * While a screen is focused: light poll + webhook/push-driven refresh.
 * Invalidates snapshot warm so fetches are not skipped after HRMS events.
 */
export function useHrmsRealtimeRefresh({
  scopes,
  employeeId,
  enabled = true,
  pollMs = ESS_FOREGROUND_POLL_MS,
  onRefresh,
}: Options): void {
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const run = () => {
      if (cancelled) return;
      void Promise.resolve(onRefresh()).catch(() => undefined);
    };

    const pollId = setInterval(run, pollMs);

    const unsub = subscribeHrmsEssRefresh((payload) => {
      if (cancelled) return;
      if (!scopeMatches(payload.scope, scopes)) return;
      invalidateWarmForHrmsScope(employeeId, payload.scope);
      run();
    });

    const onVis = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        run();
      }
    };
    if (Platform.OS === "web" && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }

    const appSub = AppState.addEventListener("change", (state) => {
      if (state === "active") run();
    });

    return () => {
      cancelled = true;
      clearInterval(pollId);
      unsub();
      if (Platform.OS === "web" && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
      appSub.remove();
    };
  }, [enabled, employeeId, onRefresh, pollMs, scopes.join("|")]);
}
