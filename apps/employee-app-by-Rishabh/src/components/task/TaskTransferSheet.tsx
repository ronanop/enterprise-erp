import {
  useEffect,
  useState,
} from "react";
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  AppModal,
  Button,
} from "@/components/ui";
import { IconClose } from "@/components/icons";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors, radii } from "@/theme/colors";
import type { EssEmployeeDirectoryItem } from "@/types/api";

type Props = {
  visible: boolean;
  taskId: string;
  onClose: () => void;
  onTransferred: () => void;
};

/** Search people and transfer a pending task assignment. */
export function TaskTransferSheet({
  visible,
  taskId,
  onClose,
  onTransferred,
}: Props) {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [selectedPerson, setSelectedPerson] =
    useState<EssEmployeeDirectoryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setQuery("");
    setPeople([]);
    setSelectedPerson(null);
    setError(null);
    setBusy(false);
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      void essService
        .searchEmployees(query, { limit: 30 })
        .then((res) => setPeople(res.data ?? []))
        .catch(() => setPeople([]));
    }, 200);
    return () => clearTimeout(t);
  }, [visible, query]);

  async function submit() {
    if (!selectedPerson) {
      setError("Select a person.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await essService.transferTask(taskId, {
        assignment_mode: "users",
        assignee_employee_ids: [selectedPerson.employee_id],
        department_id: null,
      });
      reset();
      onTransferred();
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Could not transfer task",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppModal visible={visible} animationType="slide" onRequestClose={close}>
      <View style={[styles.root, { paddingTop: insets.top + 8 }]}>
        <View style={styles.top}>
          <Pressable onPress={close} hitSlop={10} disabled={busy}>
            <IconClose size={22} color={colors.onSurface} />
          </Pressable>
          <Text style={styles.title}>Transfer task</Text>
          <View style={{ width: 22 }} />
        </View>

        <Text style={styles.hint}>
          Hand this assignment to another person. They will get Accept / Reject /
          Transfer options.
        </Text>

        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search people…"
          placeholderTextColor={colors.outline}
          style={styles.input}
        />

        <FlatList
          data={people}
          keyExtractor={(item) => item.employee_id}
          contentContainerStyle={{ paddingBottom: insets.bottom + 100 }}
          ListEmptyComponent={
            <Text style={styles.empty}>No matching people</Text>
          }
          renderItem={({ item }) => {
            const on = selectedPerson?.employee_id === item.employee_id;
            return (
              <Pressable
                onPress={() => setSelectedPerson(item)}
                style={[styles.row, on && styles.rowOn]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle}>{item.name}</Text>
                  <Text style={styles.rowSub}>
                    {item.employee_code}
                    {item.department_name
                      ? ` · ${item.department_name}`
                      : ""}
                  </Text>
                </View>
                <Text style={styles.check}>{on ? "✓" : ""}</Text>
              </Pressable>
            );
          }}
        />

        <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button
            title="Transfer"
            loading={busy}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, paddingHorizontal: 16 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 10,
  },
  title: { fontSize: 17, fontWeight: "700", color: colors.onSurface },
  hint: {
    fontSize: 12,
    color: colors.onSurfaceVariant,
    lineHeight: 17,
    marginBottom: 10,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.onSurface,
    backgroundColor: colors.surfaceLowest,
    marginBottom: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceLowest,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
  },
  rowOn: { borderColor: colors.primary, backgroundColor: colors.surfaceLow },
  rowTitle: { fontWeight: "700", color: colors.onSurface, fontSize: 14 },
  rowSub: { color: colors.onSurfaceVariant, fontSize: 12, marginTop: 2 },
  check: { color: colors.primary, fontWeight: "800", fontSize: 16, width: 20 },
  empty: { color: colors.onSurfaceVariant, paddingVertical: 12 },
  footer: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    backgroundColor: colors.background,
    paddingTop: 8,
    gap: 8,
  },
  error: { color: colors.error, fontSize: 13 },
});
