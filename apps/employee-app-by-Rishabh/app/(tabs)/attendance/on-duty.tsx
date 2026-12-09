import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { SubHeader } from "@/components/AppHeader";
import { DateField } from "@/components/ui/DateField";
import {
  Button,
  Card,
  ErrorBox,
  Screen,
  TextField,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { useHrmsRealtimeRefresh } from "@/hooks/use-hrms-realtime-refresh";
import {
  type EssOnDutyRow,
  getOdSnapshot,
  invalidateEssScopeWarm,
  markEssScopeWarm,
  setOdSnapshot,
  shouldSkipEssRefetch,
} from "@/lib/ess-snapshot-cache";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors } from "@/theme/colors";
import { formatDisplayDateDDMMYYYY, todayLocalDate } from "@/utils/datetime";
import { leaveStatusColor, leaveStatusDisplay } from "@/utils/leave-status";

const OD_REALTIME_SCOPES = ["od"];

export default function OnDutyScreen() {
  const { me } = useAuth();
  const employeeId = me?.employee_id;
  const [rows, setRows] = useState<EssOnDutyRow[]>([]);
  const [dutyDate, setDutyDate] = useState(todayLocalDate());
  const [endDate, setEndDate] = useState("");
  const [portion, setPortion] = useState("full_day");
  const [location, setLocation] = useState("");
  const [purpose, setPurpose] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    const list = await essService.listOnDuty();
    const next = (list.data as EssOnDutyRow[]) ?? [];
    setRows(next);
    if (employeeId) {
      await setOdSnapshot(employeeId, { rows: next });
      markEssScopeWarm("od", employeeId);
    }
  }, [employeeId]);

  const [odFocused, setOdFocused] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setOdFocused(true);
      void (async () => {
        let savedAt: string | undefined;
        if (employeeId) {
          const cached = await getOdSnapshot(employeeId);
          if (!cancelled && cached) {
            setRows(cached.rows);
            savedAt = cached.savedAt;
          }
          if (shouldSkipEssRefetch("od", employeeId, savedAt)) return;
        }
        try {
          if (!cancelled) await refresh();
          if (!cancelled) setError(null);
        } catch (err) {
          if (!cancelled) {
            setError(
              err instanceof ApiClientError
                ? err.message
                : "Failed to load On Duty",
            );
          }
        }
      })();
      return () => {
        cancelled = true;
        setOdFocused(false);
        if (employeeId) invalidateEssScopeWarm("od", employeeId);
      };
    }, [employeeId, refresh]),
  );

  useHrmsRealtimeRefresh({
    scopes: OD_REALTIME_SCOPES,
    employeeId,
    enabled: odFocused,
    onRefresh: refresh,
  });

  async function onSubmit() {
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      await essService.createOnDuty({
        duty_date: dutyDate,
        end_date: endDate || undefined,
        portion,
        duty_location: location || undefined,
        purpose: purpose || undefined,
        reason: reason || undefined,
      });
      setMessage("On Duty request submitted for approval");
      setPurpose("");
      setReason("");
      setLocation("");
      if (employeeId) invalidateEssScopeWarm("od", employeeId);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Submit failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen scroll tabClearance header={<SubHeader title="On Duty" />} contentStyle={styles.content}>
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {message ? (
        <View style={styles.okBox}>
          <Text style={styles.okText}>{message}</Text>
        </View>
      ) : null}

      <Card style={styles.form}>
        <DateField
          label="Duty date"
          value={dutyDate}
          onChange={setDutyDate}
        />
        <DateField
          label="End date (optional)"
          value={endDate}
          onChange={setEndDate}
          optional
          placeholder="Same as duty date"
          minimumDate={dutyDate || undefined}
        />
        <TextField
          label="Portion (full_day / first_half / second_half)"
          value={portion}
          onChangeText={setPortion}
          autoCapitalize="none"
        />
        <TextField
          label="Location"
          value={location}
          onChangeText={setLocation}
          placeholder="Client site / city"
        />
        <TextField
          label="Purpose"
          value={purpose}
          onChangeText={setPurpose}
        />
        <TextField label="Reason" value={reason} onChangeText={setReason} />
        <Button
          title="Submit On Duty"
          loading={loading}
          onPress={() => void onSubmit()}
        />
      </Card>

      <Text style={styles.section}>My requests</Text>
      {rows.map((row) => (
        <Card key={row.id} style={styles.row}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle}>
              {formatDisplayDateDDMMYYYY(row.duty_date)}
            </Text>
            <Text style={{ color: leaveStatusColor(row.status), fontWeight: "700" }}>
              {leaveStatusDisplay(row.status)}
            </Text>
          </View>
          <Text style={styles.meta}>
            {[row.duty_location, row.purpose, row.portion]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 12, gap: 12 },
  form: { gap: 12 },
  section: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    color: colors.onSurfaceVariant,
  },
  row: { gap: 4 },
  rowTop: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  rowTitle: { fontWeight: "700", color: colors.onSurface, flex: 1 },
  meta: { fontSize: 12, color: colors.onSurfaceVariant },
  okBox: {
    backgroundColor: "#ecfdf5",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(0,125,85,0.2)",
  },
  okText: { color: "#007d55", fontWeight: "600", fontSize: 14 },
});
