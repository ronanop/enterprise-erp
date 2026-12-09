import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { isRunningInExpoGo } from "expo";
import { emitHrmsEssRefresh, invalidateWarmForHrmsScope } from "@/lib/hrms-realtime";
import { essService } from "@/services/ess-service";
import { env } from "@/utils/env";
import { useAuth } from "@/context/auth-context";

/**
 * Remote Android push was removed from Expo Go in SDK 53+ and throws in SDK 57.
 * Skip registration there so LogBox does not treat the library warning as a crash.
 * Use a development build (`npx expo run:android` / EAS) to test real push.
 */
function canRegisterRemotePush(): boolean {
  if (Platform.OS === "web") return false;
  return !(isRunningInExpoGo() && Platform.OS === "android");
}

async function ensureAlertChannel() {
  const Notifications = await import("expo-notifications");
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("ess-alerts", {
      name: "Employee alerts",
      description: "Attendance, leave, approvals, and workplace alerts",
      importance: Notifications.AndroidImportance.MAX,
      sound: "default",
      enableVibrate: true,
      enableLights: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      bypassDnd: false,
      showBadge: true,
    });
  }
}

export function usePushRegistration(enabled: boolean) {
  const [registered, setRegistered] = useState(false);
  const { me } = useAuth();
  const employeeId = me?.employee_id;

  const register = useCallback(async () => {
    if (!enabled || !canRegisterRemotePush()) return;
    try {
      const Notifications = await import("expo-notifications");
      await ensureAlertChannel();

      const { status: existing } = await Notifications.getPermissionsAsync();
      let finalStatus = existing;
      if (existing !== "granted") {
        const { status } = await Notifications.requestPermissionsAsync({
          ios: {
            allowAlert: true,
            allowBadge: true,
            allowSound: true,
            allowDisplayInCarPlay: false,
            allowCriticalAlerts: false,
            provideAppNotificationSettings: true,
            allowProvisional: false,
          },
        });
        finalStatus = status;
      }
      if (finalStatus !== "granted") return;

      // Must match app.json → expo.extra.eas.projectId (EAS / Expo push).
      const projectId = "29a70c4a-fdf9-4483-b0cf-7ac1716d022d";
      const tokenData = await Notifications.getExpoPushTokenAsync({ projectId });
      await essService.registerDeviceToken({
        token: tokenData.data,
        platform: Platform.OS === "ios" ? "ios" : "android",
      });
      setRegistered(true);
    } catch (err) {
      // Android production needs FCM V1 + google-services.json (see docs/ANDROID_PUSH_FCM.md).
      console.warn("[push] registration failed", err);
      if (env.useMock) setRegistered(true);
    }
  }, [enabled]);

  useEffect(() => {
    void register();
  }, [register]);

  useEffect(() => {
    if (!enabled || !canRegisterRemotePush()) return;
    let receivedSub: { remove: () => void } | null = null;
    let responseSub: { remove: () => void } | null = null;
    let cancelled = false;

    void (async () => {
      try {
        const Notifications = await import("expo-notifications");
        if (cancelled) return;
        const onPayload = (data: Record<string, unknown> | undefined) => {
          if (!data || data.source !== "hrms_webhook") return;
          const scope = typeof data.scope === "string" ? data.scope : undefined;
          invalidateWarmForHrmsScope(employeeId, scope);
          emitHrmsEssRefresh({
            source: "hrms_webhook",
            scope,
          });
        };
        receivedSub = Notifications.addNotificationReceivedListener((notification) => {
          onPayload(notification.request.content.data as Record<string, unknown> | undefined);
        });
        responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
          onPayload(
            response.notification.request.content.data as Record<string, unknown> | undefined,
          );
        });
      } catch {
        // Expo Go / missing native module — poll fallback still applies.
      }
    })();

    return () => {
      cancelled = true;
      receivedSub?.remove();
      responseSub?.remove();
    };
  }, [enabled, employeeId]);

  return { registered };
}
