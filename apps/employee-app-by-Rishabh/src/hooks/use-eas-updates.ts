import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import * as Updates from "expo-updates";

/**
 * Download EAS Updates on cold start / foreground.
 * Do NOT call reloadAsync here — an immediate JS reload right after fingerprint
 * unlock looks identical to a crash (app closes) on Android. Downloaded updates
 * are applied automatically on the next cold start.
 */
export function useEasUpdates() {
  const busy = useRef(false);

  useEffect(() => {
    if (Platform.OS === "web" || __DEV__ || !Updates.isEnabled) {
      return;
    }

    async function sync() {
      if (busy.current) return;
      busy.current = true;
      try {
        const check = await Updates.checkForUpdateAsync();
        if (!check.isAvailable) return;
        await Updates.fetchUpdateAsync();
      } catch {
        // Offline / Expo servers unreachable — keep last cached bundle.
      } finally {
        busy.current = false;
      }
    }

    void sync();

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void sync();
    });
    return () => sub.remove();
  }, []);
}
