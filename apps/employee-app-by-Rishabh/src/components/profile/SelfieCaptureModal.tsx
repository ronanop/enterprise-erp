import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import { AppModal, Button } from "@/components/ui";
import { essService } from "@/services/ess-service";
import { colors } from "@/theme/colors";
import { RADIUS_CARD } from "@/theme/tokens";
import type { EssFaceCaptureChallenge } from "@/types/api";

const PREVIEW_DEFAULT = 280;
const PREVIEW_MIN = 168;
/** Floor between advisory probes — keep low so the camera frees for capture. */
const PROBE_MIN_GAP_MS = 500;
/** Drop green quickly when face leaves / goes soft. */
const MISS_STREAK_TO_RED = 2;
/** Server quality gate is strict — one solid hit is enough for green. */
const HIT_STREAK_TO_GREEN = 1;
/** Gap between liveness frame A and submit frame B (shorter = snappier UX). */
const LIVENESS_GAP_MS = 180;
/** Don't hold Capture waiting on a stuck probe. */
const PROBE_WAIT_MAX_MS = 400;

type FaceRing = "idle" | "checking" | "found" | "missing";

/** Instant local session — skip Redis challenge round-trip for match-only flow. */
function localMatchChallenge(
  purpose: "enroll" | "punch" | "verify",
): EssFaceCaptureChallenge {
  const stamp = `${Date.now()}${Math.random().toString(16).slice(2, 10)}`;
  return {
    challenge_id: `local-${stamp}`,
    nonce: `nonce-${stamp}`,
    session_token: `sess-${stamp}`,
    purpose,
    instruction: "look_straight",
    instruction_text: "Look straight at the camera",
    expires_in_seconds: 120,
    min_live_probes: 0,
    capture_security_enabled: false,
  };
}

export type SelfieCapturePayload = {
  base64: string;
  /** Dual-frame liveness only — omit on match-only punch/verify. */
  base64Prev?: string;
  uri?: string;
  challengeId: string;
  nonce: string;
  sessionToken: string;
};

type Props = {
  visible: boolean;
  busy?: boolean;
  /** enroll = profile photo; punch = attendance; verify = login gate */
  purpose: "enroll" | "punch" | "verify";
  /**
   * `modal` (default) = overlay sheet like attendance.
   * `page` = full-screen inline capture (login face-verify).
   */
  presentation?: "modal" | "page";
  /**
   * Hide the in-card title/subtitle when the parent screen already shows
   * "Add your selfie" (avoids double header pushing the camera off-screen
   * on mobile Safari / Chrome for ess.iconnectplus.in).
   */
  hideHeader?: boolean;
  /** Server reject (mismatch / enroll fail) — shown inside the capture UI. */
  submitError?: string | null;
  onClose: () => void;
  onCaptured: (payload: SelfieCapturePayload) => void;
};

/**
 * In-app front-camera selfie with advisory green/red framing guide.
 *
 * Security (server-enforced on submit):
 * - one-time challenge (nonce + session token + pose instruction)
 * - live probes stamped onto the challenge (session binding)
 * - dual-frame motion liveness + pose check
 * - final 1:1 match / enroll on submit (fail-closed)
 */
export function SelfieCaptureModal({
  visible,
  busy = false,
  purpose,
  presentation = "modal",
  hideHeader = false,
  submitError = null,
  onClose,
  onCaptured,
}: Props) {
  const { height: windowH, width: windowW } = useWindowDimensions();
  const previewSize = useMemo(() => {
    // Mobile browser chrome (not installed PWA) eats vertical space — shrink
    // the circle so title + camera + Capture fit one viewport without scroll.
    if (presentation !== "page") return PREVIEW_DEFAULT;
    const budget = Math.max(320, windowH - (hideHeader ? 168 : 260));
    const byHeight = Math.floor(budget * 0.52);
    const byWidth = Math.floor(Math.min(windowW - 48, PREVIEW_DEFAULT));
    return Math.max(PREVIEW_MIN, Math.min(PREVIEW_DEFAULT, byHeight, byWidth));
  }, [presentation, windowH, windowW, hideHeader]);
  const guideSize = Math.max(PREVIEW_MIN - 24, previewSize - 24);
  const cameraRef = useRef<CameraView>(null);
  const probingRef = useRef(false);
  const hitStreakRef = useRef(0);
  const missStreakRef = useRef(0);
  const probeCountRef = useRef(0);
  const challengeRef = useRef<EssFaceCaptureChallenge | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [faceRing, setFaceRing] = useState<FaceRing>("idle");
  const [challenge, setChallenge] = useState<EssFaceCaptureChallenge | null>(
    null,
  );
  const [challengeLoading, setChallengeLoading] = useState(false);
  const [probesReady, setProbesReady] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const processing = capturing || busy;

  useEffect(() => {
    if (!visible) {
      setReady(false);
      setCapturing(false);
      setError(null);
      setCameraActive(false);
      setFaceRing("idle");
      setChallenge(null);
      challengeRef.current = null;
      probingRef.current = false;
      hitStreakRef.current = 0;
      missStreakRef.current = 0;
      probeCountRef.current = 0;
      setProbesReady(false);
      return;
    }
    if (permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
    // Mount camera immediately — no artificial delay.
    setCameraActive(true);
  }, [visible, permission, requestPermission]);

  // Web/expo-camera sometimes never fires onCameraReady — unlock Capture anyway.
  useEffect(() => {
    if (!visible || !cameraActive || !permission?.granted || ready) return;
    const t = setTimeout(() => setReady(true), Platform.OS === "web" ? 600 : 2500);
    return () => clearTimeout(t);
  }, [visible, cameraActive, permission?.granted, ready]);

  // Elapsed wait while capture/match runs — no competing ring animation on the frame.
  useEffect(() => {
    if (!visible || !processing) {
      setWaitSeconds(0);
      return;
    }
    setWaitSeconds(0);
    const tick = setInterval(() => setWaitSeconds((s) => s + 1), 1000);
    return () => clearInterval(tick);
  }, [visible, processing]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;

    // Match-only (punch/verify/enroll without pose): never block the camera on
    // a challenge API round-trip — start capturing immediately.
    const local = localMatchChallenge(purpose);
    setError(null);
    setChallenge(local);
    challengeRef.current = local;
    probeCountRef.current = 0;
    setProbesReady(true);
    setChallengeLoading(false);
    hitStreakRef.current = 0;
    missStreakRef.current = 0;
    setFaceRing("idle");

    // Background upgrade only if server still requires pose security (enroll).
    void essService
      .faceCaptureChallenge(purpose)
      .then((res) => {
        if (cancelled) return;
        const data = res.data ?? null;
        if (!data?.capture_security_enabled) return;
        setChallenge(data);
        challengeRef.current = data;
        probeCountRef.current = 0;
        const needed = Math.max(0, Number(data.min_live_probes ?? 0));
        setProbesReady(needed <= 0);
      })
      .catch(() => {
        // Keep local match challenge — attendance still works.
      });

    return () => {
      cancelled = true;
    };
  }, [visible, purpose]);

  // After a failed submit the parent keeps the modal open with busy=false —
  // mint a fresh local session so retry is instant.
  const prevBusyRef = useRef(busy);
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (!visible || !wasBusy || busy || challengeLoading) return;
    const local = localMatchChallenge(purpose);
    setChallenge(local);
    challengeRef.current = local;
    probeCountRef.current = 0;
    setProbesReady(true);
    setError(null);
    hitStreakRef.current = 0;
    missStreakRef.current = 0;
    setFaceRing("idle");
  }, [busy, visible, purpose, challengeLoading]);

  useEffect(() => {
    if (!visible || !ready || !cameraActive || capturing || busy) return;
    const chal = challengeRef.current;
    if (!chal) return;

    const needed = Math.max(0, Number(chal.min_live_probes ?? 0));
    // No probes required — free the camera immediately for a fast Capture.
    if (needed <= 0 || probesReady) {
      setProbesReady(true);
      return;
    }

    let cancelled = false;

    function applyProbeResult(found: boolean) {
      if (found) {
        hitStreakRef.current += 1;
        missStreakRef.current = 0;
        if (hitStreakRef.current >= HIT_STREAK_TO_GREEN) {
          setFaceRing("found");
        }
        return;
      }
      hitStreakRef.current = 0;
      missStreakRef.current += 1;
      if (missStreakRef.current >= MISS_STREAK_TO_RED) {
        setFaceRing("missing");
      }
    }

    async function probeOnce() {
      if (cancelled || probingRef.current || capturing || busy) return;
      const cam = cameraRef.current;
      const active = challengeRef.current;
      if (!cam || !active) return;

      probingRef.current = true;
      setFaceRing((prev) => (prev === "idle" ? "checking" : prev));
      try {
        const photo = await cam.takePictureAsync({
          quality: 0.2,
          exif: false,
          skipProcessing: true,
          shutterSound: false,
          base64: true,
        } as Parameters<CameraView["takePictureAsync"]>[0]);

        let base64 = photo?.base64?.replace(/\s/g, "") ?? null;
        if (!base64 && photo?.uri) {
          base64 = (
            await FileSystem.readAsStringAsync(photo.uri, {
              encoding: FileSystem.EncodingType.Base64,
            })
          ).replace(/\s/g, "");
        }
        if (!base64 || cancelled) return;

        const res = await essService.faceCheck(base64, {
          challengeId: active.challenge_id,
          sessionToken: active.session_token,
        });
        if (cancelled) return;
        const count = Number(res.data?.live_probe_count ?? probeCountRef.current + 1);
        probeCountRef.current = count;
        applyProbeResult(Boolean(res.data?.face_found));
        if (count >= needed) {
          setProbesReady(true);
        }
      } catch {
        // Keep current ring on transient failures.
      } finally {
        probingRef.current = false;
      }
    }

    async function runLoop() {
      while (!cancelled && !probesReady && probeCountRef.current < needed) {
        const started = Date.now();
        await probeOnce();
        if (cancelled || probeCountRef.current >= needed) break;
        const elapsed = Date.now() - started;
        const wait = Math.max(60, PROBE_MIN_GAP_MS - elapsed);
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    void runLoop();
    return () => {
      cancelled = true;
    };
  }, [visible, ready, cameraActive, capturing, busy, challenge, probesReady]);

  async function ensurePermission() {
    setError(null);
    const current = permission ?? (await requestPermission());
    if (current?.granted) return true;
    const next = await requestPermission();
    if (!next.granted) {
      setError(
        Platform.OS === "web"
          ? "Allow camera access in the browser prompt, then try again."
          : "Camera permission is required. Enable it in system settings.",
      );
      return false;
    }
    return true;
  }

  async function readBase64(uri: string): Promise<string> {
    return FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
  }

  async function snapFrame(opts: {
    quality: number;
  }): Promise<{ base64: string; uri?: string }> {
    const photo = await cameraRef.current?.takePictureAsync({
      quality: opts.quality,
      exif: false,
      skipProcessing: true,
      shutterSound: false,
      // Prefer inline base64 to skip a second FileSystem round-trip.
      base64: true,
    } as Parameters<CameraView["takePictureAsync"]>[0]);
    if (!photo?.uri && !photo?.base64) {
      throw new Error("Could not capture photo. Try again.");
    }
    let base64 = photo.base64?.replace(/\s/g, "") ?? null;
    if (!base64 && photo.uri) {
      base64 = (await readBase64(photo.uri)).replace(/\s/g, "");
    }
    if (!base64 || base64.length < 64) {
      throw new Error("Could not read selfie bytes. Try again.");
    }
    return { base64, uri: photo.uri };
  }

  async function onCapture() {
    // Ring is advisory only — final face/no-face + 1:1 match run on submit.
    if (capturing || busy || !ready) return;
    setError(null);
    const chal = challengeRef.current ?? localMatchChallenge(purpose);
    challengeRef.current = chal;
    const ok = await ensurePermission();
    if (!ok) return;

    setCapturing(true);
    try {
      // Brief wait only — don't stall Capture behind a slow probe.
      const waitStart = Date.now();
      while (probingRef.current && Date.now() - waitStart < PROBE_WAIT_MAX_MS) {
        await new Promise((r) => setTimeout(r, 30));
      }

      const matchOnly =
        purpose === "punch" ||
        purpose === "verify" ||
        chal.capture_security_enabled === false;

      if (matchOnly) {
        // Product path: one live capture matched ≥ threshold to enrolled selfie.
        // Do not send image_base64_prev — server skips liveness in match-only mode.
        const frame = await snapFrame({ quality: 0.55 });
        onCaptured({
          base64: frame.base64,
          uri: frame.uri,
          challengeId: chal.challenge_id,
          nonce: chal.nonce,
          sessionToken: chal.session_token,
        });
        return;
      }

      // Optional high-security enroll: dual-frame motion.
      const frameA = await snapFrame({ quality: 0.45 });
      await new Promise((r) => setTimeout(r, LIVENESS_GAP_MS));
      const frameB = await snapFrame({ quality: 0.65 });

      onCaptured({
        base64: frameB.base64,
        base64Prev: frameA.base64,
        uri: frameB.uri,
        challengeId: chal.challenge_id,
        nonce: chal.nonce,
        sessionToken: chal.session_token,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Camera capture failed. Check permission and try again.",
      );
    } finally {
      setCapturing(false);
    }
  }

  const granted = Boolean(permission?.granted);
  const working = capturing || busy || challengeLoading;
  // Preview as soon as permission + camera mount — do not wait on network.
  const showCamera = visible && granted && cameraActive;
  const matchOnly =
    purpose === "punch" ||
    purpose === "verify" ||
    challenge?.capture_security_enabled === false;
  const ringColor =
    faceRing === "found"
      ? colors.success
      : faceRing === "missing"
        ? colors.error
        : "rgba(255,255,255,0.92)";
  const statusHint = processing
    ? capturing
      ? "Capturing selfie…"
      : purpose === "enroll"
        ? "Saving enrolled selfie…"
        : "Matching your face — please wait…"
    : matchOnly
      ? faceRing === "found"
        ? "Looking good — capture to match your enrolled selfie"
        : faceRing === "missing"
          ? "Center your face in the circle"
          : "Center your face, then capture"
      : faceRing === "found"
        ? "Looking good — follow the pose, then capture"
        : faceRing === "missing"
          ? "Guide: center your face for a better chance of match"
          : faceRing === "checking"
            ? "Guide checking framing…"
            : "Green/red is only a guide — capture when ready";

  const processLabel =
    capturing
      ? "Capturing selfie"
      : purpose === "enroll"
        ? "Saving enrolled selfie"
        : "Matching your face";

  const processDetail =
    purpose === "enroll"
      ? "Uploading your selfie to enroll it for attendance"
      : "Comparing with your enrolled profile selfie (≥ 45%)";

  const processTimer =
    waitSeconds < 1
      ? "Just a moment…"
      : waitSeconds < 8
        ? `${waitSeconds}s elapsed — usually finishes soon`
        : `${waitSeconds}s elapsed — still working`;

  // Soft progress fill (indeterminate feel) — stays under the frame, never on the ring.
  const progressWidthPct = Math.min(92, 18 + waitSeconds * 9);

  const title =
    purpose === "verify"
      ? "Face verification"
      : purpose === "enroll"
        ? "Upload enrolled selfie"
        : purpose === "punch"
          ? "Attendance face capture"
          : "Face capture";
  const subtitle = matchOnly
    ? purpose === "enroll"
      ? "Capture a clear selfie. This becomes your enrolled face for attendance match (≥ 45%)."
      : purpose === "punch"
        ? "Capture a live selfie. Check-in / check-out is accepted when it matches your profile selfie by at least 45%."
        : "Capture a live selfie to confirm it matches your enrolled profile selfie (≥ 45%)."
    : "Follow the pose instruction, then capture.";

  const circleStyle = {
    width: previewSize,
    height: previewSize,
    borderRadius: previewSize / 2,
  };

  const body = (
    <View
      style={[
        presentation === "page" ? styles.pageCard : styles.card,
        presentation === "page" && styles.pageCardCompact,
      ]}
    >
      {!hideHeader ? (
        <>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </>
      ) : null}

      {!matchOnly && challenge ? (
        <View style={styles.challengeBox}>
          <Text style={styles.challengeLabel}>Required pose</Text>
          <Text style={styles.challengeText}>{challenge.instruction_text}</Text>
        </View>
      ) : null}

      <View
        style={[
          styles.stage,
          presentation === "page" && { minHeight: previewSize + 8, paddingVertical: 4 },
        ]}
      >
        <View style={[styles.previewBox, circleStyle]}>
          {showCamera ? (
            <CameraView
              // Stable key — remounting on every challenge id stalls the preview.
              key={`selfie-camera-${purpose}`}
              ref={cameraRef}
              style={[styles.camera, circleStyle]}
              facing="front"
              mirror
              onCameraReady={() => setReady(true)}
              onMountError={(e) => {
                setReady(false);
                const msg =
                  (e as { message?: string })?.message ||
                  (e as { nativeEvent?: { message?: string } })?.nativeEvent
                    ?.message;
                setError(
                  msg || "Camera failed to start. Close and try again.",
                );
              }}
            />
          ) : granted ? (
            <View style={[styles.permissionFill, circleStyle]}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : (
            <View style={[styles.permissionFill, circleStyle]}>
              <Text style={styles.permissionText}>
                Camera preview needs permission
              </Text>
            </View>
          )}
          {/* Hide guide ring while matching — avoids double-ring clash with the frame. */}
          {!processing ? (
            <View
              style={[
                styles.faceGuide,
                {
                  borderColor: ringColor,
                  width: guideSize,
                  height: guideSize,
                  borderRadius: guideSize / 2,
                },
              ]}
              pointerEvents="none"
            />
          ) : (
            <View style={styles.processDim} pointerEvents="none">
              <ActivityIndicator color="#FFFFFF" size="large" />
            </View>
          )}
        </View>
        {showCamera && !ready && !processing ? (
          <ActivityIndicator
            color={colors.primary}
            style={styles.readySpinner}
          />
        ) : null}
      </View>

      {processing ? (
        <View style={styles.processPanel} accessibilityLiveRegion="polite">
          <Text style={styles.processTitle}>{processLabel}</Text>
          <Text style={styles.processDetail}>{processDetail}</Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progressWidthPct}%` }]} />
          </View>
          <Text style={styles.processTimer}>{processTimer}</Text>
        </View>
      ) : (
        <Text
          style={[
            styles.statusHint,
            faceRing === "found"
              ? styles.statusOk
              : faceRing === "missing"
                ? styles.statusBad
                : null,
          ]}
        >
          {statusHint}
        </Text>
      )}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!error && submitError && !processing ? (
        <View
          style={styles.submitErrorBox}
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
        >
          <Text style={styles.submitErrorTitle}>
            {purpose === "enroll"
              ? "Could not save selfie"
              : "Face does not match"}
          </Text>
          <Text style={styles.submitErrorBody}>
            {submitError.replace(/^Face does not match\.?\s*/i, "").trim() ||
              (purpose === "enroll"
                ? "Try again with a clearer selfie and good lighting."
                : "This selfie does not match your enrolled profile. Try again with better lighting, or update your enrolled selfie.")}
          </Text>
        </View>
      ) : null}

      {!granted ? (
        <Button
          title="Allow camera"
          onPress={() => void ensurePermission()}
        />
      ) : (
        <Button
          title={
            capturing
              ? "Capturing…"
              : busy
                ? purpose === "enroll"
                  ? "Saving…"
                  : "Matching…"
                : "Capture selfie"
          }
          loading={processing}
          disabled={!ready || processing}
          onPress={() => void onCapture()}
        />
      )}
      {presentation === "modal" ? (
        <Button
          title="Cancel"
          variant="secondary"
          disabled={working}
          onPress={onClose}
        />
      ) : null}
    </View>
  );

  if (presentation === "page") {
    if (!visible) return null;
    return <View style={[styles.pageRoot, styles.pageRootCompact]}>{body}</View>;
  }

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!working) onClose();
      }}
    >
      <View style={styles.backdrop}>{body}</View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(11, 28, 48, 0.55)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  pageRoot: {
    flex: 1,
    backgroundColor: colors.background,
    justifyContent: "center",
    minHeight: 0,
  },
  pageRootCompact: {
    // Override pageRoot flex:1 so ScrollView content sizes to children
    // (mobile Safari on ess.iconnectplus.in must not stretch the stage down).
    flex: 0,
    flexGrow: 0,
    flexShrink: 0,
    justifyContent: "flex-start",
  },
  pageCard: {
    width: "100%",
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 12,
  },
  pageCardCompact: {
    paddingVertical: 4,
    gap: 6,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    borderRadius: RADIUS_CARD,
    backgroundColor: colors.surfaceLowest,
    padding: 18,
    gap: 12,
    borderCurve: "continuous",
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: colors.onSurface,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.onSurfaceVariant,
    textAlign: "center",
  },
  challengeBox: {
    borderRadius: 12,
    backgroundColor: colors.surfaceLow,
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 4,
  },
  challengeLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: colors.primary,
    textAlign: "center",
  },
  challengeText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: colors.onSurface,
    textAlign: "center",
  },
  stage: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 8,
  },
  previewBox: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0b1c30",
    overflow: "hidden",
  },
  camera: {},
  faceGuide: {
    position: "absolute",
    borderWidth: 3,
  },
  processDim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(10, 22, 40, 0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  processPanel: {
    width: "100%",
    borderRadius: 12,
    backgroundColor: colors.primaryMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.primaryFixed,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 6,
  },
  processTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: colors.primary,
    textAlign: "center",
    letterSpacing: -0.2,
  },
  processDetail: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.onSurfaceVariant,
    textAlign: "center",
  },
  progressTrack: {
    marginTop: 4,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceContainer,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: colors.primary,
  },
  processTimer: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.onSurface,
    textAlign: "center",
  },
  permissionFill: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: colors.surfaceLow,
  },
  permissionText: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.onSurfaceVariant,
    textAlign: "center",
  },
  readySpinner: { position: "absolute" },
  statusHint: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
    textAlign: "center",
  },
  statusOk: { color: colors.success },
  statusBad: { color: colors.error },
  error: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.error,
    textAlign: "center",
  },
  submitErrorBox: {
    width: "100%",
    borderRadius: 12,
    backgroundColor: colors.errorContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#F5B7B1",
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 4,
  },
  submitErrorTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: colors.error,
    textAlign: "center",
  },
  submitErrorBody: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.onSurface,
    textAlign: "center",
  },
});
