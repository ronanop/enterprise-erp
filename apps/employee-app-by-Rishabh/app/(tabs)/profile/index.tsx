import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { AppHeader } from "@/components/AppHeader";
import {
  IconAlert,
  IconBookOpen,
  IconBriefcase,
  IconChart,
  IconChevronRight,
  IconDoor,
  IconEdit,
  IconFileText,
  IconFingerprint,
  IconHelp,
  IconLogout,
  IconMail,
  IconPhone,
  IconQr,
  IconShield,
  IconUser,
  IconWallet,
} from "@/components/icons";
import { FaceMatchLab } from "@/components/profile/FaceMatchLab";
import {
  SelfieCaptureModal,
  type SelfieCapturePayload,
} from "@/components/profile/SelfieCaptureModal";
import { isReviewDemoUser } from "@/lib/review-demo";
import {
  AlertBox,
  AppModal,
  Avatar,
  Button,
  Card,
  ErrorBox,
  Screen,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import {
  authenticateWithBiometrics,
  getBiometricCapability,
  isBiometricUnlockEnabled,
  setBiometricUnlockEnabled,
} from "@/lib/biometric";
import { resolveFeedMediaUri } from "@/lib/feed-media";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors } from "@/theme/colors";
import { RADIUS_CARD, RADIUS_FULL } from "@/theme/tokens";
import { env } from "@/utils/env";

type MenuIcon = (props: { size?: number; color?: string }) => ReactElement;

type MenuItem = {
  label: string;
  href: string;
  Icon: MenuIcon;
  passEmail?: boolean;
  destructive?: boolean;
};

type MenuGroup = {
  title: string;
  items: MenuItem[];
};

/** Native settings-style grouped menu (iOS / Android). */
const MENU_GROUPS: MenuGroup[] = [
  {
    title: "Profile",
    items: [
      {
        label: "Personal Information",
        href: "/(tabs)/profile/personal",
        Icon: IconUser,
      },
      {
        label: "Emergency Contact",
        href: "/(tabs)/profile/emergency",
        Icon: IconPhone,
      },
      {
        label: "Bank Details",
        href: "/(tabs)/profile/bank",
        Icon: IconWallet,
      },
      {
        label: "Education & Skills",
        href: "/(tabs)/profile/education",
        Icon: IconBookOpen,
      },
    ],
  },
  {
    title: "Workplace",
    items: [
      { label: "Company Assets", href: "/assets", Icon: IconBriefcase },
      { label: "Meeting rooms", href: "/rooms", Icon: IconDoor },
      { label: "Help & tickets", href: "/support", Icon: IconHelp },
      { label: "My Documents", href: "/documents", Icon: IconFileText },
    ],
  },
  {
    title: "Growth",
    items: [
      { label: "My Training", href: "/training", Icon: IconBookOpen },
      { label: "Performance", href: "/performance", Icon: IconChart },
      { label: "Separation", href: "/separation", Icon: IconLogout },
    ],
  },
  {
    title: "Account",
    items: [
      {
        label: "Security Settings",
        href: "/(tabs)/profile/security",
        Icon: IconShield,
      },
      {
        label: "Change password",
        href: "/(tabs)/profile/change-password",
        Icon: IconFingerprint,
      },
      {
        label: "Forgot / reset password",
        href: "/forgot-password",
        Icon: IconMail,
        passEmail: true,
      },
    ],
  },
  {
    title: "Legal",
    items: [
      { label: "Policies", href: "/compliance", Icon: IconFileText },
      { label: "Privacy Policy", href: "/privacy", Icon: IconShield },
      { label: "Terms of Use", href: "/terms", Icon: IconFileText },
      {
        label: "Request account / data deletion",
        href: "/data-deletion",
        Icon: IconAlert,
        destructive: true,
      },
    ],
  },
];

export default function ProfileScreen() {
  const router = useRouter();
  const { me, signOut, refreshMe } = useAuth();
  const [bio, setBio] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioLabel, setBioLabel] = useState("Biometrics");
  const [bioBusy, setBioBusy] = useState(false);
  const [bioError, setBioError] = useState<string | null>(null);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [photoGuideOpen, setPhotoGuideOpen] = useState(false);
  const [selfieOpen, setSelfieOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const photoCacheKey = useMemo(() => {
    if (!me?.has_profile_photo) return null;
    return `${me.employee_id}:${me.profile_photo_updated_at ?? "1"}`;
  }, [me?.employee_id, me?.has_profile_photo, me?.profile_photo_updated_at]);

  useEffect(() => {
    void (async () => {
      const cap = await getBiometricCapability();
      setBioLabel(cap.label);
      setBioAvailable(cap.available);
      setBio(await isBiometricUnlockEnabled());
    })();
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (env.useMock) return;
      if (!photoCacheKey) {
        setPhotoUri(null);
        return;
      }
      try {
        const uri = await resolveFeedMediaUri("/ess/me/photo", photoCacheKey);
        if (!cancelled) setPhotoUri(uri);
      } catch {
        if (!cancelled) setPhotoUri(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [photoCacheKey]);

  async function onToggleBiometric(next: boolean) {
    setBioBusy(true);
    setBioError(null);
    try {
      if (next) {
        if (!bioAvailable) {
          setBioError(
            Platform.OS === "web"
              ? "Device unlock is not available on web."
              : "Set up a fingerprint, Face ID, or screen lock in system settings first.",
          );
          return;
        }
        const ok = await authenticateWithBiometrics(
          `Enable ${bioLabel} unlock`,
        );
        if (!ok) {
          setBioError("Could not verify fingerprint, Face ID, or screen lock.");
          return;
        }
      }
      await setBiometricUnlockEnabled(next);
      setBio(next);
    } catch {
      setBioError("Failed to update device unlock.");
    } finally {
      setBioBusy(false);
    }
  }

  function openSelfieCamera() {
    setPhotoError(null);
    setPhotoGuideOpen(false);
    setSelfieOpen(true);
  }

  async function uploadSelfie(payload: SelfieCapturePayload) {
    setPhotoError(null);
    setPhotoBusy(true);
    const previousUri = photoUri;
    // Optimistic preview only while upload is in flight.
    if (payload.uri) setPhotoUri(payload.uri);
    try {
      const res = await essService.uploadProfilePhoto({
        image_base64: payload.base64,
        file_name: "selfie.jpg",
        challenge_id: payload.challengeId,
        nonce: payload.nonce,
        session_token: payload.sessionToken,
        ...(payload.base64Prev
          ? { image_base64_prev: payload.base64Prev }
          : {}),
      });
      if (res.data) {
        await refreshMe();
      }
      setSelfieOpen(false);
      setPhotoGuideOpen(false);
    } catch (err) {
      // Upload rejected (e.g. challenge/liveness/ClamAV) — do not keep a fake saved selfie.
      setPhotoUri(previousUri);
      setPhotoError(
        err instanceof ApiClientError
          ? err.message
          : "Could not save profile photo. Try again.",
      );
    } finally {
      setPhotoBusy(false);
    }
  }

  return (
    <Screen
      scroll
      tabClearance
      animateEntrance={false}
      header={
        <AppHeader title="Profile" name={me?.display_name} showAvatar={false} />
      }
      contentStyle={styles.content}
    >
      {!me ? <AlertBox>Failed to load profile</AlertBox> : null}
      {bioError ? <ErrorBox>{bioError}</ErrorBox> : null}
      {photoError ? <ErrorBox>{photoError}</ErrorBox> : null}

      {me ? (
        <>
          <View style={styles.hero}>
            <View style={styles.avatarWrap}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Update profile photo"
                onPress={() => {
                  setPhotoError(null);
                  setPhotoGuideOpen(true);
                }}
                style={({ pressed }) => [pressed ? styles.pressed : null]}
              >
                <Avatar
                  name={me.display_name}
                  size="xl"
                  ring
                  uri={photoUri}
                  style={styles.heroAvatar}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Edit profile photo"
                onPress={() => {
                  setPhotoError(null);
                  setPhotoGuideOpen(true);
                }}
                style={({ pressed }) => [
                  styles.editBadge,
                  pressed ? styles.pressed : null,
                ]}
                hitSlop={8}
              >
                {photoBusy ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <IconEdit size={14} color="#ffffff" />
                )}
              </Pressable>
            </View>

            <View style={styles.heroDetails}>
              <Text style={styles.name} numberOfLines={2}>
                {me.display_name}
              </Text>
              <Text style={styles.designation} numberOfLines={2}>
                {me.designation || "—"}
              </Text>
              <Text style={styles.idText} numberOfLines={1}>
                Employee ID: {me.employee_code || "—"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View iConnect+ Profile"
                onPress={() =>
                  router.push({
                    pathname: "/feed-profile/[employeeId]",
                    params: { employeeId: me.employee_id },
                  } as never)
                }
                style={({ pressed }) => [
                  styles.iconnectBtn,
                  pressed ? styles.pressed : null,
                ]}
              >
                <Text style={styles.iconnectBtnText}>
                  View iConnect+ Profile
                </Text>
                <IconChevronRight size={16} color={colors.primary} />
              </Pressable>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open digital ID card"
              onPress={() => router.push("/(tabs)/profile/digital-id" as never)}
              style={({ pressed }) => [
                styles.qrBtn,
                pressed ? styles.pressed : null,
              ]}
              hitSlop={6}
            >
              <IconQr size={18} color={colors.primary} />
              <Text style={styles.qrBtnText}>ID</Text>
            </Pressable>
          </View>

          <View style={styles.contactStrip}>
            <View style={styles.contactChip}>
              <View style={styles.contactChipIcon}>
                <IconMail size={14} color={colors.primary} />
              </View>
              <Text style={styles.contactChipText} numberOfLines={1}>
                {me.email || "—"}
              </Text>
            </View>
            <View style={styles.contactChipDivider} />
            <View style={styles.contactChip}>
              <View style={styles.contactChipIcon}>
                <IconPhone size={14} color={colors.primary} />
              </View>
              <Text style={styles.contactChipText} numberOfLines={1}>
                {me.mobile || "—"}
              </Text>
            </View>
          </View>

          {isReviewDemoUser(me.email) ? (
            <FaceMatchLab context="profile" />
          ) : null}

          <View style={styles.menuStack}>
            {MENU_GROUPS.map((group) => (
              <View key={group.title} style={styles.menuGroup}>
                <Text style={styles.menuGroupTitle}>{group.title}</Text>
                <View style={styles.menuCard}>
                  {group.items.map((item, index) => {
                    const Icon = item.Icon;
                    const isLast = index === group.items.length - 1;
                    return (
                      <Pressable
                        key={item.label}
                        accessibilityRole="button"
                        accessibilityLabel={item.label}
                        onPress={() => {
                          if (item.passEmail && me.email) {
                            router.push({
                              pathname: "/forgot-password",
                              params: { email: me.email },
                            });
                            return;
                          }
                          router.push(item.href as never);
                        }}
                        style={({ pressed }) => [
                          styles.menuRow,
                          pressed ? styles.menuRowPressed : null,
                        ]}
                      >
                        <View
                          style={[
                            styles.menuIconWell,
                            item.destructive
                              ? styles.menuIconWellDanger
                              : null,
                          ]}
                        >
                          <Icon
                            size={15}
                            color={
                              item.destructive
                                ? colors.error
                                : colors.primary
                            }
                          />
                        </View>
                        <View
                          style={[
                            styles.menuRowBody,
                            isLast ? styles.menuRowBodyLast : null,
                          ]}
                        >
                          <Text
                            style={[
                              styles.menuLabel,
                              item.destructive
                                ? styles.menuLabelDanger
                                : null,
                            ]}
                            numberOfLines={1}
                          >
                            {item.label}
                          </Text>
                          <IconChevronRight
                            size={16}
                            color={colors.outlineVariant}
                          />
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>

          <View style={styles.section}>
            <View style={styles.securityHeading}>
              <Text style={styles.sectionHeading}>Security</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Manage security settings"
                onPress={() => router.push("/(tabs)/profile/security")}
                hitSlop={8}
              >
                <Text style={styles.manage}>Manage</Text>
              </Pressable>
            </View>
            <Card style={styles.securityCard}>
              <SecuritySummary
                title="App unlock"
                subtitle={
                  bioAvailable
                    ? `On — require ${bioLabel} when reopening the app`
                    : "Off — set up fingerprint, Face ID, or screen lock in system settings"
                }
                on={bio}
                disabled={bioBusy || (!bioAvailable && !bio)}
                onChange={(next) => void onToggleBiometric(next)}
              />
              {!bioAvailable && Platform.OS !== "web" ? (
                <Text style={styles.bioHint}>
                  Device unlock unavailable until biometrics or a PIN / pattern
                  is enrolled on this phone.
                </Text>
              ) : null}
              {Platform.OS === "web" ? (
                <Text style={styles.bioHint}>
                  Biometric unlock is available in the iOS / Android app, not in
                  the browser.
                </Text>
              ) : null}
            </Card>
          </View>

          {me.is_ess_admin && me.admin_use_web_portal ? (
            <View style={styles.adminCard}>
              <Text style={styles.adminTitle}>HR / admin access</Text>
              <Text style={styles.adminCopy}>
                Your account has admin permissions. Use the HRMS web portal
                for configuration, bulk operations, and helpdesk agent tools.
              </Text>
              <Text style={styles.adminMeta}>
                Role: {me.ess_role ?? "admin"} · {me.role_codes?.join(", ") || "-"}
              </Text>
            </View>
          ) : null}
        </>
      ) : null}

      <Button
        title="Logout"
        variant="danger"
        icon={<IconLogout size={18} color={colors.error} />}
        onPress={() => void signOut()}
      />
      <Text style={styles.version}>Version 2.4.1 (2024.11)</Text>

      <AppModal
        visible={photoGuideOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!photoBusy) setPhotoGuideOpen(false);
        }}
      >
        <View style={styles.guideBackdrop}>
          <View style={styles.guideCard}>
            <Text style={styles.guideTitle}>Upload a clear selfie</Text>
            <Text style={styles.guideBody}>
              Use the in-app camera only. You will get a random pose prompt and a
              live dual-frame capture so a saved photo cannot be uploaded. Keep
              your face centered with good lighting — this selfie becomes your
              enrolled face for attendance match.
            </Text>
            <Button
              title="Open camera"
              disabled={photoBusy}
              onPress={openSelfieCamera}
            />
            <Button
              title="Cancel"
              variant="secondary"
              disabled={photoBusy}
              onPress={() => setPhotoGuideOpen(false)}
            />
          </View>
        </View>
      </AppModal>

      <SelfieCaptureModal
        visible={selfieOpen}
        busy={photoBusy}
        purpose="enroll"
        onClose={() => {
          if (!photoBusy) setSelfieOpen(false);
        }}
        onCaptured={(payload) => void uploadSelfie(payload)}
      />
    </Screen>
  );
}

function SecuritySummary({
  title,
  subtitle,
  on,
  onChange,
  disabled,
}: {
  title: string;
  subtitle: string;
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityState={{ checked: on, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!on)}
      style={({ pressed }) => [
        styles.securityRow,
        pressed && !disabled ? styles.pressed : null,
        disabled ? styles.securityDisabled : null,
      ]}
    >
      <View style={[styles.securityIcon, on ? styles.securityIconOn : null]}>
        <IconFingerprint
          size={18}
          color={on ? colors.primary : colors.onSurfaceVariant}
        />
      </View>
      <View style={styles.securityCopy}>
        <Text style={styles.securityTitle}>{title}</Text>
        <Text style={styles.securitySub}>{subtitle}</Text>
      </View>
      <View
        style={[styles.switchTrack, on ? styles.switchOn : styles.switchOff]}
      >
        <View
          style={[styles.switchThumb, on ? styles.switchThumbOn : null]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, gap: 14 },
  pressed: { opacity: 0.75 },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 8,
  },
  avatarWrap: {
    position: "relative",
    flexShrink: 0,
    width: 84,
    height: 84,
  },
  heroAvatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
  },
  editBadge: {
    position: "absolute",
    right: -1,
    bottom: -1,
    width: 28,
    height: 28,
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: colors.background,
    ...Platform.select({
      web: { cursor: "pointer" } as object,
      default: {},
    }),
  },
  heroDetails: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    gap: 3,
    paddingVertical: 2,
  },
  name: {
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: -0.2,
    lineHeight: 22,
    color: colors.onSurface,
  },
  designation: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 17,
    color: colors.onSurfaceVariant,
  },
  idText: {
    marginTop: 1,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.15,
    color: colors.primary,
    fontVariant: ["tabular-nums"],
  },
  iconnectBtn: {
    marginTop: 8,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(11,87,208,0.2)",
    backgroundColor: colors.primaryMuted,
    paddingHorizontal: 10,
    paddingVertical: 7,
    ...Platform.select({
      web: {
        cursor: "pointer",
        transitionProperty: "opacity",
        transitionDuration: "150ms",
      } as object,
      default: {},
    }),
  },
  iconnectBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.primary,
  },
  qrBtn: {
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    width: 44,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: colors.primaryMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(11,87,208,0.18)",
    ...Platform.select({
      web: {
        cursor: "pointer",
        transitionProperty: "opacity",
        transitionDuration: "150ms",
      } as object,
      default: {},
    }),
  },
  qrBtnText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.4,
    color: colors.primary,
  },
  contactStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    gap: 12,
    paddingVertical: 2,
    maxWidth: "100%",
  },
  contactChip: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  contactChipIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primaryMuted,
    flexShrink: 0,
  },
  contactChipText: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurface,
    letterSpacing: -0.1,
  },
  contactChipDivider: {
    width: StyleSheet.hairlineWidth,
    height: 20,
    backgroundColor: "rgba(200,206,220,0.7)",
    flexShrink: 0,
  },
  guideBackdrop: {
    flex: 1,
    backgroundColor: "rgba(11, 28, 48, 0.45)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  guideCard: {
    width: "100%",
    maxWidth: 340,
    borderRadius: RADIUS_CARD,
    backgroundColor: colors.surfaceLowest,
    padding: 20,
    gap: 12,
    borderCurve: "continuous",
  },
  guideTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: colors.onSurface,
    letterSpacing: -0.2,
  },
  guideBody: {
    fontSize: 14,
    lineHeight: 21,
    color: colors.onSurfaceVariant,
    marginBottom: 4,
  },
  section: { gap: 8 },
  sectionHeading: {
    fontSize: 16,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: colors.onSurface,
  },
  menuStack: {
    gap: 18,
  },
  menuGroup: {
    gap: 6,
  },
  menuGroupTitle: {
    paddingHorizontal: 4,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
  },
  menuCard: {
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: colors.surfaceLowest,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.5)",
    borderCurve: "continuous",
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    paddingLeft: 12,
    gap: 12,
    ...Platform.select({
      web: {
        cursor: "pointer",
        transitionProperty: "background-color",
        transitionDuration: "150ms",
      } as object,
      default: {},
    }),
  },
  menuRowPressed: {
    backgroundColor: colors.surfaceLow,
  },
  menuIconWell: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primaryMuted,
    flexShrink: 0,
  },
  menuIconWellDanger: {
    backgroundColor: colors.errorContainer,
  },
  menuRowBody: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingRight: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(200,206,220,0.45)",
  },
  menuRowBodyLast: {
    borderBottomWidth: 0,
  },
  menuLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: "500",
    letterSpacing: -0.1,
    color: colors.onSurface,
  },
  menuLabelDanger: {
    color: colors.error,
  },
  securityHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  manage: { fontSize: 14, fontWeight: "600", color: colors.primary },
  securityCard: { padding: 8, gap: 6 },
  securityRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    padding: 12,
  },
  securityDisabled: { opacity: 0.55 },
  securityIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.surfaceLow,
  },
  securityIconOn: { backgroundColor: colors.primaryMuted },
  securityCopy: { flex: 1 },
  securityTitle: { fontSize: 15, fontWeight: "600", color: colors.onSurface },
  securitySub: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
    color: colors.onSurfaceVariant,
  },
  bioHint: {
    paddingHorizontal: 12,
    paddingBottom: 8,
    fontSize: 12,
    lineHeight: 16,
    color: colors.onSurfaceVariant,
  },
  switchTrack: {
    width: 48,
    height: 28,
    paddingHorizontal: 2,
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
  },
  switchOn: {
    backgroundColor: colors.primary,
    alignItems: "flex-end",
  },
  switchOff: {
    backgroundColor: colors.outlineVariant,
    alignItems: "flex-start",
  },
  switchThumb: {
    width: 24,
    height: 24,
    borderRadius: RADIUS_FULL,
    backgroundColor: "#ffffff",
    shadowColor: "#000",
    shadowOpacity: 0.16,
    shadowRadius: 2,
    elevation: 2,
  },
  switchThumbOn: {
    shadowOpacity: 0.22,
  },
  adminCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.primaryFixed,
    borderRadius: RADIUS_CARD,
    backgroundColor: colors.surfaceLow,
    padding: 16,
    gap: 4,
    borderCurve: "continuous",
  },
  adminTitle: { fontSize: 14, fontWeight: "600", color: colors.primary },
  adminCopy: { fontSize: 14, lineHeight: 20, color: colors.onSurfaceVariant },
  adminMeta: { marginTop: 4, fontSize: 12, color: colors.onSurfaceVariant },
  version: {
    paddingBottom: 8,
    textAlign: "center",
    fontSize: 12,
    color: colors.onSurfaceVariant,
  },
});
