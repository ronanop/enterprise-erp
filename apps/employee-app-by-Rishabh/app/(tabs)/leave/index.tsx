import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { AppHeader } from "@/components/AppHeader";
import { OfflineBanner } from "@/components/OfflineBanner";
import {
  IconCalendar,
  IconChevronRight,
  IconClose,
  IconPlus,
} from "@/components/icons";
import { MonthRangeCalendar } from "@/components/MonthRangeCalendar";
import {
  AppModal,
  Button,
  Card,
  EmptyState,
  ErrorBox,
  BalanceCardsSkeleton,
  PunchRowsSkeleton,
  Screen,
  StatusBadge,
  leaveStatusTone,
  TextField,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import {
  getLeaveSnapshot,
  invalidateEssScopeWarm,
  invalidateEssScopes,
  markEssScopeWarm,
  setLeaveSnapshot,
  shouldSkipEssRefetch,
} from "@/lib/ess-snapshot-cache";
import { useHrmsRealtimeRefresh } from "@/hooks/use-hrms-realtime-refresh";
import {
  canonicalLeaveName,
  leaveFeatureRank,
  looksLikeUuid,
  pickFeaturedLeaveBalances,
} from "@/lib/leave-balance-display";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import type {
  EssLeaveBalance,
  EssLeaveRequest,
  EssLeaveType,
  HrmsLeaveBalance,
} from "@/types/api";
import { colors, radii } from "@/theme/colors";
import { GUTTER, RADIUS_CARD, RADIUS_FULL } from "@/theme/tokens";
import {
  formatDisplayDateDDMMYYYY,
  formatLeaveRangeLine,
} from "@/utils/datetime";
import { leaveStatusDisplay } from "@/utils/leave-status";

const LEAVE_REALTIME_SCOPES = ["leave", "home"];

const LEAVE_PORTIONS = [
  { id: "full_day" as const, label: "Full day" },
  { id: "first_half" as const, label: "First half" },
  { id: "second_half" as const, label: "Second half" },
];

export default function LeaveScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const [types, setTypes] = useState<EssLeaveType[]>([]);
  const [balances, setBalances] = useState<EssLeaveBalance[]>([]);
  const [hrmsBalances, setHrmsBalances] = useState<HrmsLeaveBalance[]>([]);
  const [requests, setRequests] = useState<EssLeaveRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showApply, setShowApply] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Balances / requests boxes only — page shell stays painted. Start true for first paint skeleton. */
  const [sectionLoading, setSectionLoading] = useState(true);
  const [step, setStep] = useState(1);
  const [applyCalendarCursor, setApplyCalendarCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [daysCount, setDaysCount] = useState("1");
  const [portion, setPortion] = useState<
    "full_day" | "first_half" | "second_half"
  >("full_day");
  const [reason, setReason] = useState("");

  const typeName = useMemo(() => {
    const map = new Map(types.map((t) => [t.id, t.leave_type_name]));
    return (id: string) => map.get(id) ?? "Leave";
  }, [types]);
  const balanceCards = useMemo(() => {
    const themes = [
      { stroke: "#2563eb", soft: "#dbe1ff" },
      { stroke: "#ba1a1a", soft: "#ffdad6" },
    ];
    const hrmsLabel = (row: HrmsLeaveBalance) => {
      const code = (row.leave_type_code || "").trim();
      const matched = types.find(
        (t) =>
          (t.leave_type_code ?? "").toUpperCase() === code.toUpperCase(),
      );
      return canonicalLeaveName(
        code || matched?.leave_type_code,
        row.leave_type_name || matched?.leave_type_name,
      );
    };
    // Prefer live HRMS balances when present (poll / push refresh) over ERP snapshot.
    if (hrmsBalances.length > 0) {
      // HRMS sometimes returns leave_type.id as leave_type_code with a null name.
      const usable = hrmsBalances.filter((row) => {
        const name = (row.leave_type_name || "").trim();
        const code = (row.leave_type_code || "").trim();
        return (name && !looksLikeUuid(name)) || (code && !looksLikeUuid(code));
      });
      const featured = pickFeaturedLeaveBalances(
        usable,
        (row) => row.leave_type_code,
        (row) => row.leave_type_name,
        2,
      );
      return featured.map((row, index) => {
        const closing = Number(row.closing_balance) || 0;
        const used = Number(row.used) || 0;
        const total = Math.max(closing + used, 1);
        const leaveType = types.find(
          (t) =>
            (t.leave_type_code ?? "").toUpperCase() ===
            row.leave_type_code.toUpperCase(),
        );
        return {
          id: `hrms-${row.leave_type_code}-${row.year ?? ""}`,
          leaveTypeId: leaveType?.id ?? "",
          name: hrmsLabel(row),
          closing,
          total,
          pct: (closing / total) * 100,
          perMonth: Number(leaveType?.monthly_credit_days) || 0,
          ...themes[index % themes.length],
        };
      });
    }
    const featured = pickFeaturedLeaveBalances(
      balances,
      (row) => types.find((t) => t.id === row.leave_type_id)?.leave_type_code,
      (row) => types.find((t) => t.id === row.leave_type_id)?.leave_type_name,
      2,
    );
    return featured.map((row, index) => {
      const closing = Number(row.closing_balance) || 0;
      const used = Number(row.used) || 0;
      const leaveType = types.find((t) => t.id === row.leave_type_id);
      const total = Math.max(
        closing + used,
        Number(leaveType?.max_days_per_year) || closing + used,
        1,
      );
      return {
        id: row.id,
        leaveTypeId: row.leave_type_id,
        name: canonicalLeaveName(
          leaveType?.leave_type_code,
          leaveType?.leave_type_name || typeName(row.leave_type_id),
        ),
        closing,
        total,
        pct: (closing / total) * 100,
        perMonth: Number(leaveType?.monthly_credit_days) || 0,
        ...themes[index % themes.length],
      };
    });
  }, [balances, hrmsBalances, types, typeName]);
  const pending = requests.filter((r) =>
    ["draft", "submitted", "pending"].includes(r.status.toLowerCase()),
  );
  const dateSummaryLine = useMemo(() => {
    if (!startDate) return "Tap start day, then end day on the calendar";
    if (!endDate) {
      return `${formatDisplayDateDDMMYYYY(startDate)} → select end date`;
    }
    return formatLeaveRangeLine(startDate, endDate, daysCount);
  }, [startDate, endDate, daysCount]);
  const selectedTypeLabel =
    types
      .find((type) => type.id === leaveTypeId)
      ?.leave_type_name.replace(/ Leave$/i, "") ?? "Leave";

  const filterVisibleTypes = useCallback((rows: EssLeaveType[]) => {
    return rows
      .filter((row) => {
        const code = (row.leave_type_code ?? "").toUpperCase();
        const name = (row.leave_type_name ?? "").toLowerCase();
        const status = (row.status ?? "active").toLowerCase();
        if (status && status !== "active") return false;
        return code !== "CO" && !name.includes("comp off");
      })
      .sort(
        (a, b) =>
          leaveFeatureRank(a.leave_type_code, a.leave_type_name) -
            leaveFeatureRank(b.leave_type_code, b.leave_type_name) ||
          a.leave_type_name.localeCompare(b.leave_type_name),
      );
  }, []);

  const refresh = useCallback(async (opts?: { quiet?: boolean }) => {
    const quiet = Boolean(opts?.quiet);
    if (!quiet) setSectionLoading(true);
    try {
      const [t, b, r] = await Promise.all([
        essService.leaveTypes(),
        essService.leaveBalances(),
        essService.leaveRequests(),
      ]);
      const visibleTypes = filterVisibleTypes(t.data ?? []);
      const nextBalances = b.data ?? [];
      const nextRequests = r.data ?? [];
      setTypes(visibleTypes);
      setBalances(nextBalances);
      setRequests(nextRequests);
      let nextHrms: HrmsLeaveBalance[] = [];
      // Quiet poll / push force-refreshes HRMS leave; initial load uses cached profile.
      try {
        const res = quiet
          ? await essService.refreshHrmsProfile()
          : await essService.hrmsProfile();
        nextHrms = res.data?.leave_balances ?? [];
        setHrmsBalances(nextHrms);
      } catch {
        if (nextBalances.length === 0) setHrmsBalances([]);
      }
      const employeeId = me?.employee_id;
      if (employeeId) {
        void setLeaveSnapshot(employeeId, {
          types: visibleTypes,
          balances: nextBalances,
          requests: nextRequests,
          hrmsBalances: nextHrms,
        });
        markEssScopeWarm("leave", employeeId);
      }
    } finally {
      if (!quiet) setSectionLoading(false);
    }
    // Do not auto-select a leave type — Apply Leave step 1 must stay explicit.
  }, [filterVisibleTypes, me?.employee_id]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const filterVisibleTypesRef = useRef(filterVisibleTypes);
  filterVisibleTypesRef.current = filterVisibleTypes;

  const [leaveFocused, setLeaveFocused] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setLeaveFocused(true);
      (async () => {
        const employeeId = me?.employee_id;
        let cachedSavedAt: string | undefined;
        if (employeeId) {
          const cached = await getLeaveSnapshot(employeeId);
          if (!cancelled && cached) {
            setTypes(filterVisibleTypesRef.current(cached.types));
            setBalances(cached.balances);
            setRequests(cached.requests);
            setHrmsBalances(cached.hrmsBalances);
            cachedSavedAt = cached.savedAt;
          }
          // Soft TTL still skips the first network hit if snapshot is fresh.
          if (shouldSkipEssRefetch("leave", employeeId, cachedSavedAt)) {
            if (!cancelled) setSectionLoading(false);
          } else {
            try {
              if (!cancelled) await refreshRef.current();
            } catch (err) {
              if (!cancelled) {
                setSectionLoading(false);
                setError(
                  err instanceof ApiClientError
                    ? err.message
                    : "Failed to load leave",
                );
              }
            }
          }
        } else {
          try {
            if (!cancelled) await refreshRef.current();
          } catch (err) {
            if (!cancelled) {
              setSectionLoading(false);
              setError(
                err instanceof ApiClientError
                  ? err.message
                  : "Failed to load leave",
              );
            }
          }
        }
      })();

      return () => {
        cancelled = true;
        setLeaveFocused(false);
        // Drop session-warm only when leaving the screen (deps are stable).
        const employeeId = me?.employee_id;
        if (employeeId) invalidateEssScopeWarm("leave", employeeId);
      };
    }, [me?.employee_id]),
  );

  const quietLeaveRefresh = useCallback(() => {
    void refreshRef.current({ quiet: true }).catch(() => undefined);
  }, []);

  useHrmsRealtimeRefresh({
    scopes: LEAVE_REALTIME_SCOPES,
    employeeId: me?.employee_id,
    enabled: leaveFocused,
    onRefresh: quietLeaveRefresh,
  });

  const isSingleDay = Boolean(startDate && endDate && startDate === endDate);

  useEffect(() => {
    if (!startDate || !endDate) return;
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end < start
    ) {
      return;
    }
    if (portion !== "full_day") {
      if (startDate !== endDate) {
        setPortion("full_day");
        return;
      }
      setDaysCount("0.5");
      return;
    }
    const days =
      Math.floor((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    setDaysCount(String(days));
  }, [startDate, endDate, portion]);

  async function openApply(typeId?: string) {
    setLeaveTypeId(typeId ?? "");
    setStartDate("");
    setEndDate("");
    setDaysCount("1");
    setPortion("full_day");
    setReason("");
    // Balance-card shortcut already chose a type → jump to dates.
    // FAB / generic Apply must stay on Type until the employee picks one.
    setStep(typeId ? 2 : 1);
    const now = new Date();
    setApplyCalendarCursor(new Date(now.getFullYear(), now.getMonth(), 1));
    setError(null);
    setShowApply(true);
    // Re-fetch so ensure_ess_defaults can create CL/SL/EL for companies
    // that only had HRMS balances (real tenants often hit empty catalogs).
    try {
      const t = await essService.leaveTypes();
      const visibleTypes = filterVisibleTypes(t.data ?? []);
      setTypes(visibleTypes);
      if (typeId && !visibleTypes.some((row) => row.id === typeId)) {
        setLeaveTypeId("");
        setStep(1);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to load leave types",
      );
      setStep(1);
    }
  }

  function closeApply() {
    setShowApply(false);
    setStep(1);
  }

  async function onSubmit() {
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      await essService.createLeaveRequest({
        leave_type_id: leaveTypeId,
        start_date: startDate,
        end_date: endDate,
        days_count: daysCount,
        portion,
        reason: reason.trim() || undefined,
      });
      closeApply();
      setReason("");
      setStartDate("");
      setEndDate("");
      setPortion("full_day");
      setMessage("Leave submitted");
      if (me?.employee_id) {
        invalidateEssScopes(me.employee_id, ["leave", "home"]);
      }
      await refresh();
    } catch (err) {
      const raw =
        err instanceof ApiClientError ? err.message : "Failed to submit leave";
      const friendly =
        /status or value is not allowed|no working days/i.test(raw)
          ? "Selected dates have no working days. Choose weekdays to apply leave."
          : raw;
      setError(friendly);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen
      scroll
      tabClearance
      animateEntrance={false}
      banner={<OfflineBanner />}
      header={<AppHeader title="Leave Management" name={me?.display_name} />}
      contentStyle={styles.content}
      overlay={
        !showApply ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Apply leave"
            onPress={() => openApply()}
            style={({ pressed }) => [
              styles.fab,
              pressed ? styles.fabPressed : null,
            ]}
          >
            <IconPlus size={28} color="#ffffff" />
          </Pressable>
        ) : null
      }
    >
      {error && !showApply ? <ErrorBox>{error}</ErrorBox> : null}
      {message ? (
        <View style={styles.okBox}>
          <Text style={styles.okText}>{message}</Text>
        </View>
      ) : null}

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionHeading}>Your Balances</Text>
          <Pressable onPress={() => router.push("/(tabs)/leave/history")}>
            <Text style={styles.actionLink}>Details</Text>
          </Pressable>
        </View>
        {sectionLoading && balanceCards.length === 0 ? (
          <BalanceCardsSkeleton count={2} />
        ) : balanceCards.length === 0 ? (
          <EmptyState
            title="No balances yet"
            icon={<IconCalendar size={20} color={colors.primary} />}
          />
        ) : (
          <View style={styles.balanceRow}>
            {balanceCards.map((b) => (
              <Pressable
                key={b.id}
                onPress={() => openApply(b.leaveTypeId)}
                style={[styles.balanceCard, { backgroundColor: b.soft }]}
              >
                <View style={styles.balanceTop}>
                  <View style={styles.balanceIcon}>
                    <IconCalendar size={18} color={b.stroke} />
                  </View>
                  <Text style={styles.balanceFraction}>
                    {b.closing}/{b.total}
                  </Text>
                </View>
                <Text style={styles.balanceName}>{b.name}</Text>
                {b.perMonth > 0 ? (
                  <Text style={styles.balanceHint}>
                    {b.perMonth} day(s) / month
                  </Text>
                ) : null}
                <View style={styles.balanceTrack}>
                  <View
                    style={[
                      styles.balanceFill,
                      {
                        width: `${Math.min(100, b.pct)}%`,
                        backgroundColor: b.stroke,
                      },
                    ]}
                  />
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionHeading}>Active Applications</Text>
        {sectionLoading && pending.length === 0 ? (
          <PunchRowsSkeleton count={2} />
        ) : pending.length === 0 ? (
          <EmptyState title="No active applications" />
        ) : (
          <View style={styles.list}>
            {pending.slice(0, 3).map((row) => (
              <Pressable
                key={row.id}
                onPress={() => router.push(`/(tabs)/leave/${row.id}`)}
              >
                <Card style={styles.activeRow}>
                  <View style={styles.activeIcon}>
                    <IconCalendar size={20} color={colors.secondary} />
                  </View>
                  <View style={styles.activeCopy}>
                    <View style={styles.reqTop}>
                      <Text style={styles.reqTitle}>
                        {typeName(row.leave_type_id)}
                      </Text>
                      <StatusBadge
                        status={leaveStatusDisplay(row.status)}
                        tone={leaveStatusTone(row.status)}
                      />
                    </View>
                    <Text style={styles.reqMeta}>
                      {formatLeaveRangeLine(
                        row.start_date,
                        row.end_date,
                        row.days_count,
                      )}
                    </Text>
                  </View>
                </Card>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      <Card style={styles.quickApply}>
        <View style={styles.sectionHeader}>
          <Text style={styles.quickTitle}>Quick apply</Text>
          <Pressable onPress={() => openApply()}>
            <Text style={styles.actionLink}>Open calendar</Text>
          </Pressable>
        </View>
        <Text style={styles.quickCopy}>
          Use the + button to pick leave type and dates on the calendar
          (dd/mm/yyyy).
        </Text>
      </Card>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionHeading}>Upcoming Holidays</Text>
          <Pressable onPress={() => router.push("/(tabs)/leave/holidays")}>
            <Text style={styles.actionLink}>View All</Text>
          </Pressable>
        </View>
        {HOLIDAYS.map((holiday) => (
          <Pressable
            key={holiday.name}
            onPress={() => router.push("/(tabs)/leave/holidays")}
            style={styles.holiday}
          >
            <View style={[styles.holidayDot, { borderColor: holiday.color }]}>
              <Text style={[styles.holidayGlyph, { color: holiday.color }]}>
                •
              </Text>
            </View>
            <View style={styles.holidayCopy}>
              <Text style={styles.holidayName}>{holiday.name}</Text>
              <Text style={styles.holidayDate}>{holiday.date}</Text>
            </View>
            <StatusBadge status={holiday.tag} tone="info" />
          </Pressable>
        ))}
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionHeading}>History</Text>
          <View style={styles.linkGroup}>
            {me?.is_manager || me?.can_approve_team_leave ? (
              <Pressable onPress={() => router.push("/(tabs)/leave/team")}>
                <Text style={styles.actionLink}>Team</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => router.push("/(tabs)/leave/history")}>
              <Text style={styles.actionLink}>See all</Text>
            </Pressable>
          </View>
        </View>
        {requests.length === 0 ? (
          <EmptyState title="No leave history yet" />
        ) : (
          <View style={styles.list}>
            {requests.slice(0, 4).map((row) => (
              <Pressable
                key={row.id}
                onPress={() => router.push(`/(tabs)/leave/${row.id}`)}
              >
                <Card style={styles.historyRow}>
                  <View>
                    <Text style={styles.reqTitle}>
                      {typeName(row.leave_type_id)}
                    </Text>
                    <Text style={styles.historyMeta}>
                      {formatLeaveRangeLine(row.start_date, row.end_date)}
                    </Text>
                  </View>
                  <View style={styles.historyStatus}>
                    <StatusBadge
                      status={leaveStatusDisplay(row.status)}
                      tone={leaveStatusTone(row.status)}
                    />
                    <IconChevronRight size={14} color={colors.outlineVariant} />
                  </View>
                </Card>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      <AppModal visible={showApply} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={styles.modalSpacer} />
              <Text style={styles.modalTitle}>Apply leave</Text>
              <Pressable
                accessibilityLabel="Close"
                onPress={closeApply}
                style={styles.closeButton}
              >
                <IconClose size={18} color={colors.onSurface} />
              </Pressable>
            </View>

            <View style={styles.stepRow}>
              {[
                { n: 1, label: "Type" },
                { n: 2, label: "Dates" },
                { n: 3, label: "Reason" },
              ].map((item, index) => (
                <View key={item.n} style={styles.stepItem}>
                  <Pressable
                    onPress={() => {
                      // Don't skip Type when no leave type is selected / available.
                      if (item.n > 1 && !leaveTypeId) {
                        setStep(1);
                        return;
                      }
                      if (item.n === 3 && (!startDate || !endDate)) {
                        setStep(2);
                        return;
                      }
                      setStep(item.n);
                    }}
                    style={styles.stepButton}
                  >
                    <View
                      style={[
                        styles.stepBadge,
                        step >= item.n ? styles.stepBadgeActive : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.stepBadgeText,
                          step >= item.n ? styles.stepBadgeTextActive : null,
                        ]}
                      >
                        {item.n}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.stepLabel,
                        step >= item.n ? styles.stepLabelActive : null,
                      ]}
                    >
                      {item.label}
                    </Text>
                  </Pressable>
                  {index < 2 ? <View style={styles.stepLine} /> : null}
                </View>
              ))}
            </View>

            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              {error && showApply ? <ErrorBox>{error}</ErrorBox> : null}

              {step === 1 ? (
                <View style={styles.stepContent}>
                  <Text style={styles.pickerLabel}>Leave type</Text>
                  <Text style={styles.pickerHint}>
                    Choose Casual, Sick, or Earned before dates
                  </Text>
                  {types.length === 0 ? (
                    <EmptyState
                      title="No leave types yet"
                      description="Pull to refresh, or ask HR to enable Casual / Sick / Earned leave."
                      icon={<IconCalendar size={20} color={colors.primary} />}
                    />
                  ) : (
                    <View style={styles.typeList}>
                      {types.map((type) => {
                        const active = leaveTypeId === type.id;
                        const label = canonicalLeaveName(
                          type.leave_type_code,
                          type.leave_type_name,
                        );
                        const code = (
                          type.leave_type_code ?? ""
                        ).toUpperCase();
                        return (
                          <Pressable
                            key={type.id}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setLeaveTypeId(type.id)}
                            style={[
                              styles.typeRow,
                              active ? styles.typeRowActive : null,
                            ]}
                          >
                            <View style={styles.typeRowText}>
                              <Text
                                style={[
                                  styles.typeRowTitle,
                                  active ? styles.typeRowTitleActive : null,
                                ]}
                              >
                                {label}
                              </Text>
                              {code ? (
                                <Text
                                  style={[
                                    styles.typeRowCode,
                                    active ? styles.typeRowCodeActive : null,
                                  ]}
                                >
                                  {code}
                                </Text>
                              ) : null}
                            </View>
                            <View
                              style={[
                                styles.typeRadio,
                                active ? styles.typeRadioActive : null,
                              ]}
                            />
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                  <Button
                    title="Next: Select dates"
                    icon={<IconChevronRight size={18} color="#ffffff" />}
                    disabled={!leaveTypeId || types.length === 0}
                    onPress={() => setStep(2)}
                  />
                </View>
              ) : null}

              {step === 2 ? (
                <View style={styles.stepContent}>
                  <Card style={styles.summaryCard}>
                    <Text style={styles.summaryKicker}>Selected dates</Text>
                    <Text style={styles.summaryValue}>{dateSummaryLine}</Text>
                  </Card>
                  <MonthRangeCalendar
                    cursor={applyCalendarCursor}
                    onCursorChange={setApplyCalendarCursor}
                    startDate={startDate}
                    endDate={endDate}
                    onRangeChange={(start, end) => {
                      setStartDate(start);
                      setEndDate(end);
                      if (start !== end) setPortion("full_day");
                    }}
                  />
                  <Text style={styles.calendarHint}>
                    Tap once for start, again for end. Same day → choose full or
                    half day below.
                  </Text>
                  {startDate && endDate ? (
                    <View style={styles.portionBlock}>
                      <Text style={styles.portionLabel}>Day portion</Text>
                      <View style={styles.portionChips}>
                        {LEAVE_PORTIONS.map((p) => {
                          const halfDisabled =
                            p.id !== "full_day" && !isSingleDay;
                          return (
                            <Button
                              key={p.id}
                              title={p.label}
                              variant={
                                portion === p.id ? "primary" : "secondary"
                              }
                              disabled={halfDisabled}
                              onPress={() => {
                                if (halfDisabled) return;
                                setPortion(p.id);
                                if (p.id !== "full_day") {
                                  setEndDate(startDate);
                                  setDaysCount("0.5");
                                }
                              }}
                              style={styles.portionChip}
                            />
                          );
                        })}
                      </View>
                      {!isSingleDay ? (
                        <Text style={styles.portionHint}>
                          Half day is available when start and end are the same
                          day.
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                  <View style={styles.modalActions}>
                    <Button
                      title="Back"
                      variant="secondary"
                      onPress={() => setStep(1)}
                      style={{ flex: 1 }}
                    />
                    <Button
                      title="Next: Reason"
                      icon={<IconChevronRight size={18} color="#ffffff" />}
                      disabled={!startDate || !endDate}
                      onPress={() => setStep(3)}
                      style={{ flex: 2 }}
                    />
                  </View>
                </View>
              ) : null}

              {step === 3 ? (
                <View style={styles.stepContent}>
                  <View style={styles.reviewCard}>
                    <Text style={styles.reviewType}>{selectedTypeLabel}</Text>
                    <Text style={styles.reviewDates}>{dateSummaryLine}</Text>
                  </View>
                  <TextField
                    label="Reason (optional)"
                    value={reason}
                    onChangeText={setReason}
                    placeholder="Reason for leave"
                    multiline
                    numberOfLines={4}
                    style={styles.reasonField}
                  />
                  <View style={styles.modalActions}>
                    <Button
                      title="Back"
                      variant="secondary"
                      onPress={() => setStep(2)}
                      style={{ flex: 1 }}
                    />
                    <Button
                      title="Submit leave"
                      loading={loading}
                      disabled={!leaveTypeId || !startDate || !endDate}
                      onPress={() => void onSubmit()}
                      style={{ flex: 2 }}
                    />
                  </View>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </AppModal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 24, gap: 24 },
  section: { gap: 12 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
  },
  sectionHeading: { fontSize: 18, fontWeight: "600", color: colors.onSurface },
  actionLink: { fontSize: 14, fontWeight: "500", color: colors.primary },
  linkGroup: { flexDirection: "row", gap: 12 },
  balanceRow: { flexDirection: "row", gap: 12 },
  balanceCard: {
    flex: 1,
    gap: 10,
    borderRadius: RADIUS_CARD,
    borderWidth: 1,
    borderColor: "rgba(195,198,215,0.3)",
    padding: 16,
    shadowColor: "#000",
    shadowOpacity: 0.05,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  balanceTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  balanceIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.7)",
  },
  balanceFraction: { fontSize: 14, fontWeight: "700", color: colors.onSurface },
  balanceName: { fontSize: 14, color: colors.onSurface, fontWeight: "600" },
  balanceHint: { marginTop: -6, fontSize: 11, color: "#5b6b7c" },
  balanceTrack: {
    height: 6,
    overflow: "hidden",
    borderRadius: RADIUS_FULL,
    backgroundColor: "rgba(255,255,255,0.7)",
  },
  balanceFill: { height: "100%", borderRadius: RADIUS_FULL },
  list: { gap: 8 },
  activeRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  activeIcon: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: "#eaddff",
  },
  activeCopy: { flex: 1, gap: 2 },
  reqTop: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  reqTitle: { fontWeight: "700", color: colors.onSurface, flex: 1 },
  reqMeta: { fontSize: 13, color: colors.onSurfaceVariant },
  quickApply: { padding: 20, gap: 10 },
  quickTitle: { fontSize: 15, fontWeight: "600", color: colors.onSurface },
  quickCopy: { fontSize: 14, lineHeight: 20, color: colors.onSurfaceVariant },
  holiday: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: RADIUS_CARD,
    borderWidth: 1,
    borderColor: "rgba(195,198,215,0.2)",
    backgroundColor: colors.surfaceLow,
    padding: 16,
  },
  holidayDot: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: "#ffffff",
  },
  holidayGlyph: { fontSize: 24, lineHeight: 26 },
  holidayCopy: { flex: 1 },
  holidayName: { fontSize: 14, fontWeight: "600", color: colors.onSurface },
  holidayDate: { marginTop: 2, fontSize: 12, color: colors.onSurfaceVariant },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  historyMeta: { marginTop: 2, fontSize: 12, color: colors.onSurfaceVariant },
  historyStatus: { flexDirection: "row", alignItems: "center", gap: 4 },
  fab: {
    position: "absolute",
    // The tab bar renders outside the screen area, so a single gutter of
    // clearance reproduces the PWA's gap above the nav.
    right: GUTTER,
    bottom: GUTTER,
    width: 56,
    height: 56,
    borderRadius: RADIUS_FULL,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primaryContainer,
    shadowColor: colors.primaryContainer,
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  fabPressed: { opacity: 0.92, transform: [{ scale: 0.96 }] },
  okBox: {
    backgroundColor: "#ecfdf5",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(0,125,85,0.2)",
  },
  okText: { color: "#007d55", fontWeight: "600", fontSize: 14 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(11,28,48,0.45)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    paddingTop: 16,
    paddingHorizontal: 20,
    paddingBottom: 20,
    gap: 12,
    minHeight: "48%",
    maxHeight: "92%",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalSpacer: { width: 40 },
  modalTitle: {
    flex: 1,
    textAlign: "center",
    fontSize: 20,
    fontWeight: "700",
    color: colors.onSurface,
  },
  closeButton: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  stepRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4 },
  stepItem: { flex: 1, flexDirection: "row", alignItems: "center" },
  stepButton: { alignItems: "center", gap: 4 },
  stepBadge: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: RADIUS_FULL,
    backgroundColor: "#e5eeff",
  },
  stepBadgeActive: { backgroundColor: colors.primary },
  stepBadgeText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.onSurfaceVariant,
  },
  stepBadgeTextActive: { color: "#ffffff" },
  stepLabel: { fontSize: 12, fontWeight: "500", color: colors.onSurfaceVariant },
  stepLabelActive: { color: colors.primary },
  stepLine: {
    flex: 1,
    height: 1,
    marginHorizontal: 8,
    marginBottom: 16,
    backgroundColor: "rgba(195,198,215,0.5)",
  },
  modalBody: { gap: 12, paddingBottom: 8 },
  stepContent: { gap: 12 },
  pickerLabel: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    color: colors.onSurfaceVariant,
  },
  pickerHint: {
    fontSize: 13,
    fontWeight: "500",
    color: colors.onSurfaceVariant,
    marginTop: -4,
  },
  typeList: { gap: 8 },
  typeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: "rgba(195,198,215,0.7)",
    backgroundColor: "#fff",
  },
  typeRowActive: {
    borderColor: colors.primary,
    backgroundColor: "#e8f0ff",
  },
  typeRowText: { flex: 1, gap: 2 },
  typeRowTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.onSurface,
  },
  typeRowTitleActive: { color: colors.primary },
  typeRowCode: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
  },
  typeRowCodeActive: { color: colors.primary },
  typeRadio: {
    width: 18,
    height: 18,
    borderRadius: RADIUS_FULL,
    borderWidth: 2,
    borderColor: "rgba(195,198,215,0.9)",
    backgroundColor: "#fff",
  },
  typeRadioActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  summaryCard: { gap: 4, padding: 14 },
  summaryKicker: {
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.4,
    color: colors.onSurfaceVariant,
  },
  summaryValue: { fontSize: 16, fontWeight: "600", color: colors.onSurface },
  calendarHint: {
    textAlign: "center",
    fontSize: 12,
    color: colors.onSurfaceVariant,
  },
  portionBlock: { gap: 8, marginTop: 4 },
  portionLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.onSurface,
  },
  portionChips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  portionChip: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: radii.full,
  },
  portionHint: { fontSize: 12, color: colors.onSurfaceVariant },
  reviewCard: {
    borderRadius: 12,
    backgroundColor: colors.surfaceLow,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 4,
  },
  reviewType: { fontSize: 14, fontWeight: "600", color: colors.primary },
  reviewDates: { fontSize: 14, fontWeight: "500", color: colors.onSurface },
  reasonField: { minHeight: 88, textAlignVertical: "top" },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 4 },
});

const HOLIDAYS = [
  {
    name: "Diwali - Festival of Lights",
    date: "Oct 31, Thursday",
    tag: "Mandatory",
    color: "#f59e0b",
  },
  {
    name: "Christmas Day",
    date: "Dec 25, Wednesday",
    tag: "Restricted",
    color: "#10B981",
  },
  {
    name: "New Year's Eve",
    date: "Dec 31, Tuesday",
    tag: "Mandatory",
    color: "#2563eb",
  },
];
