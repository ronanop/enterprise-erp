import { useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconClose } from "@/components/icons";
import { AppModal, Button, TextField } from "@/components/ui";
import { readLocalMediaAsBase64 } from "@/lib/media-base64";
import { ApiClientError } from "@/services/api-client";
import {
  executeJobDecision,
  type AttachmentUploadItem,
  type DecideMyJobExtras,
  type PlatformMyJobRow,
} from "@/services/my-jobs";
import { colors, radii, spacing } from "@/theme/colors";

const FREIGHT_MEDIUMS = [
  { value: "road", label: "Road" },
  { value: "air", label: "Air" },
  { value: "sea", label: "Sea" },
  { value: "courier", label: "Courier" },
] as const;

type AttachFile = { name: string; uri: string; mimeType: string };

export type PendingJobDecision = {
  job: PlatformMyJobRow;
  outcome: "approved" | "rejected";
};

type Props = {
  pending: PendingJobDecision | null;
  onClose: () => void;
  onCompleted: () => void;
};

function decisionTitle(pending: PendingJobDecision): string {
  const { job, outcome } = pending;
  if (outcome === "rejected") {
    if (job.actionKind === "crm_attach") return "Can't attach this document?";
    if (job.actionKind === "proc_accept_po" || job.actionKind === "proc_issue_po") {
      return "Reject PO approval?";
    }
    if (job.actionKind === "crm_provide_freight") return "Reject freight request?";
    return "Reject this job?";
  }
  if (job.actionKind === "crm_provide_freight") return "Submit freight charges";
  return `${job.approveLabel || "Approve"}?`;
}

function decisionDescription(pending: PendingJobDecision): string {
  const { job, outcome } = pending;
  const ref = job.reference || job.title;
  if (outcome === "rejected") {
    if (job.actionKind === "crm_attach") {
      return `Tell the requester why “${ref}” can't be attached. The request is sent back to Sales.`;
    }
    return `Reject “${ref}”. The requester can revise and resubmit.`;
  }
  if (job.actionKind === "crm_attach") {
    return `Upload the ${job.crmAction === "provide_sow_attachment" ? "SOW" : "BOQ"} file(s) for “${ref}”. The deal moves to approval after you submit.`;
  }
  if (job.actionKind === "crm_provide_freight") {
    return `Enter freight charges for “${ref}”. This updates the OVF without needing CRM module access.`;
  }
  if (job.actionKind === "proc_accept_po") {
    return `Accept PO “${ref}”. It will move to Management for Issue PO.`;
  }
  if (job.actionKind === "proc_issue_po") {
    return `Issue PO “${ref}”. It stays in Procurement for GRN / delivery.`;
  }
  if (job.actionKind === "proc_hold") {
    return `Approve the hold on “${ref}”. The OVF is held only after this accept.`;
  }
  if (job.actionKind === "proc_freight") {
    return `Approve the freight and finance change on “${ref}”. Current charges stay until you accept.`;
  }
  return `Approve “${ref}”.`;
}

/** Confirm sheet — same decision UX as web Platform My Jobs ConfirmDialog. */
export function JobDecisionSheet({ pending, onClose, onCompleted }: Props) {
  const insets = useSafeAreaInsets();
  const [remark, setRemark] = useState("");
  const [freightAmount, setFreightAmount] = useState("");
  const [freightMedium, setFreightMedium] = useState("road");
  const [freightWeightKg, setFreightWeightKg] = useState("");
  const [freightInsurance, setFreightInsurance] = useState(false);
  const [attachFiles, setAttachFiles] = useState<AttachFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function resetLocal() {
    setRemark("");
    setFreightAmount("");
    setFreightMedium("road");
    setFreightWeightKg("");
    setFreightInsurance(false);
    setAttachFiles([]);
    setError(null);
  }

  useEffect(() => {
    if (pending) resetLocal();
    // Reset form whenever a new decision is opened (web ConfirmDialog behaviour).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.job.id, pending?.outcome]);

  function close() {
    if (busy) return;
    resetLocal();
    onClose();
  }

  async function pickFiles() {
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: "*/*",
    });
    if (result.canceled || !result.assets?.length) return;
    setAttachFiles((prev) => [
      ...prev,
      ...result.assets.map((asset) => ({
        name: asset.name || "attachment.bin",
        uri: asset.uri,
        mimeType: asset.mimeType || "application/octet-stream",
      })),
    ]);
  }

  async function confirm() {
    if (!pending) return;
    const { job, outcome } = pending;
    if (outcome === "rejected" && !remark.trim()) {
      setError("A remark is required to reject a task.");
      return;
    }
    if (outcome === "approved" && job.actionKind === "crm_provide_freight") {
      const value = Number(freightAmount);
      if (!Number.isFinite(value) || value < 0) {
        setError("Enter a valid freight amount (₹).");
        return;
      }
      if (!freightMedium.trim()) {
        setError("Select a freight medium.");
        return;
      }
    }
    if (
      outcome === "approved" &&
      job.actionKind === "crm_attach" &&
      attachFiles.length === 0
    ) {
      setError("Choose at least one file to attach.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      let extras: DecideMyJobExtras | undefined;
      if (outcome === "approved" && job.actionKind === "crm_attach") {
        const encoded: AttachmentUploadItem[] = await Promise.all(
          attachFiles.map(async (file) => ({
            file_name: file.name,
            content_type: file.mimeType,
            content_base64: await readLocalMediaAsBase64(file.uri),
          })),
        );
        extras = {
          files: encoded,
          file_name: encoded[0].file_name,
          content_type: encoded[0].content_type,
          content_base64: encoded[0].content_base64,
        };
      } else if (
        outcome === "approved" &&
        job.actionKind === "crm_provide_freight"
      ) {
        extras = {
          freight: Number(Number(freightAmount).toFixed(2)),
          freight_medium: freightMedium,
          freight_insurance: freightInsurance,
          ...(freightWeightKg.trim()
            ? { freight_weight_kg: Number(freightWeightKg) }
            : {}),
        };
      }
      await executeJobDecision({
        job,
        outcome,
        remark: remark.trim() || undefined,
        extras,
      });
      resetLocal();
      onCompleted();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Failed to record decision",
      );
    } finally {
      setBusy(false);
    }
  }

  const visible = Boolean(pending);
  const confirmLabel =
    pending?.outcome === "rejected"
      ? "Reject"
      : pending?.job.approveLabel || "Approve";

  return (
    <AppModal visible={visible} animationType="slide" onRequestClose={close}>
      <View style={[styles.root, { paddingTop: insets.top + 8 }]}>
        <View style={styles.top}>
          <Pressable onPress={close} hitSlop={10} disabled={busy}>
            <IconClose size={22} color={colors.onSurface} />
          </Pressable>
          <Text style={styles.title} numberOfLines={2}>
            {pending ? decisionTitle(pending) : ""}
          </Text>
          <View style={{ width: 22 }} />
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.body,
            { paddingBottom: insets.bottom + 120 },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          {pending ? (
            <Text style={styles.description}>{decisionDescription(pending)}</Text>
          ) : null}

          {pending?.job.remarks ? (
            <View style={styles.brief}>
              <Text style={styles.briefLabel}>Brief</Text>
              <Text style={styles.briefText}>{pending.job.remarks}</Text>
            </View>
          ) : null}

          {pending?.outcome === "approved" &&
          pending.job.actionKind === "crm_attach" ? (
            <View style={styles.block}>
              <Text style={styles.fieldLabel}>
                {pending.job.crmAction === "provide_sow_attachment"
                  ? "SOW"
                  : "BOQ"}{" "}
                files *
              </Text>
              <Button
                title={
                  attachFiles.length
                    ? `Add more (${attachFiles.length})`
                    : "Choose files"
                }
                variant="secondary"
                onPress={() => void pickFiles()}
                disabled={busy}
              />
              <Text style={styles.hint}>
                Choose one or more files. Any business document format is allowed.
              </Text>
              {attachFiles.map((f, index) => (
                <View key={`${f.uri}-${index}`} style={styles.fileRow}>
                  <Text style={styles.fileName} numberOfLines={1}>
                    {f.name}
                  </Text>
                  <Pressable
                    onPress={() =>
                      setAttachFiles((cur) => cur.filter((_, i) => i !== index))
                    }
                    disabled={busy}
                  >
                    <Text style={styles.remove}>Remove</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {pending?.outcome === "approved" &&
          pending.job.actionKind === "crm_provide_freight" ? (
            <View style={styles.block}>
              <TextField
                label="Freight amount (₹) *"
                value={freightAmount}
                onChangeText={setFreightAmount}
                keyboardType="decimal-pad"
                editable={!busy}
              />
              <Text style={styles.fieldLabel}>Medium *</Text>
              <View style={styles.chips}>
                {FREIGHT_MEDIUMS.map((m) => (
                  <Pressable
                    key={m.value}
                    disabled={busy}
                    onPress={() => setFreightMedium(m.value)}
                    style={[
                      styles.chip,
                      freightMedium === m.value ? styles.chipOn : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        freightMedium === m.value ? styles.chipTextOn : null,
                      ]}
                    >
                      {m.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextField
                label="Weight (kg, optional)"
                value={freightWeightKg}
                onChangeText={setFreightWeightKg}
                keyboardType="decimal-pad"
                editable={!busy}
              />
              <View style={styles.switchRow}>
                <Text style={styles.fieldLabel}>Insurance</Text>
                <Switch
                  value={freightInsurance}
                  onValueChange={setFreightInsurance}
                  disabled={busy}
                  trackColor={{
                    true: colors.primary,
                    false: colors.outlineVariant,
                  }}
                />
              </View>
            </View>
          ) : null}

          <TextField
            label={
              pending?.outcome === "rejected" ? "Remark *" : "Remark (optional)"
            }
            value={remark}
            onChangeText={setRemark}
            placeholder={
              pending?.outcome === "rejected"
                ? "Required to reject"
                : "Add a note"
            }
            multiline
            editable={!busy}
          />

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
          <Button
            title="Cancel"
            variant="ghost"
            disabled={busy}
            onPress={close}
          />
          <Button
            title={confirmLabel}
            variant={pending?.outcome === "rejected" ? "danger" : "primary"}
            loading={busy}
            onPress={() => void confirm()}
          />
        </View>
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
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  title: {
    flex: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    color: colors.onSurface,
  },
  body: {
    paddingHorizontal: spacing.md,
    gap: spacing.md,
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.onSurfaceVariant,
  },
  brief: {
    padding: spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceLow,
    gap: 4,
  },
  briefLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
    textTransform: "uppercase",
  },
  briefText: { fontSize: 13, color: colors.onSurface, lineHeight: 18 },
  block: { gap: spacing.sm },
  fieldLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: colors.onSurfaceVariant,
  },
  hint: { fontSize: 11, color: colors.onSurfaceVariant },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
  },
  fileName: { flex: 1, fontSize: 13, color: colors.onSurface },
  remove: { fontSize: 13, fontWeight: "600", color: colors.error },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radii.full,
    backgroundColor: colors.surfaceLow,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: {
    backgroundColor: colors.primaryMuted,
    borderColor: colors.primary,
  },
  chipText: { fontSize: 13, color: colors.onSurfaceVariant },
  chipTextOn: { color: colors.primary, fontWeight: "600" },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  error: { fontSize: 13, color: colors.error, fontWeight: "500" },
  footer: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
});
