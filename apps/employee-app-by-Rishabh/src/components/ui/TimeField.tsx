import { createElement, useMemo, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import { AppModal } from "@/components/ui/AppModal";
import { colors, radii } from "@/theme/colors";

type Props = {
  label?: string;
  /** `HH:MM` 24h */
  value: string;
  onChange: (hhmm: string) => void;
  placeholder?: string;
  disabled?: boolean;
};

const webFieldCss: Record<string, string | number> = {
  width: "100%",
  boxSizing: "border-box",
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: colors.outlineVariant,
  borderRadius: 12,
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 12,
  paddingBottom: 12,
  fontSize: 16,
  lineHeight: "22px",
  color: colors.onSurface,
  backgroundColor: colors.surfaceLowest,
  fontFamily: "inherit",
  minHeight: 48,
  colorScheme: "light",
};

function parseHhmm(value: string): { hours: number; minutes: number } | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((value || "").trim());
  if (!m) return null;
  return { hours: Number(m[1]), minutes: Number(m[2]) };
}

function formatHhmm(hours: number, minutes: number): string {
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function dateFromHhmm(value: string): Date {
  const parsed = parseHhmm(value);
  const d = new Date();
  if (parsed) {
    d.setHours(parsed.hours, parsed.minutes, 0, 0);
  } else {
    d.setHours(18, 30, 0, 0);
  }
  return d;
}

function displayLabel(value: string): string {
  const parsed = parseHhmm(value);
  return parsed ? formatHhmm(parsed.hours, parsed.minutes) : "";
}

/**
 * Time picker: HTML `<input type="time">` on web/PWA;
 * device clock (`@react-native-community/datetimepicker`) on iOS/Android.
 * Value is always `HH:MM` 24-hour.
 */
export function TimeField({
  label,
  value,
  onChange,
  placeholder = "HH:MM",
  disabled,
}: Props) {
  const [iosOpen, setIosOpen] = useState(false);
  const [androidOpen, setAndroidOpen] = useState(false);

  const parsed = useMemo(() => parseHhmm(value), [value]);
  const draft = useMemo(() => dateFromHhmm(value), [value]);

  function emitTime(selected: Date) {
    onChange(formatHhmm(selected.getHours(), selected.getMinutes()));
  }

  function onNativeChange(event: DateTimePickerEvent, selected?: Date) {
    if (Platform.OS === "android") {
      setAndroidOpen(false);
      if (event.type === "dismissed") return;
    }
    if (selected) emitTime(selected);
  }

  if (Platform.OS === "web") {
    return (
      <View style={styles.wrap}>
        {label ? <Text style={styles.label}>{label}</Text> : null}
        {createElement("input", {
          type: "time",
          value: parsed ? formatHhmm(parsed.hours, parsed.minutes) : "",
          disabled: Boolean(disabled),
          onChange: (e: { target: { value: string } }) => {
            const next = (e.target.value || "").trim();
            if (!next) return;
            // HTML time may be HH:MM or HH:MM:SS
            const hhmm = next.slice(0, 5);
            if (parseHhmm(hhmm)) onChange(hhmm);
          },
          style: webFieldCss,
          "aria-label": label ?? "Time",
        })}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <Pressable
        onPress={() => {
          if (disabled) return;
          if (Platform.OS === "ios") setIosOpen(true);
          else setAndroidOpen(true);
        }}
        disabled={disabled}
        style={[styles.field, disabled && styles.fieldDisabled]}
        accessibilityRole="button"
        accessibilityLabel={label ?? "Pick time"}
      >
        <Text style={[styles.fieldText, !parsed && styles.placeholder]}>
          {parsed ? displayLabel(value) : placeholder}
        </Text>
        <Text style={styles.fieldHint}>Clock</Text>
      </Pressable>

      {Platform.OS === "android" && androidOpen ? (
        <DateTimePicker
          value={draft}
          mode="time"
          display="default"
          is24Hour
          onChange={onNativeChange}
        />
      ) : null}

      {Platform.OS === "ios" ? (
        <AppModal visible={iosOpen} transparent animationType="slide">
          <View style={styles.iosBackdrop}>
            <View style={styles.iosSheet}>
              <View style={styles.iosTop}>
                <Pressable onPress={() => setIosOpen(false)}>
                  <Text style={styles.iosBtn}>Done</Text>
                </Pressable>
                <View />
              </View>
              <DateTimePicker
                value={draft}
                mode="time"
                display="spinner"
                is24Hour
                onChange={onNativeChange}
                style={{ alignSelf: "center" } as ViewStyle}
              />
            </View>
          </View>
        </AppModal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  label: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.onSurfaceVariant,
    letterSpacing: 0.2,
  },
  field: {
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: colors.surfaceLowest,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 48,
  },
  fieldDisabled: { opacity: 0.5 },
  fieldText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: colors.onSurface,
  },
  placeholder: { color: colors.outline, fontWeight: "500" },
  fieldHint: { fontSize: 11, fontWeight: "700", color: colors.primary },
  iosBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  iosSheet: {
    backgroundColor: colors.surfaceLowest,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
  },
  iosTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  iosBtn: { color: colors.primary, fontWeight: "700", fontSize: 16 },
});
