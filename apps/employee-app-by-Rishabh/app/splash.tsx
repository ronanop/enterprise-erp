import { useEffect } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import * as Updates from "expo-updates";
import { SafeAreaView } from "react-native-safe-area-context";
import { BrandMark } from "@/components/brand-mark";
import { useAuth } from "@/context/auth-context";
import {
  isBiometricUnlockEnabled,
  isSessionUnlocked,
} from "@/lib/biometric";
import { ensureEssPrefetch } from "@/lib/ess-snapshot-cache";
import {
  hrefForPostAuthDecision,
  resolvePostAuthRouteAsync,
} from "@/lib/post-auth-route";
import { colors } from "@/theme/colors";

const SPLASH_MS = 1400;
const APP_DISPLAY_NAME = "iConnect Plus";

/** Apply a downloaded OTA on splash only — never mid-unlock / mid-session. */
async function applyPendingUpdateIfAny(): Promise<boolean> {
  if (Platform.OS === "web" || __DEV__ || !Updates.isEnabled) return false;
  try {
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) return false;
    const result = await Updates.fetchUpdateAsync();
    if (!result.isNew) return false;
    await Updates.reloadAsync();
    return true;
  } catch {
    return false;
  }
}

/** Branded splash — while visible, warm ESS data for already-signed-in users. */
export default function SplashScreen() {
  const router = useRouter();
  const { status, me } = useAuth();

  useEffect(() => {
    if (status === "loading") return;

    let cancelled = false;
    void (async () => {
      // Prefer applying OTA here (before lock/fingerprint) so a reload never
      // looks like a post-unlock crash.
      if (await applyPendingUpdateIfAny()) return;

      const started = Date.now();

      // Prefetch attendance / leave / punches while the splash is on screen.
      if (status === "signedIn" && me?.employee_id) {
        try {
          await ensureEssPrefetch(me.employee_id);
        } catch {
          /* screens still have their own fallback fetch */
        }
      }
      if (cancelled) return;

      const remaining = Math.max(0, SPLASH_MS - (Date.now() - started));
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      if (cancelled) return;

      let next: Href = "/login";
      if (status === "signedIn") {
        if (me?.must_change_password) {
          next = "/force-change-password";
        } else {
          const biometricsEnabled = await isBiometricUnlockEnabled();
          if (cancelled) return;
          if (biometricsEnabled && !isSessionUnlocked()) {
            next = "/lock";
          } else {
            const decision = await resolvePostAuthRouteAsync({});
            if (cancelled) return;
            next = hrefForPostAuthDecision(decision);
          }
        }
      }
      if (!cancelled) router.replace(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [status, me, router]);

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom", "left", "right"]}>
      <View style={styles.center}>
        <BrandMark size={88} />
        <Text style={styles.name}>{APP_DISPLAY_NAME}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 20,
  },
  name: {
    fontSize: 26,
    fontWeight: "700",
    letterSpacing: -0.4,
    color: colors.onSurface,
  },
});
