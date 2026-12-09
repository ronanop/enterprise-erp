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
import { formatDisplayDateDDMMYYYY, parseIsoDate, toIsoDate } from "@/utils/datetime";

type Props = {
  label?: string;
  value: string;
  onChange: (isoDate: string) => void;
  /** Allow empty value (optional end date). */
  optional?: boolean;
  placeholder?: string;
  minimumDate?: string;
  maximumDate?: string;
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

function parseOptional(iso: string): Date | null {
  const day = (iso || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = parseIsoDate(day);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Date-only picker: HTML `<input type="date">` on web/PWA;
 * device calendar (`@react-native-community/datetimepicker`) on iOS/Android.
 * Value is always `YYYY-MM-DD` (or `""` when optional + cleared).
 */
export function DateField({
  label,
  value,
  onChange,
  optional = false,
  placeholder = "Pick a date",
  minimumDate,
  maximumDate,
  disabled,
}: Props) {
  const [iosOpen, setIosOpen] = useState(false);
  const [androidOpen, setAndroidOpen] = useState(false);

  const parsed = useMemo(() => parseOptional(value), [value]);
  const draft = parsed ?? new Date();
  const minDate = minimumDate ? parseOptional(minimumDate) ?? undefined : undefined;
  const maxDate = maximumDate ? parseOptional(maximumDate) ?? undefined : undefined;

  function emitDate(selected: Date) {
    onChange(toIsoDate(selected));
  }

  function onNativeChange(event: DateTimePickerEvent, selected?: Date) {
    if (Platform.OS === "android") {
      setAndroidOpen(false);
      if (event.type === "dismissed") return;
    }
    if (selected) emitDate(selected);
  }

  if (Platform.OS === "web") {
    return (
      <View style={styles.wrap}>
        {label ? <Text style={styles.label}>{label}</Text> : null}
        {createElement("input", {
          type: "date",
          value: parsed ? toIsoDate(parsed) : "",
          min: minDate ? toIsoDate(minDate) : undefined,
          max: maxDate ? toIsoDate(maxDate) : undefined,
          disabled: Boolean(disabled),
          onChange: (e: { target: { value: string } }) => {
            const next = (e.target.value || "").trim();
            if (!next) {
              if (optional) onChange("");
              return;
            }
            onChange(next.slice(0, 10));
          },
          style: webFieldCss,
          "aria-label": label ?? "Date",
        })}
        {optional && value ? (
          <Pressable
            onPress={() => onChange("")}
            disabled={disabled}
            style={styles.clear}
          >
            <Text style={styles.clearText}>Clear</Text>
          </Pressable>
        ) : null}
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
        accessibilityLabel={label ?? "Pick date"}
      >
        <Text style={[styles.fieldText, !parsed && styles.placeholder]}>
          {parsed ? formatDisplayDateDDMMYYYY(toIsoDate(parsed)) : placeholder}
        </Text>
        <Text style={styles.fieldHint}>Calendar</Text>
      </Pressable>
      {optional && value ? (
        <Pressable
          onPress={() => onChange("")}
          disabled={disabled}
          style={styles.clear}
        >
          <Text style={styles.clearText}>Clear</Text>
        </Pressable>
      ) : null}

      {Platform.OS === "android" && androidOpen ? (
        <DateTimePicker
          value={draft}
          mode="date"
          display="default"
          minimumDate={minDate}
          maximumDate={maxDate}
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
                {optional ? (
                  <Pressable
                    onPress={() => {
                      onChange("");
                      setIosOpen(false);
                    }}
                  >
                    <Text style={[styles.iosBtn, { color: colors.error }]}>
                      Clear
                    </Text>
                  </Pressable>
                ) : (
                  <View />
                )}
              </View>
              <DateTimePicker
                value={draft}
                mode="date"
                display="spinner"
                minimumDate={minDate}
                maximumDate={maxDate}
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
  clear: { alignSelf: "flex-start", paddingVertical: 2 },
  clearText: {
    color: colors.onSurfaceVariant,
    fontSize: 12,
    fontWeight: "600",
  },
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
