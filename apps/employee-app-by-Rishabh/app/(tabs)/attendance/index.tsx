import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import Svg, { Circle, G } from "react-native-svg";
import { AppHeader } from "@/components/AppHeader";
import { buildMonthGridMondayFirst } from "@/components/MonthRangeCalendar";
import { OfflineBanner } from "@/components/OfflineBanner";
import {
  IconAlert,
  IconBack,
  IconBriefcase,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconEdit,
  IconFingerprint,
  IconLocation,
  IconLogin,
  IconLogout,
} from "@/components/icons";
import { FaceMatchLab } from "@/components/profile/FaceMatchLab";
import {
  SelfieCaptureModal,
  type SelfieCapturePayload,
} from "@/components/profile/SelfieCaptureModal";
import {
  AppModal,
  AlertBox,
  Button,
  Card,
  EmptyState,
  ErrorBox,
  PunchRowsSkeleton,
  Screen,
  SectionSkeleton,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import {
  getAttendanceSnapshot,
  invalidateEssScopeWarm,
  invalidateEssScopes,
  markEssScopeWarm,
  setAttendanceSnapshot,
  shouldSkipEssRefetch,
} from "@/lib/ess-snapshot-cache";
import { formatFaceMatchError } from "@/lib/face-match-copy";
import { useHrmsRealtimeRefresh } from "@/hooks/use-hrms-realtime-refresh";
import { isReviewDemoUser } from "@/lib/review-demo";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import type {
  EssAttendance,
  EssAttendanceSummary,
  EssPunchEvent,
  EssPunchPolicy,
} from "@/types/api";
import { colors } from "@/theme/colors";
import { RADIUS_FULL } from "@/theme/tokens";
import {
  formatDisplayDateDDMMYYYY,
  formatHmsSince,
  formatHours,
  formatHoursLabel,
  formatTime,
  greetingForNow,
  hoursBetween,
  todayLocalDate,
} from "@/utils/datetime";

const ATTENDANCE_REALTIME_SCOPES = ["attendance", "home"];

/** Full-day goal — matches HR attendance_rule.full_day_hours default. */
const DAILY_GOAL_H = 8.5;
const RING_SIZE = 160;
const RING_STROKE = 10;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const BIOMETRIC_DOT = "#E8B931";
const BIOMETRIC_DOT_R = 5;

function isBiometricSource(source?: string | null): boolean {
  const src = (source || "").toLowerCase();
  return src === "biometric" || src === "device";
}

/** Map hours-along-goal (0…DAILY_GOAL_H) onto the ring (starts at 12 o'clock). */
function ringPointForProgress(progress: number) {
  const p = Math.min(1, Math.max(0, progress));
  const theta = -Math.PI / 2 + p * 2 * Math.PI;
  return {
    cx: RING_SIZE / 2 + RING_RADIUS * Math.cos(theta),
    cy: RING_SIZE / 2 + RING_RADIUS * Math.sin(theta),
  };
}

function monthBounds(cursor: Date) {
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const from = `${year}-${String(month + 1).padStart(2, "0")}-01`;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const to = `${year}-${String(month + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from, to, monthKey: from.slice(0, 7) };
}

function punchEvents(row: EssAttendance) {
  const events: { kind: "in" | "out"; at: string }[] = [];
  if (row.check_in_at) events.push({ kind: "in", at: row.check_in_at });
  if (row.check_out_at) events.push({ kind: "out", at: row.check_out_at });
  return events;
}

function platformLabel(value?: string | null, source?: string | null): string {
  const src = (source || "").toLowerCase();
  if (src === "biometric" || src === "device") return "Biometric / gate";
  switch ((value || "").toLowerCase()) {
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "web":
      return "Web / PWA";
    default:
      return value ? value : "Unknown device";
  }
}

function punchActionLabel(action?: string | null, source?: string | null): string {
  const a = (action || "").toLowerCase();
  if (a === "check_in") return "Check in";
  if (a === "check_out") return "Check out";
  if (a === "punch") {
    const src = (source || "").toLowerCase();
    return src === "biometric" || src === "device"
      ? "Biometric punch"
      : "Punch";
  }
  return action || "Punch";
}

function formatCoords(
  lat?: number | null,
  lng?: number | null,
): string | null {
  if (lat == null || lng == null) return null;
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function formatAttendanceStatus(status: string | null | undefined): string {
  const raw = (status ?? "").trim();
  if (!raw) return "Recorded";
  const key = raw.toLowerCase();
  const labels: Record<string, string> = {
    checked_in: "Checked in",
    half_day: "Half day",
    present: "Present",
    absent: "Absent",
    late: "Late",
    on_duty: "On duty",
    work_from_home: "Work from home",
    miss_punch: "Miss punch",
    week_off: "Week off",
    holiday: "Holiday",
  };
  return labels[key] ?? raw.replace(/_/g, " ");
}

function dayDotColor(row: EssAttendance | undefined) {
  if (!row) return undefined;
  const state = (row.attendance_status ?? "").toLowerCase();
  if (state === "late" || (row.late_minutes ?? 0) > 0) return colors.error;
  if (state === "absent") return colors.outlineVariant;
  if (state === "checked_in" || row.check_in_at) return colors.success;
  return undefined;
}

export default function AttendanceScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [monthRows, setMonthRows] = useState<EssAttendance[]>([]);
  const [todayRow, setTodayRow] = useState<EssAttendance | null>(null);
  const [summary, setSummary] = useState<EssAttendanceSummary | null>(null);
  const [policy, setPolicy] = useState<EssPunchPolicy | null>(null);
  const [punchEventLog, setPunchEventLog] = useState<EssPunchEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  /** Calendar / history month rows — never blanks the whole screen. */
  const [monthLoading, setMonthLoading] = useState(false);
  /** Punch-event list only — skeleton stays inside that box. */
  const [punchesLoading, setPunchesLoading] = useState(false);
  const [timer, setTimer] = useState("00:00:00");
  const [showSuccess, setShowSuccess] = useState(false);
  const [punchSheet, setPunchSheet] = useState<"in" | "out" | null>(null);
  const [selfie, setSelfie] = useState<SelfieCapturePayload | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const todayStr = todayLocalDate();
  const { from: monthFrom, to: monthTo, monthKey } = useMemo(
    () => monthBounds(monthCursor),
    [monthCursor],
  );

  const refresh = useCallback(
    async (
      cursor = monthCursor,
      opts?: { signalCancelled?: () => boolean; quiet?: boolean },
    ) => {
      const cancelled = () => opts?.signalCancelled?.() === true;
      const quiet = Boolean(opts?.quiet);
      const bounds = monthBounds(cursor);

      // Keep existing UI painted — only the section boxes show skeletons.
      // Quiet polls (5s auto-refresh) skip skeleton flicker.
      if (!quiet) {
        setMonthLoading(true);
        setPunchesLoading(true);
      }

      const todayReq = essService.attendance(todayStr, todayStr);
      const monthReq = essService.attendance(bounds.from, bounds.to);
      const summaryReq = essService.attendanceSummary(bounds.monthKey);
      const policyReq = essService.punchPolicy();
      const punchEventsReq = essService
        .punchEvents(bounds.from, bounds.to)
        .catch(() => ({ data: [] as EssPunchEvent[] }));

      // Punches box settles on its own — rest of the page does not wait on it.
      const punchesSettled = punchEventsReq.then((punchEv) => {
        if (!cancelled()) {
          setPunchEventLog(punchEv.data ?? []);
          setPunchesLoading(false);
        }
        return punchEv.data ?? [];
      });

      try {
        try {
          const todayAtt = await todayReq;
          if (!cancelled()) {
            const row =
              todayAtt.data?.find((r) => r.attendance_date === todayStr) ??
              null;
            setTodayRow(row);
          }
        } catch {
          // Month fetch below still runs; surface error from the aggregate catch.
        }

        const [att, sum, pol] = await Promise.all([
          monthReq,
          summaryReq,
          policyReq,
        ]);
        if (cancelled()) return;

        const monthAttendance = (att.data ?? []).filter(
          (row) =>
            row.attendance_date >= bounds.from &&
            row.attendance_date <= bounds.to,
        );
        setMonthRows(monthAttendance);
        setSummary(sum.data);
        setPolicy(pol.data);
        setMonthLoading(false);

        const fromMonth = monthAttendance.find(
          (row) => row.attendance_date === todayStr,
        );
        if (fromMonth) setTodayRow(fromMonth);

        const punchEvents = await punchesSettled;
        if (cancelled()) return;

        const employeeId = me?.employee_id;
        if (employeeId) {
          void setAttendanceSnapshot(employeeId, {
            attendance: monthAttendance,
            summary: sum.data ?? null,
            monthKey: bounds.monthKey,
            punchEvents,
            policy: pol.data ?? null,
          });
          markEssScopeWarm("attendance", employeeId, bounds.monthKey);
        }
      } finally {
        if (!cancelled()) {
          setMonthLoading(false);
          setPunchesLoading(false);
        }
      }
    },
    [me?.employee_id, monthCursor, todayStr],
  );

  const [attendanceFocused, setAttendanceFocused] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const isCancelled = () => cancelled;
      const employeeId = me?.employee_id;
      const bounds = monthBounds(monthCursor);
      setAttendanceFocused(true);

      void (async () => {
        let savedAt: string | undefined;
        // Instant paint from splash/boot snapshot.
        if (employeeId) {
          const cached = await getAttendanceSnapshot(employeeId);
          if (!cancelled && cached) {
            savedAt = cached.savedAt;
            const sameMonth =
              !cached.monthKey || cached.monthKey === bounds.monthKey;
            const filtered = cached.attendance.filter(
              (row) =>
                row.attendance_date >= bounds.from &&
                row.attendance_date <= bounds.to,
            );
            if (sameMonth && filtered.length) setMonthRows(filtered);
            if (sameMonth && cached.summary) setSummary(cached.summary);
            if (cached.policy) setPolicy(cached.policy);
            if (sameMonth && cached.punchEvents?.length) {
              setPunchEventLog(cached.punchEvents);
            }
            const cachedToday = cached.attendance.find(
              (row) => row.attendance_date === todayStr,
            );
            if (cachedToday) {
              setTodayRow((prev) => prev ?? cachedToday);
            }
          }
        }

        // Same month session-warm + soft TTL — skip initial refetch on tab focus.
        if (
          employeeId &&
          shouldSkipEssRefetch(
            "attendance",
            employeeId,
            savedAt,
            bounds.monthKey,
          )
        ) {
          if (!cancelled) setError(null);
        } else {
          try {
            await refresh(monthCursor, { signalCancelled: isCancelled });
            if (!cancelled) setError(null);
          } catch (err) {
            if (!cancelled) {
              setError(
                err instanceof ApiClientError
                  ? err.message
                  : "Failed to load attendance",
              );
            }
          }
        }
      })();

      return () => {
        cancelled = true;
        setAttendanceFocused(false);
      };
    }, [me?.employee_id, monthCursor, refresh, todayStr]),
  );

  const quietAttendanceRefresh = useCallback(() => {
    void refresh(monthCursor, { quiet: true }).catch(() => undefined);
  }, [monthCursor, refresh]);

  useHrmsRealtimeRefresh({
    scopes: ATTENDANCE_REALTIME_SCOPES,
    employeeId: me?.employee_id,
    enabled: attendanceFocused,
    onRefresh: quietAttendanceRefresh,
  });

  const today = todayRow;
  const done = Boolean(today?.check_out_at);
  const punchedIn = Boolean(today?.check_in_at);
  const isOut = punchedIn && !done;

  useEffect(() => {
    const tick = () => {
      if (today?.check_in_at && !today.check_out_at) {
        setTimer(formatHmsSince(today.check_in_at));
      } else if (today?.total_hours != null) {
        setTimer(`${formatHours(today.total_hours)}:00`);
      } else {
        setTimer("00:00:00");
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [today?.check_in_at, today?.check_out_at, today?.total_hours]);

  async function runPunch(capture: SelfieCapturePayload | null) {
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const res = await essService.punch(
        capture
          ? {
              image_base64: capture.base64,
              ...(capture.base64Prev
                ? { image_base64_prev: capture.base64Prev }
                : {}),
              challenge_id: capture.challengeId,
              nonce: capture.nonce,
              session_token: capture.sessionToken,
            }
          : undefined,
      );
      const action = res.data?.action;
      const hours = res.data?.attendance?.total_hours;
      if (action === "check_in") {
        setMessage("Checked in successfully");
        setShowSuccess(true);
      } else {
        setMessage(
          hours != null
            ? `Checked out · total ${formatHours(hours)}`
            : "Checked out successfully",
        );
      }
      // Punch changed today — force one refresh of attendance + home.
      if (me?.employee_id) {
        invalidateEssScopes(me.employee_id, ["attendance", "home"]);
        invalidateEssScopeWarm("attendance", me.employee_id, monthKey);
      }
      setPunchSheet(null);
      setSelfie(null);
      await refresh();
    } catch (err) {
      // Challenge is one-time — force a fresh secure capture on retry.
      setSelfie(null);
      const raw =
        err instanceof ApiClientError ? err.message : "Punch failed";
      const msg = formatFaceMatchError(raw);
      setError(msg);
      // Show reject inside the camera sheet (not only on the punch sheet behind it).
      if (capture) setSelfieCameraOpen(true);
    } finally {
      setLoading(false);
    }
  }

  const needsSelfie = Boolean(
    policy?.selfie_required || policy?.face_at_punch_required,
  );
  const faceEnrolled = Boolean(policy?.face_enrolled);
  const [selfieCameraOpen, setSelfieCameraOpen] = useState(false);

  const reviewDemo = isReviewDemoUser(me?.email);
  const reviewRepunchAllowed = done && reviewDemo;

  function openPunchSheet(kind: "in" | "out") {
    if (
      (kind === "in" && punchedIn && !reviewRepunchAllowed) ||
      (kind === "out" && !isOut)
    ) {
      return;
    }
    setError(null);
    setSelfie(null);
    const needFace = Boolean(
      policy?.selfie_required || policy?.face_at_punch_required,
    );
    // Face match off → one-tap punch, then refresh attendance.
    if (!needFace) {
      void runPunch(null);
      return;
    }
    setPunchSheet(kind);
    if (needFace && Boolean(policy?.face_enrolled)) {
      setSelfieCameraOpen(true);
    }
  }

  const worked =
    isOut && today?.check_in_at
      ? hoursBetween(today.check_in_at)
      : Number(today?.total_hours ?? 0);
  const workedProgress = Math.min(1, Math.max(0, worked / DAILY_GOAL_H));

  /** Yellow dots: biometric in/out (and mid punches) along the 8.5h ring. */
  const biometricRingDots = useMemo(() => {
    const dayEvents = punchEventLog
      .filter((ev) => (ev.punched_at || "").slice(0, 10) === todayStr)
      .filter((ev) => isBiometricSource(ev.source))
      .sort((a, b) => a.punched_at.localeCompare(b.punched_at));

    const events: EssPunchEvent[] =
      dayEvents.length > 0
        ? dayEvents
        : today && isBiometricSource(today.source)
          ? [
              ...(today.check_in_at
                ? [
                    {
                      id: `${today.id}-bio-in`,
                      punch_action: "check_in",
                      punched_at: today.check_in_at,
                      source: today.source || "biometric",
                      employee_id: me?.employee_id ?? "",
                      client_channel: "hrms_sync",
                      capture_mode: "none",
                    } satisfies EssPunchEvent,
                  ]
                : []),
              ...(today.check_out_at
                ? [
                    {
                      id: `${today.id}-bio-out`,
                      punch_action: "check_out",
                      punched_at: today.check_out_at,
                      source: today.source || "biometric",
                      employee_id: me?.employee_id ?? "",
                      client_channel: "hrms_sync",
                      capture_mode: "none",
                    } satisfies EssPunchEvent,
                  ]
                : []),
            ]
          : [];

    if (events.length === 0) return [] as { id: string; cx: number; cy: number }[];

    const anchorIso =
      events.find((ev) => ev.punch_action === "check_in")?.punched_at ??
      events[0]?.punched_at ??
      today?.check_in_at;
    if (!anchorIso) return [];

    const anchorMs = new Date(anchorIso).getTime();
    if (!Number.isFinite(anchorMs)) return [];

    return events.map((ev) => {
      const atMs = new Date(ev.punched_at).getTime();
      const hoursFromAnchor = Number.isFinite(atMs)
        ? Math.max(0, (atMs - anchorMs) / 3_600_000)
        : 0;
      const point = ringPointForProgress(hoursFromAnchor / DAILY_GOAL_H);
      return { id: ev.id, ...point };
    });
  }, [punchEventLog, today, todayStr, me?.employee_id]);

  const lateDays = summary?.late_days ?? 0;
  const overtimeH = (summary?.total_overtime_minutes ?? 0) / 60;
  const firstName = me?.display_name?.split(/\s+/)[0] ?? "there";
  const calendar = useMemo(
    () => buildMonthGridMondayFirst(monthCursor),
    [monthCursor],
  );
  const isCurrentMonth = monthKey === todayStr.slice(0, 7);

  const selectedRow = useMemo(
    () =>
      selectedDate
        ? monthRows.find((row) => row.attendance_date === selectedDate) ?? null
        : null,
    [monthRows, selectedDate],
  );
  const selectedEvents = useMemo(() => {
    if (!selectedDate) return [] as EssPunchEvent[];
    const fromLog = punchEventLog.filter((ev) => {
      const day = (ev.punched_at || "").slice(0, 10);
      return day === selectedDate;
    });
    if (fromLog.length > 0) return fromLog;
    // Fallback before events API / for older days without event rows.
    if (!selectedRow) return [];
    return punchEvents(selectedRow).map(
      (ev, idx): EssPunchEvent => ({
        id: `${selectedRow.id}-${ev.kind}-${idx}`,
        attendance_id: selectedRow.id,
        punch_action: ev.kind === "in" ? "check_in" : "check_out",
        punched_at: ev.at,
        source: selectedRow.source,
        employee_id: me?.employee_id ?? "",
        client_channel: "ess_app",
        capture_mode: "none",
      }),
    );
  }, [selectedDate, selectedRow, punchEventLog, me?.employee_id]);

  const historyPreview = useMemo(() => {
    return [...monthRows]
      .filter((row) => row.check_in_at || row.check_out_at)
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date))
      .slice(0, 5);
  }, [monthRows]);

  const byDate = useMemo(() => {
    const map = new Map<string, EssAttendance>();
    for (const row of monthRows) map.set(row.attendance_date, row);
    return map;
  }, [monthRows]);

  if (showSuccess && today?.check_in_at && !today.check_out_at) {
    return (
      <Screen
        tabClearance
        banner={<OfflineBanner />}
        header={
          <AppHeader
            name={me?.display_name}
            title="Attendance Hub"
            showAvatar={false}
          />
        }
        contentStyle={styles.successScreen}
      >
        <View style={styles.successContent}>
          <View style={styles.successCheck}>
            <IconCheck size={64} color="#ffffff" />
          </View>
          <Text style={styles.successTitle}>Check-In Successful!</Text>
          <Text style={styles.successCopy}>
            Great to see you today. You are now officially clocked in.
          </Text>
          <Card style={styles.fact}>
            <View style={styles.factIcon}>
              <IconLocation size={22} color={colors.primary} />
            </View>
            <View>
              <Text style={styles.factLabel}>Location Verified</Text>
              <Text style={styles.factValue}>HQ Office</Text>
            </View>
          </Card>
          <Card style={styles.fact}>
            <View style={styles.factIcon}>
              <IconClock size={22} color={colors.primary} />
            </View>
            <View>
              <Text style={styles.factLabel}>Arrival Time</Text>
              <Text style={styles.factValue}>{formatTime(today.check_in_at)}</Text>
            </View>
          </Card>
          <Card style={styles.activeSession}>
            <View style={styles.activeSessionRow}>
              <View style={styles.activeDotCopy}>
                <View style={styles.activeDot} />
                <Text style={styles.activeTitle}>Active Session</Text>
              </View>
              <Text style={styles.activeTimer}>{timer}</Text>
            </View>
          </Card>
          <Button
            title="View Today's Schedule"
            icon={<IconChevronRight size={18} color="#ffffff" />}
            onPress={() => setShowSuccess(false)}
            style={{ width: "100%", marginTop: 8 }}
          />
          <Button
            title="Check out"
            variant="secondary"
            icon={<IconLogout size={18} color={colors.primary} />}
            onPress={() => {
              setShowSuccess(false);
              openPunchSheet("out");
            }}
            style={{ width: "100%" }}
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen
      scroll
      tabClearance
      animateEntrance={false}
      banner={<OfflineBanner />}
      header={
        <AppHeader
          title="Attendance Hub"
          name={me?.display_name}
          showAvatar={false}
        />
      }
      contentStyle={styles.content}
    >
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {message && !showSuccess ? <AlertBox tone="success">{message}</AlertBox> : null}

      <Card style={styles.hero}>
        <View style={styles.ring}>
          <Svg width={RING_SIZE} height={RING_SIZE} style={styles.ringSvg}>
            <Circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              stroke={colors.surfaceContainer}
              strokeWidth={RING_STROKE}
              fill="none"
            />
            <G transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}>
              <Circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                stroke={colors.primary}
                strokeWidth={RING_STROKE}
                fill="none"
                strokeLinecap="round"
                strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - workedProgress)}
              />
            </G>
            {biometricRingDots.map((dot) => (
              <Circle
                key={dot.id}
                cx={dot.cx}
                cy={dot.cy}
                r={BIOMETRIC_DOT_R}
                fill={BIOMETRIC_DOT}
                stroke="#FFFFFF"
                strokeWidth={2}
              />
            ))}
          </Svg>
          <View style={styles.ringCopy}>
            <Text style={styles.ringValue}>{formatHours(worked)}</Text>
            <Text style={styles.ringLabel}>of {DAILY_GOAL_H}h</Text>
          </View>
        </View>
        <View style={styles.greetingBlock}>
          <Text style={styles.greeting}>
            {greetingForNow()}, {firstName}
          </Text>
          <View style={styles.locationRow}>
            <IconLocation size={14} color={colors.primary} />
            <Text style={styles.meta}>HQ Office</Text>
            {punchedIn ? <Text style={styles.verified}>Verified</Text> : null}
          </View>
        </View>
        <View style={styles.punchButtons}>
          <Button
            title={reviewRepunchAllowed ? "Check In again" : "Check In"}
            icon={<IconLogin size={18} color="#ffffff" />}
            loading={loading && !isOut}
            disabled={punchedIn && !reviewRepunchAllowed}
            onPress={() => openPunchSheet("in")}
            style={{ flex: 1, paddingVertical: 12, paddingHorizontal: 8 }}
          />
          <Button
            title="Check Out"
            icon={<IconLogout size={18} color={colors.primary} />}
            variant="punchOut"
            loading={loading && isOut}
            disabled={!isOut}
            onPress={() => openPunchSheet("out")}
            style={{ flex: 1, paddingVertical: 12, paddingHorizontal: 8 }}
          />
        </View>
        {policy?.geofence_required ? (
          <Text style={styles.hint}>Location required for punch</Text>
        ) : null}
      </Card>

      {reviewDemo ? <FaceMatchLab context="attendance" /> : null}

      <AppModal
        visible={punchSheet !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPunchSheet(null)}
      >
        <View style={styles.punchBackdrop}>
          <View style={styles.punchSheet}>
            <Text style={styles.punchTitle}>
              {punchSheet === "in" ? "Check in" : "Check out"}
            </Text>
            <Text style={styles.punchCopy}>
              {needsSelfie
                ? faceEnrolled
                  ? `${punchSheet === "out" ? "Check-out" : "Check-in"}: open the camera and capture a selfie. It must match your enrolled profile selfie by at least ${Math.round((policy?.face_match_threshold ?? 0.40) * 100)}%.`
                  : policy?.enrollment_required_message ||
                    "Complete selfie enrollment first. Then check-in / check-out will match your live face against that selfie."
                : `Confirm punch${policy?.geofence_required ? " at your work location" : ""}.`}
            </Text>
            {needsSelfie && !faceEnrolled ? (
              <Button
                title="Complete selfie enrollment"
                variant="secondary"
                onPress={() => {
                  setPunchSheet(null);
                  router.push({
                    pathname: "/face-verify",
                    params: {
                      mode: "enroll",
                      next: "/(tabs)/attendance",
                    },
                  });
                }}
              />
            ) : null}
            {needsSelfie && faceEnrolled ? (
              <Button
                title={
                  selfie
                    ? "Selfie ready — retake"
                    : punchSheet === "out"
                      ? "Open camera for check-out"
                      : "Open camera for check-in"
                }
                variant="secondary"
                onPress={() => {
                  setError(null);
                  setSelfie(null);
                  setSelfieCameraOpen(true);
                }}
              />
            ) : null}
            <View style={styles.punchActions}>
              <Button
                title="Cancel"
                variant="secondary"
                onPress={() => {
                  setPunchSheet(null);
                  setSelfieCameraOpen(false);
                }}
                style={{ flex: 1 }}
              />
              <Button
                title={
                  punchSheet === "in" ? "Confirm check in" : "Confirm check out"
                }
                loading={loading}
                disabled={
                  (needsSelfie && !faceEnrolled) ||
                  (needsSelfie && faceEnrolled && !selfie)
                }
                onPress={() => void runPunch(needsSelfie ? selfie : null)}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </AppModal>

      <SelfieCaptureModal
        visible={selfieCameraOpen}
        busy={loading}
        purpose="punch"
        submitError={selfieCameraOpen ? error : null}
        onClose={() => {
          setSelfieCameraOpen(false);
          // Keep punch sheet open so user can retry camera / cancel.
        }}
        onCaptured={(payload) => {
          setError(null);
          setSelfie(payload);
          setSelfieCameraOpen(false);
          // Auto-submit so check-in and check-out both punch with this live face.
          void runPunch(payload);
        }}
      />

      <AppModal
        visible={selectedDate !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedDate(null)}
      >
        <View style={styles.punchBackdrop}>
          <View style={styles.daySheet}>
            <View style={styles.daySheetHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.punchTitle}>Day history</Text>
                <Text style={styles.punchCopy}>
                  {selectedDate
                    ? formatDisplayDateDDMMYYYY(selectedDate)
                    : ""}
                </Text>
              </View>
              <Pressable
                accessibilityLabel="Close day history"
                onPress={() => setSelectedDate(null)}
                style={styles.monthNav}
              >
                <Text style={styles.closeText}>Close</Text>
              </Pressable>
            </View>

            {!selectedRow && punchesLoading ? (
              <PunchRowsSkeleton count={3} />
            ) : !selectedRow ? (
              <EmptyState
                title="No punches"
                description="No attendance recorded for this date."
                icon={<IconFingerprint size={20} color={colors.primary} />}
              />
            ) : (
              <View style={styles.dayDetail}>
                <View style={styles.dayStatusRow}>
                  <Text style={styles.dayStatus}>
                    {formatAttendanceStatus(selectedRow.attendance_status)}
                  </Text>
                  <Text style={styles.dayHours}>
                    {formatHoursLabel(selectedRow.total_hours)}
                  </Text>
                </View>
                <Text style={styles.eventCount}>
                  {punchesLoading
                    ? "Updating punches…"
                    : `${selectedEvents.length} punch event${selectedEvents.length === 1 ? "" : "s"}`}
                </Text>
                {punchesLoading && selectedEvents.length === 0 ? (
                  <PunchRowsSkeleton count={3} />
                ) : null}
                {selectedEvents.map((event) => {
                  const isIn = event.punch_action === "check_in";
                  const isMid = event.punch_action === "punch";
                  const coords = formatCoords(event.latitude, event.longitude);
                  const score =
                    event.face_match_score != null
                      ? `${Math.round(Number(event.face_match_score) * 100)}% match`
                      : null;
                  return (
                    <View key={event.id} style={styles.eventRow}>
                      <View style={styles.eventIcon}>
                        {isIn || isMid ? (
                          <IconLogin size={18} color={colors.primary} />
                        ) : (
                          <IconLogout size={18} color={colors.primary} />
                        )}
                      </View>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.eventTitle}>
                          {punchActionLabel(event.punch_action, event.source)}
                        </Text>
                        <Text style={styles.eventMeta}>
                          {formatTime(event.punched_at)} ·{" "}
                          {platformLabel(event.client_platform, event.source)}
                        </Text>
                        {coords ? (
                          <Text style={styles.eventMeta}>
                            Location {coords}
                          </Text>
                        ) : (
                          <Text style={styles.eventMeta}>
                            Location not captured
                          </Text>
                        )}
                        {event.capture_mode === "face_match" || score ? (
                          <Text style={styles.eventMeta}>
                            Face verification
                            {score ? ` · ${score}` : ""}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
                <Pressable
                  onPress={() => {
                    const date = selectedDate;
                    setSelectedDate(null);
                    router.push({
                      pathname: "/(tabs)/attendance/correction",
                      params: date ? { date } : undefined,
                    });
                  }}
                >
                  <Text style={styles.reportLink}>Request correction</Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      </AppModal>

      <View style={styles.statGrid}>
        <Metric
          icon={<IconClock size={20} color={colors.primary} />}
          label="Overtime"
          value={overtimeH > 0 ? `${overtimeH.toFixed(1)}h` : "0h"}
          track={colors.primaryFixed}
          accent={colors.primaryContainer}
          pct={overtimeH * 20}
          hint={
            overtimeH > 0
              ? `+${Math.round((overtimeH / DAILY_GOAL_H) * 100)}%`
              : undefined
          }
        />
        <Metric
          icon={<IconAlert size={20} color={colors.error} />}
          label="Late Days"
          value={String(lateDays)}
          track={colors.surfaceHighest}
          accent={colors.primaryContainer}
          pct={lateDays === 0 ? 100 : 40}
          hint={lateDays === 0 ? "Perfect" : "This month"}
        />
      </View>

      <Card style={styles.calendarCard}>
        <View style={styles.calendarHeader}>
          <Pressable
            accessibilityLabel="Previous month"
            onPress={() =>
              setMonthCursor(
                new Date(
                  monthCursor.getFullYear(),
                  monthCursor.getMonth() - 1,
                  1,
                ),
              )
            }
            style={styles.monthNav}
          >
            <IconBack size={18} color={colors.onSurface} />
          </Pressable>
          <View style={styles.calendarTitleBlock}>
            <Text style={styles.calendarTitle}>{calendar.label}</Text>
            <Text style={styles.calendarHint}>
              {monthLoading
                ? "Updating calendar…"
                : isCurrentMonth
                  ? "This month"
                  : "Tap a date for punches"}
            </Text>
          </View>
          <Pressable
            accessibilityLabel="Next month"
            onPress={() =>
              setMonthCursor(
                new Date(
                  monthCursor.getFullYear(),
                  monthCursor.getMonth() + 1,
                  1,
                ),
              )
            }
            style={styles.monthNav}
          >
            <IconChevronRight size={18} color={colors.onSurface} />
          </Pressable>
        </View>

        <View style={styles.weekdays}>
          {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => (
            <Text key={day} style={styles.weekday}>
              {day}
            </Text>
          ))}
        </View>

        <View style={styles.days}>
          {calendar.cells.map((cell, index) => {
            if (!cell.inMonth || !cell.iso) {
              return (
                <View key={`pad-${index}`} style={styles.dayCell}>
                  <Text style={[styles.dayText, styles.outMonth]}>{cell.day}</Text>
                </View>
              );
            }
            const row = byDate.get(cell.iso);
            const isToday = cell.iso === todayStr;
            const isSelected = cell.iso === selectedDate;
            const dotColor = dayDotColor(row);
            return (
              <Pressable
                key={cell.iso}
                style={styles.dayCell}
                onPress={() => setSelectedDate(cell.iso)}
                accessibilityLabel={`Attendance for ${cell.iso}`}
              >
                <View
                  style={[
                    styles.day,
                    isToday ? styles.today : null,
                    isSelected && !isToday ? styles.daySelected : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.dayText,
                      isToday ? styles.todayText : null,
                      isSelected && !isToday ? styles.daySelectedText : null,
                    ]}
                  >
                    {cell.day}
                  </Text>
                  {isToday || dotColor ? (
                    <View
                      style={[
                        styles.dayDot,
                        {
                          backgroundColor: isToday
                            ? "#ffffff"
                            : (dotColor ?? colors.success),
                        },
                      ]}
                    />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.legend}>
          <View style={styles.legendItem}>
            <View
              style={[styles.legendDot, { backgroundColor: colors.success }]}
            />
            <Text style={styles.legendText}>Present</Text>
          </View>
          <View style={styles.legendItem}>
            <View
              style={[styles.legendDot, { backgroundColor: colors.error }]}
            />
            <Text style={styles.legendText}>Late</Text>
          </View>
        </View>
      </Card>

      <Card style={styles.recentCard}>
        <Pressable
          style={styles.historyHeader}
          onPress={() => router.push("/(tabs)/attendance/history")}
          accessibilityRole="button"
          accessibilityLabel="Open full attendance history"
        >
          <View style={{ flex: 1 }}>
            <Text style={styles.sectionHeading}>History</Text>
            <Text style={styles.historySub}>
              Punch times for {calendar.label}
            </Text>
          </View>
          <IconChevronRight size={18} color={colors.primary} />
        </Pressable>

        {monthLoading && historyPreview.length === 0 ? (
          <PunchRowsSkeleton count={3} />
        ) : historyPreview.length === 0 && !punchesLoading ? (
          <EmptyState
            title="No punches this month"
            description="Check in to start building your attendance history."
            icon={<IconFingerprint size={20} color={colors.primary} />}
          />
        ) : historyPreview.length === 0 && punchesLoading ? (
          <PunchRowsSkeleton count={3} />
        ) : (
          <>
            {punchesLoading ? (
              <Text style={styles.historyUpdating}>Updating punches…</Text>
            ) : null}
            {historyPreview.map((row) => {
              const events = punchEvents(row);
              return (
                <Pressable
                  key={row.id}
                  style={styles.activity}
                  onPress={() => setSelectedDate(row.attendance_date)}
                >
                  <View style={styles.activityIcon}>
                    <IconClock size={18} color={colors.onSurfaceVariant} />
                  </View>
                  <View style={styles.activityCopy}>
                    <Text style={styles.activityTitle}>
                      {formatDisplayDateDDMMYYYY(row.attendance_date)}
                    </Text>
                    <Text style={styles.activityMeta}>
                      {events.length} event{events.length === 1 ? "" : "s"} ·{" "}
                      {formatTime(row.check_in_at)}
                      {row.check_out_at
                        ? ` – ${formatTime(row.check_out_at)}`
                        : ""}
                    </Text>
                  </View>
                  <IconChevronRight size={16} color={colors.outlineVariant} />
                </Pressable>
              );
            })}
          </>
        )}

        <Pressable onPress={() => router.push("/(tabs)/attendance/history")}>
          <Text style={styles.reportLink}>View full history</Text>
        </Pressable>
      </Card>

      <View style={styles.requests}>
        {[
          {
            label: "Correction",
            href: "/(tabs)/attendance/correction" as const,
            Icon: IconEdit,
          },
          {
            label: "On Duty",
            href: "/(tabs)/attendance/on-duty" as const,
            Icon: IconBriefcase,
          },
          {
            label: "Comp Off",
            href: "/(tabs)/attendance/compoff" as const,
            Icon: IconCalendar,
          },
        ].map((item) => {
          const Icon = item.Icon;
          return (
            <Pressable
              key={item.label}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              style={({ pressed }) => [
                styles.requestPill,
                pressed && styles.requestPressed,
              ]}
              onPress={() => router.push(item.href)}
            >
              <View style={styles.requestIcon}>
                <Icon size={22} color={colors.primary} />
              </View>
              <Text style={styles.requestText} numberOfLines={1}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Screen>
  );
}

function Metric({
  icon,
  label,
  value,
  track,
  accent,
  pct,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  track: string;
  accent: string;
  pct: number;
  hint?: string;
}) {
  return (
    <Card style={styles.metric}>
      <View style={styles.metricTop}>
        {icon}
        {hint ? (
          <Text
            style={[
              styles.metricHint,
              {
                color:
                  hint === "Perfect" ? colors.success : colors.primary,
              },
            ]}
          >
            {hint}
          </Text>
        ) : null}
      </View>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
      <View style={[styles.metricTrack, { backgroundColor: track }]}>
        <View
          style={[
            styles.metricFill,
            {
              width: `${Math.min(100, pct)}%` as `${number}%`,
              backgroundColor: accent,
            },
          ]}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 20, gap: 24 },
  hero: { alignItems: "center", gap: 18, paddingVertical: 26 },
  ring: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  ringSvg: { position: "absolute" },
  ringCopy: { alignItems: "center" },
  ringValue: {
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.6,
    color: colors.onSurface,
    fontVariant: ["tabular-nums"],
  },
  ringLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.9,
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
  },
  greetingBlock: { alignItems: "center", gap: 8 },
  greeting: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.4,
    color: colors.onSurface,
  },
  locationRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  meta: { fontSize: 13, color: colors.onSurfaceVariant },
  hint: { fontSize: 12, color: colors.onSurfaceVariant },
  verified: {
    borderRadius: RADIUS_FULL,
    backgroundColor: "#d1fae5",
    paddingHorizontal: 8,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    color: "#065f46",
    overflow: "hidden",
  },
  punchButtons: { width: "100%", flexDirection: "row", gap: 12 },
  punchBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(11,28,48,0.4)",
    padding: 16,
  },
  punchSheet: {
    gap: 16,
    borderRadius: 24,
    backgroundColor: colors.surfaceLowest,
    padding: 22,
    borderCurve: "continuous",
  },
  daySheet: {
    gap: 16,
    borderRadius: 24,
    backgroundColor: colors.surfaceLowest,
    padding: 22,
    borderCurve: "continuous",
    maxHeight: "70%",
  },
  daySheetHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  punchTitle: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.4,
    color: colors.onSurface,
  },
  punchCopy: { fontSize: 14, lineHeight: 21, color: colors.onSurfaceVariant },
  punchActions: { flexDirection: "row", gap: 12 },
  closeText: { fontSize: 14, fontWeight: "600", color: colors.primary },
  dayDetail: { gap: 12 },
  dayStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  dayStatus: {
    fontSize: 13,
    fontWeight: "700",
    textTransform: "capitalize",
    color: colors.primary,
  },
  dayHours: { fontSize: 13, color: colors.onSurfaceVariant },
  eventCount: { fontSize: 12, color: colors.onSurfaceVariant },
  eventRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(200,206,220,0.45)",
    paddingTop: 12,
  },
  eventIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.primaryMuted,
  },
  eventTitle: { fontSize: 14, fontWeight: "600", color: colors.onSurface },
  eventMeta: { marginTop: 2, fontSize: 12, color: colors.onSurfaceVariant },
  statGrid: { flexDirection: "row", gap: 12 },
  metric: { flex: 1, gap: 4 },
  metricTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  metricLabel: { marginTop: 4, fontSize: 14, color: colors.onSurfaceVariant },
  metricValue: {
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.4,
    color: colors.onSurface,
    fontVariant: ["tabular-nums"],
  },
  metricHint: {
    borderRadius: RADIUS_FULL,
    backgroundColor: "#d1fae5",
    paddingHorizontal: 8,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: "700",
    overflow: "hidden",
  },
  metricTrack: {
    height: 6,
    overflow: "hidden",
    borderRadius: RADIUS_FULL,
    marginTop: 8,
  },
  metricFill: { height: "100%", borderRadius: RADIUS_FULL },
  calendarCard: { padding: 20, gap: 8 },
  calendarHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
    gap: 8,
  },
  calendarTitleBlock: { flex: 1, alignItems: "center", gap: 2 },
  calendarTitle: {
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: colors.onSurface,
  },
  calendarHint: { fontSize: 12, color: colors.onSurfaceVariant },
  monthNav: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.surfaceContainer,
  },
  weekdays: { flexDirection: "row", marginBottom: 4 },
  weekday: {
    width: "14.28%",
    textAlign: "center",
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
  },
  days: { flexDirection: "row", flexWrap: "wrap" },
  dayCell: {
    width: "14.28%",
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  day: {
    width: 36,
    height: 36,
    borderRadius: RADIUS_FULL,
    alignItems: "center",
    justifyContent: "center",
  },
  today: { backgroundColor: colors.primaryContainer },
  daySelected: {
    backgroundColor: colors.primaryMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.primary,
  },
  dayText: { fontSize: 14, color: colors.onSurface },
  todayText: { color: "#ffffff", fontWeight: "700" },
  daySelectedText: { color: colors.primary, fontWeight: "700" },
  outMonth: { color: colors.outlineVariant, fontSize: 13 },
  dayDot: {
    position: "absolute",
    bottom: 3,
    width: 4,
    height: 4,
    borderRadius: RADIUS_FULL,
  },
  legend: { marginTop: 8, flexDirection: "row", gap: 16 },
  legendItem: { flexDirection: "row", gap: 6, alignItems: "center" },
  legendDot: { width: 8, height: 8, borderRadius: RADIUS_FULL },
  legendText: { fontSize: 12, color: colors.onSurfaceVariant },
  recentCard: { gap: 12 },
  historyUpdating: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
  },
  historyHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sectionHeading: {
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: colors.onSurface,
  },
  historySub: { marginTop: 2, fontSize: 12, color: colors.onSurfaceVariant },
  activity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(200,206,220,0.45)",
    paddingTop: 12,
  },
  activityIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.primaryMuted,
  },
  activityCopy: { flex: 1 },
  activityTitle: { fontSize: 14, fontWeight: "600", color: colors.onSurface },
  activityMeta: { marginTop: 2, fontSize: 12, color: colors.onSurfaceVariant },
  reportLink: {
    paddingTop: 4,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "600",
    color: colors.primary,
  },
  requests: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  requestPill: {
    flex: 1,
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    backgroundColor: colors.surfaceLowest,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(200,206,220,0.55)",
    paddingHorizontal: 8,
    paddingVertical: 14,
    borderCurve: "continuous",
  },
  requestPressed: { opacity: 0.85 },
  requestIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primaryMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(11,87,208,0.12)",
    borderCurve: "continuous",
  },
  requestText: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.primary,
    textAlign: "center",
  },
  successScreen: { justifyContent: "center" },
  successContent: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 24,
    gap: 12,
  },
  successCheck: {
    width: 128,
    height: 128,
    marginBottom: 12,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.success,
  },
  successTitle: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
    color: colors.onSurface,
    textAlign: "center",
  },
  successCopy: {
    maxWidth: 280,
    textAlign: "center",
    fontSize: 16,
    lineHeight: 22,
    color: colors.onSurfaceVariant,
  },
  fact: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  factIcon: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    backgroundColor: colors.primaryMuted,
    borderCurve: "continuous",
  },
  factLabel: { fontSize: 12, fontWeight: "600", color: colors.onSurfaceVariant },
  factValue: {
    marginTop: 2,
    fontSize: 18,
    fontWeight: "600",
    color: colors.onSurface,
  },
  activeSession: {
    width: "100%",
    backgroundColor: colors.primaryMuted,
    borderColor: "rgba(11,87,208,0.12)",
  },
  activeSessionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  activeDotCopy: { flexDirection: "row", alignItems: "center", gap: 8 },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: RADIUS_FULL,
    backgroundColor: colors.success,
  },
  activeTitle: { fontSize: 14, fontWeight: "600", color: colors.onSurface },
  activeTimer: {
    fontSize: 24,
    fontWeight: "700",
    color: colors.primary,
    fontVariant: ["tabular-nums"],
  },
});
