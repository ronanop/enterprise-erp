import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SubHeader } from "@/components/AppHeader";
import { IconFingerprint, IconLogin, IconLogout } from "@/components/icons";
import {
  Card,
  EmptyState,
  ErrorBox,
  FilterChips,
  Screen,
  SearchField,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import {
  getAttendanceSnapshot,
  markEssScopeWarm,
  setAttendanceSnapshot,
  shouldSkipEssRefetch,
} from "@/lib/ess-snapshot-cache";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import type { EssAttendance, EssPunchEvent } from "@/types/api";
import { colors } from "@/theme/colors";
import {
  formatDisplayDateDDMMYYYY,
  formatHoursLabel,
  formatTime,
} from "@/utils/datetime";

const FILTERS = ["All", "Present", "Absent", "Late", "Overtime"];

function punchEventsFromRow(row: EssAttendance) {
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

function eventsForDay(
  row: EssAttendance,
  log: EssPunchEvent[],
  employeeId?: string | null,
): EssPunchEvent[] {
  const fromLog = log.filter(
    (ev) => (ev.punched_at || "").slice(0, 10) === row.attendance_date,
  );
  if (fromLog.length > 0) return fromLog;
  return punchEventsFromRow(row).map(
    (ev, idx): EssPunchEvent => ({
      id: `${row.id}-${ev.kind}-${idx}`,
      attendance_id: row.id,
      punch_action: ev.kind === "in" ? "check_in" : "check_out",
      punched_at: ev.at,
      source: row.source,
      employee_id: employeeId ?? "",
      client_channel: "ess_app",
      capture_mode: "none",
    }),
  );
}

export default function AttendanceHistoryScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const [rows, setRows] = useState<EssAttendance[]>([]);
  const [punchEventLog, setPunchEventLog] = useState<EssPunchEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const employeeId = me?.employee_id;
      if (employeeId) {
        const cached = await getAttendanceSnapshot(employeeId);
        if (!cancelled && cached?.attendance?.length) {
          setRows(cached.attendance);
          if (cached.punchEvents?.length) {
            setPunchEventLog(cached.punchEvents);
          }
        }
        if (
          cached?.monthKey &&
          shouldSkipEssRefetch(
            "attendance",
            employeeId,
            cached.savedAt,
            cached.monthKey,
          )
        ) {
          return;
        }
      }
      try {
        const [res, punchEv] = await Promise.all([
          essService.attendance(),
          essService.punchEvents().catch(() => ({ data: [] as EssPunchEvent[] })),
        ]);
        if (cancelled) return;
        const attendance = res.data ?? [];
        const events = punchEv.data ?? [];
        setRows(attendance);
        setPunchEventLog(events);
        setError(null);
        if (employeeId) {
          const prev = await getAttendanceSnapshot(employeeId);
          const monthKey =
            prev?.monthKey ?? new Date().toISOString().slice(0, 7);
          void setAttendanceSnapshot(employeeId, {
            attendance,
            summary: prev?.summary ?? null,
            monthKey,
            punchEvents: events,
            policy: prev?.policy ?? null,
          });
          markEssScopeWarm("attendance", employeeId, monthKey);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof ApiClientError
              ? err.message
              : "Failed to load history",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [me?.employee_id]);

  const stats = useMemo(() => {
    let present = 0;
    let late = 0;
    let ot = 0;
    for (const row of rows) {
      const status = row.attendance_status.toLowerCase();
      if (status.includes("present")) present += 1;
      if (isLate(row)) late += 1;
      const hours = Number(row.total_hours) || 0;
      if (hours > 8) ot += hours - 8;
    }
    return { total: rows.length, present, late, ot };
  }, [rows]);

  const filtered = useMemo(() => {
    return rows
      .filter((row) => {
        const status = row.attendance_status.toLowerCase();
        const q = query.trim().toLowerCase();
        if (q && !`${row.attendance_date} ${status}`.includes(q)) return false;
        if (filter === "Present") return status.includes("present");
        if (filter === "Absent") return status.includes("absent");
        if (filter === "Late") return isLate(row);
        if (filter === "Overtime") return Number(row.total_hours) > 8;
        return true;
      })
      .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date));
  }, [rows, query, filter]);

  return (
    <Screen
      scroll
      tabClearance
      header={<SubHeader title="History" />}
      contentStyle={styles.content}
    >
      {error ? <ErrorBox>{error}</ErrorBox> : null}

      <SearchField
        value={query}
        onChange={setQuery}
        placeholder="Search by date or status..."
      />
      <FilterChips options={FILTERS} value={filter} onChange={setFilter} />

      <View style={styles.section}>
        <Text style={styles.sectionHeading}>Monthly Overview</Text>
        <View style={styles.stats}>
          <Stat label="Total Days" value={String(stats.total)} />
          <Stat label="Present" value={String(stats.present)} />
          <Stat label="Late" value={String(stats.late).padStart(2, "0")} />
          <Stat label="Overtime" value={`${stats.ot.toFixed(0)}h`} />
        </View>
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionHeading}>Past Records</Text>
          <Pressable
            onPress={() => router.push("/(tabs)/attendance/correction")}
          >
            <Text style={styles.link}>Request correction</Text>
          </Pressable>
        </View>

        {filtered.length === 0 ? (
          <EmptyState
            title="No records"
            description="Try another filter or date range."
            icon={<IconFingerprint size={20} color={colors.primary} />}
          />
        ) : (
          filtered.map((row) => {
            const hours = Number(row.total_hours) || 0;
            const overtime = hours > 8;
            const late = isLate(row);
            const events = eventsForDay(row, punchEventLog, me?.employee_id);
            const expanded = expandedId === row.id;
            return (
              <Card key={row.id} style={styles.row}>
                <Pressable
                  onPress={() =>
                    setExpandedId(expanded ? null : row.id)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`Attendance on ${row.attendance_date}`}
                >
                  <View style={styles.rowTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.date}>
                        {formatDisplayDateDDMMYYYY(row.attendance_date)}
                      </Text>
                      <Text style={styles.meta}>
                        {events.length} punch event
                        {events.length === 1 ? "" : "s"}
                        {events.length > 0
                          ? ` · ${formatTime(row.check_in_at)}${
                              row.check_out_at
                                ? ` – ${formatTime(row.check_out_at)}`
                                : ""
                            }`
                          : ""}
                      </Text>
                    </View>
                    <View style={styles.badges}>
                      <Text style={styles.status}>
                        {row.attendance_status === "checked_in"
                          ? "Checked in"
                          : row.attendance_status === "half_day"
                            ? "Half day"
                            : row.attendance_status.replace(/_/g, " ")}
                      </Text>
                      {late ? <Text style={styles.lateBadge}>Late</Text> : null}
                      {overtime ? (
                        <Text style={styles.otBadge}>OT</Text>
                      ) : null}
                    </View>
                  </View>
                </Pressable>

                {expanded ? (
                  <View style={styles.timeline}>
                    {events.length === 0 ? (
                      <Text style={styles.meta}>No punch times recorded.</Text>
                    ) : (
                      events.map((event) => {
                        const isIn = event.punch_action === "check_in";
                        const isMid = event.punch_action === "punch";
                        const coords = formatCoords(
                          event.latitude,
                          event.longitude,
                        );
                        const score =
                          event.face_match_score != null
                            ? `${Math.round(Number(event.face_match_score) * 100)}% match`
                            : null;
                        return (
                          <View key={event.id} style={styles.eventRow}>
                            <View style={styles.eventIcon}>
                              {isIn || isMid ? (
                                <IconLogin size={16} color={colors.primary} />
                              ) : (
                                <IconLogout size={16} color={colors.primary} />
                              )}
                            </View>
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text style={styles.eventLabel}>
                                {punchActionLabel(
                                  event.punch_action,
                                  event.source,
                                )}
                              </Text>
                              <Text style={styles.eventDetail}>
                                {formatTime(event.punched_at)} ·{" "}
                                {platformLabel(
                                  event.client_platform,
                                  event.source,
                                )}
                              </Text>
                              <Text style={styles.eventDetail}>
                                {coords
                                  ? `Location ${coords}`
                                  : "Location not captured"}
                              </Text>
                              {event.capture_mode === "face_match" || score ? (
                                <Text style={styles.eventDetail}>
                                  Face verification
                                  {score ? ` · ${score}` : ""}
                                </Text>
                              ) : null}
                            </View>
                          </View>
                        );
                      })
                    )}
                  </View>
                ) : null}

                <View style={styles.rowFooter}>
                  <Text style={styles.hours}>
                    {formatHoursLabel(row.total_hours)}
                  </Text>
                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: "/(tabs)/attendance/correction",
                        params: { date: row.attendance_date },
                      })
                    }
                  >
                    <Text style={styles.link}>Correct this day</Text>
                  </Pressable>
                </View>
              </Card>
            );
          })
        )}
      </View>
    </Screen>
  );
}

function isLate(row: EssAttendance) {
  if (!row.check_in_at) return false;
  const hours = new Date(row.check_in_at).getHours();
  const minutes = new Date(row.check_in_at).getMinutes();
  return hours > 9 || (hours === 9 && minutes > 30);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 16, gap: 16 },
  section: { gap: 10 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionHeading: { fontSize: 18, fontWeight: "600", color: colors.onSurface },
  link: { fontSize: 14, fontWeight: "500", color: colors.primary },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  stat: { width: "48%", gap: 4 },
  statLabel: { fontSize: 12, color: colors.onSurfaceVariant },
  statValue: { fontSize: 22, fontWeight: "700", color: colors.onSurface },
  row: { gap: 12 },
  rowTop: { flexDirection: "row", gap: 12 },
  date: { fontWeight: "700", color: colors.onSurface },
  meta: { marginTop: 4, fontSize: 12, color: colors.onSurfaceVariant },
  badges: { alignItems: "flex-end", gap: 4 },
  status: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "capitalize",
    color: colors.primary,
  },
  lateBadge: {
    overflow: "hidden",
    borderRadius: 999,
    backgroundColor: "#ffdad6",
    paddingHorizontal: 8,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: "700",
    color: colors.error,
  },
  otBadge: {
    overflow: "hidden",
    borderRadius: 999,
    backgroundColor: colors.primaryFixed,
    paddingHorizontal: 8,
    paddingVertical: 2,
    fontSize: 10,
    fontWeight: "700",
    color: colors.primary,
  },
  timeline: {
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(195,198,215,0.25)",
    paddingTop: 10,
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  eventIcon: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    backgroundColor: colors.primaryMuted,
  },
  eventLabel: { fontSize: 13, fontWeight: "600", color: colors.onSurface },
  eventDetail: {
    fontSize: 12,
    color: colors.onSurfaceVariant,
    fontVariant: ["tabular-nums"],
  },
  rowFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "rgba(195,198,215,0.25)",
    paddingTop: 10,
  },
  hours: { fontSize: 12, color: colors.onSurfaceVariant },
});
