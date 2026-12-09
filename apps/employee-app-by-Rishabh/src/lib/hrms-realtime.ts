import { DeviceEventEmitter, Platform } from "react-native";
import {
  type EssWarmScope,
  invalidateEssScopeWarm,
  invalidateEssScopes,
} from "@/lib/ess-snapshot-cache";

export const HRMS_ESS_REFRESH = "hrms-ess-refresh";

export type HrmsRefreshPayload = {
  scope?: string;
  source?: string;
};

/** Foreground poll fallback once push is live (contract: 15–30s). */
export const ESS_FOREGROUND_POLL_MS = 20_000;

const SCOPE_TO_WARM: Record<string, EssWarmScope[]> = {
  attendance: ["attendance", "home"],
  leave: ["leave"],
  od: ["od"],
  wfh: ["wfh"],
  corrections: ["corrections", "attendance"],
  home: ["home", "attendance"],
};

export function emitHrmsEssRefresh(payload: HrmsRefreshPayload = {}) {
  DeviceEventEmitter.emit(HRMS_ESS_REFRESH, payload);
}

export function subscribeHrmsEssRefresh(
  handler: (payload: HrmsRefreshPayload) => void,
): () => void {
  const sub = DeviceEventEmitter.addListener(HRMS_ESS_REFRESH, handler);
  return () => sub.remove();
}

export function scopeMatches(
  payloadScope: string | undefined,
  accepted: string[],
): boolean {
  if (!payloadScope) return true;
  return accepted.includes(payloadScope);
}

/** Drop session-warm so the next fetch is not skipped after a webhook push. */
export function invalidateWarmForHrmsScope(
  employeeId: string | undefined | null,
  scope?: string,
): void {
  if (!employeeId) return;
  if (!scope) {
    invalidateEssScopes(employeeId, [
      "home",
      "leave",
      "attendance",
      "od",
      "wfh",
      "corrections",
    ]);
    return;
  }
  const warm = SCOPE_TO_WARM[scope] ?? [];
  for (const s of warm) invalidateEssScopeWarm(s, employeeId);
}

/**
 * PWA: service worker posts hrms_webhook payloads to open clients.
 * Native Expo push uses DeviceEventEmitter via usePushRegistration.
 */
export function listenWebPushHrmsRefresh(): () => void {
  if (Platform.OS !== "web" || typeof navigator === "undefined") {
    return () => undefined;
  }

  const onMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    const msg = data as { type?: string; source?: string; scope?: string };
    if (msg.type === "hrms_ess_refresh" || msg.source === "hrms_webhook") {
      emitHrmsEssRefresh({
        source: "hrms_webhook",
        scope: typeof msg.scope === "string" ? msg.scope : undefined,
      });
    }
  };

  navigator.serviceWorker?.addEventListener("message", onMessage);
  return () => {
    navigator.serviceWorker?.removeEventListener("message", onMessage);
  };
}
