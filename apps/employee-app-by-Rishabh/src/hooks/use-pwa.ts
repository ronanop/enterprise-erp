import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { listenWebPushHrmsRefresh } from "@/lib/hrms-realtime";
import {
  registerEssServiceWorker,
  registerWebPushSubscription,
} from "@/lib/pwa";

/**
 * Registers the installable service worker on web.
 * When signed in, also registers Web Push (Android Chrome PWA notifications).
 * Re-runs on foreground so permission grants / token refresh stick.
 * Forwards SW push messages into the in-app HRMS refresh bus.
 */
export function usePwa(signedIn: boolean) {
  useEffect(() => {
    if (Platform.OS !== "web") return;
    let cancelled = false;
    const unsubSw = listenWebPushHrmsRefresh();

    async function syncPush() {
      const registration = await registerEssServiceWorker();
      if (cancelled || !registration || !signedIn) return;
      try {
        const ok = await registerWebPushSubscription(registration);
        if (!ok) {
          console.warn("[pwa] web push not active (permission or subscribe failed)");
        }
      } catch (err) {
        console.warn("[pwa] web push registration failed", err);
      }
    }

    void syncPush();

    const onVis = () => {
      if (document.visibilityState === "visible") void syncPush();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncPush();
    });

    return () => {
      cancelled = true;
      unsubSw();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
      sub.remove();
    };
  }, [signedIn]);
}
