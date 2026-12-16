import {
  useEffect,
  useState,
} from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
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
import { DeadlineDateTimePicker } from "@/components/task/DeadlineDateTimePicker";
import { ApiClientError } from "@/services/api-client";
import { essService } from "@/services/ess-service";
import { colors, radii } from "@/theme/colors";
import type { EssEmployeeDirectoryItem } from "@/types/api";

type Props = {
  visible: boolean;
  onClose: () => void;
  onCreated: () => void;
};

/** Create a workplace task — assign to people. */
export function TaskComposer({ visible, onClose, onCreated }: Props) {
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [deadline, setDeadline] = useState<Date | null>(null);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<EssEmployeeDirectoryItem[]>([]);
  const [selectedPeople, setSelectedPeople] = useState<EssEmployeeDirectoryItem[]>(
    [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setTitle("");
    setDescription("");
    setDeadline(null);
    setQuery("");
    setPeople([]);
    setSelectedPeople([]);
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

  function togglePerson(p: EssEmployeeDirectoryItem) {
    setSelectedPeople((prev) => {
      if (prev.some((x) => x.employee_id === p.employee_id)) {
        return prev.filter((x) => x.employee_id !== p.employee_id);
      }
      return [...prev, p].slice(0, 25);
    });
  }

  async function submit() {
    const name = title.trim();
    if (!name) {
      setError("Task name is required.");
      return;
    }
    if (selectedPeople.length === 0) {
      setError("Select at least one person.");
      return;
    }
    const deadlineIso = deadline ? deadline.toISOString() : null;
    if (deadline && deadline.getTime() < Date.now()) {
      setError("Deadline cannot be in the past.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await essService.createTask({
        title: name,
        description: description.trim(),
        deadline: deadlineIso,
        assignment_mode: "users",
        assignee_employee_ids: selectedPeople.map((p) => p.employee_id),
        department_id: null,
      });
      reset();
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not create task");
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
          <Text style={styles.title}>New task</Text>
          <View style={{ width: 22 }} />
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingBottom: insets.bottom + 24 },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.label}>Task name</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="What needs to be done?"
            placeholderTextColor={colors.outline}
            style={styles.input}
            maxLength={200}
          />

          <Text style={styles.label}>Description</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="Details (optional)"
            placeholderTextColor={colors.outline}
            style={[styles.input, styles.area]}
            multiline
            maxLength={5000}
          />

          <Text style={styles.label}>Deadline</Text>
          <DeadlineDateTimePicker
            value={deadline}
            onChange={setDeadline}
            minimumDate={new Date()}
            disabled={busy}
          />

          <Text style={styles.label}>Assign to</Text>
          <Text style={styles.hint}>Pick anyone in the company directory.</Text>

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
            scrollEnabled={false}
            ListEmptyComponent={
              <Text style={styles.empty}>No matching people</Text>
            }
            renderItem={({ item }) => {
              const on = selectedPeople.some(
                (p) => p.employee_id === item.employee_id,
              );
              return (
                <Pressable
                  onPress={() => togglePerson(item)}
                  style={[styles.row, on && styles.rowOn]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>{item.name}</Text>
                    <Text style={styles.rowSub}>
                      {item.employee_code}
                      {item.department_name ? ` · ${item.department_name}` : ""}
                    </Text>
                  </View>
                  <Text style={styles.check}>{on ? "✓" : ""}</Text>
                </Pressable>
              );
            }}
          />

          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button
            title="Assign task"
            loading={busy}
            onPress={() => void submit()}
          />
        </ScrollView>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  title: { fontSize: 17, fontWeight: "700", color: colors.onSurface },
  body: { paddingHorizontal: 16, gap: 10 },
  label: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.onSurfaceVariant,
    marginTop: 6,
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
  },
  area: { minHeight: 88, textAlignVertical: "top" },
  hint: { fontSize: 12, color: colors.onSurfaceVariant, lineHeight: 17 },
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
  error: { color: colors.error, fontSize: 13 },
});
