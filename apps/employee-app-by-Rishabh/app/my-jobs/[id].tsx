import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { SubHeader } from "@/components/AppHeader";
import {
  JobDecisionSheet,
  type PendingJobDecision,
} from "@/components/my-jobs/JobDecisionSheet";
import { OfflineBanner } from "@/components/OfflineBanner";
import {
  Button,
  Card,
  EmptyState,
  ErrorBox,
  Screen,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { ApiClientError } from "@/services/api-client";
import {
  findJobById,
  loadPlatformMyJobs,
  openErpPath,
  type PlatformMyJobRow,
} from "@/services/my-jobs";
import { loadErpSessionHints } from "@/services/my-jobs/session";
import { colors, radii, spacing } from "@/theme/colors";

/**
 * Deep-link target for a single job. Behaviour matches web: show the same
 * inline action set / confirm sheet — not a separate mobile-only workflow.
 */
export default function MyJobDetailScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const params = useLocalSearchParams<{ id: string }>();
  const jobId = decodeURIComponent(params.id || "");

  const [job, setJob] = useState<PlatformMyJobRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingJobDecision | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const hints = await loadErpSessionHints(me?.user_id ?? null);
      const sections = await loadPlatformMyJobs({
        currentUserId: hints.userId,
        isErpAdmin: hints.isErpAdmin,
        adminModuleKeys: hints.adminModuleKeys,
      });
      const found = findJobById(sections, jobId);
      setJob(found);
      if (!found) setError("This job is no longer in your inbox.");
    } catch (err) {
      setJob(null);
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not load job",
      );
    }
  }, [jobId, me?.user_id]);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      load().finally(() => setLoading(false));
    }, [load]),
  );

  async function onOpen() {
    if (!job) return;
    setBusy(true);
    try {
      if (job.href === "/approvals") {
        router.replace("/approvals" as never);
        return;
      }
      if (job.actionKind === "crm_complex") {
        await openErpPath(job.href || "/crm/job-workspace");
        return;
      }
      if (
        job.actionKind === "proc_invoice" ||
        job.openMode === "invoice_generation_dialog"
      ) {
        await openErpPath("/procurement/my-jobs");
        return;
      }
      await openErpPath(job.formPath || job.href);
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <Screen
        banner={<OfflineBanner />}
        header={<SubHeader title="Job" />}
        contentStyle={styles.content}
      >
        <EmptyState title="Loading…" message="Opening job" />
      </Screen>
    );
  }

  if (!job) {
    return (
      <Screen
        banner={<OfflineBanner />}
        header={<SubHeader title="Job" />}
        contentStyle={styles.content}
      >
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        <EmptyState
          title="Job not found"
          message="It may already be completed."
        />
        <Button title="Back to My Jobs" onPress={() => router.replace("/my-jobs" as never)} />
      </Screen>
    );
  }

  const kind = job.actionKind;
  const canDecide =
    kind === "crm_approve" ||
    kind === "crm_attach" ||
    kind === "crm_provide_freight" ||
    kind === "proc_accept_po" ||
    kind === "proc_issue_po" ||
    kind === "proc_hold" ||
    kind === "proc_freight";

  return (
    <Screen
      scroll
      banner={<OfflineBanner />}
      header={<SubHeader title={job.approveLabel || "Job"} />}
      contentStyle={styles.content}
    >
      <Card style={styles.card}>
        <Text style={styles.ref}>{job.reference}</Text>
        <Text style={styles.title}>{job.title}</Text>
        {job.detail ? <Text style={styles.detail}>{job.detail}</Text> : null}
        {job.remarks ? (
          <View style={styles.remarksBox}>
            <Text style={styles.remarksLabel}>Brief</Text>
            <Text style={styles.remarks}>{job.remarks}</Text>
          </View>
        ) : null}
        <Text style={styles.meta}>Status · {job.status}</Text>
      </Card>

      <View style={styles.actions}>
        {canDecide ? (
          <>
            <Button
              title={
                kind === "crm_attach"
                  ? job.approveLabel || "Attach file"
                  : job.approveLabel || "Approve"
              }
              loading={busy}
              onPress={() => setPending({ job, outcome: "approved" })}
            />
            <Button
              title={kind === "crm_attach" ? "Can't attach" : "Reject"}
              variant="danger"
              loading={busy}
              onPress={() => setPending({ job, outcome: "rejected" })}
            />
          </>
        ) : null}

        {kind === "crm_complex" ? (
          <Button
            title="Complete in CRM"
            loading={busy}
            onPress={() => void onOpen()}
          />
        ) : (
          <Button
            title={canDecide ? "Open" : job.approveLabel || "Open"}
            variant={canDecide ? "secondary" : "primary"}
            loading={busy}
            onPress={() => void onOpen()}
          />
        )}

        <Button
          title="All My Jobs"
          variant="ghost"
          onPress={() => router.replace("/my-jobs" as never)}
        />
      </View>

      <JobDecisionSheet
        pending={pending}
        onClose={() => setPending(null)}
        onCompleted={() => {
          setPending(null);
          router.replace("/my-jobs" as never);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingBottom: spacing.xl },
  card: { gap: spacing.sm, padding: spacing.md },
  ref: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
  },
  title: {
    fontSize: 18,
    fontWeight: "600",
    color: colors.onSurface,
  },
  detail: {
    fontSize: 14,
    color: colors.onSurfaceVariant,
    lineHeight: 20,
  },
  remarksBox: {
    marginTop: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceLow,
    gap: 4,
  },
  remarksLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
    textTransform: "uppercase",
  },
  remarks: {
    fontSize: 13,
    color: colors.onSurface,
    lineHeight: 18,
  },
  meta: {
    fontSize: 12,
    color: colors.onSurfaceVariant,
    marginTop: 4,
  },
  actions: { gap: spacing.sm },
});
