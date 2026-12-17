import { Fragment, useCallback, useMemo, useState } from "react";
import {
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { SubHeader } from "@/components/AppHeader";
import { IconBriefcase } from "@/components/icons";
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
  FilterChips,
  Screen,
} from "@/components/ui";
import { useAuth } from "@/context/auth-context";
import { ApiClientError } from "@/services/api-client";
import {
  loadPlatformMyJobs,
  openErpPath,
  totalPlatformMyJobCount,
  type PlatformMyJobModuleSection,
  type PlatformMyJobRow,
} from "@/services/my-jobs";
import { loadErpSessionHints } from "@/services/my-jobs/session";
import { colors, radii, spacing } from "@/theme/colors";

/** Keep jobs that share a groupKey adjacent (web orderJobsByGroup). */
function orderJobsByGroup(jobs: PlatformMyJobRow[]): PlatformMyJobRow[] {
  const placed = new Set<string>();
  const out: PlatformMyJobRow[] = [];
  for (const job of jobs) {
    if (!job.groupKey) {
      out.push(job);
      continue;
    }
    if (placed.has(job.groupKey)) continue;
    placed.add(job.groupKey);
    out.push(...jobs.filter((row) => row.groupKey === job.groupKey));
  }
  return out;
}

function statusTone(status: string): string {
  const s = status.toLowerCase();
  if (s.includes("pending") || s.includes("open")) return colors.warning;
  if (s.includes("reject")) return colors.error;
  if (s.includes("approv") || s.includes("done") || s.includes("complete")) {
    return colors.success;
  }
  return colors.onSurfaceVariant;
}

export default function MyJobsScreen() {
  const router = useRouter();
  const { me } = useAuth();
  const [sections, setSections] = useState<PlatformMyJobModuleSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState("All");
  const [pending, setPending] = useState<PendingJobDecision | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const hints = await loadErpSessionHints(me?.user_id ?? null);
      const data = await loadPlatformMyJobs({
        currentUserId: hints.userId,
        isErpAdmin: hints.isErpAdmin,
        adminModuleKeys: hints.adminModuleKeys,
      });
      setSections(data);
    } catch (err) {
      setSections([]);
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not load My Jobs",
      );
    }
  }, [me?.user_id]);

  useFocusEffect(
    useCallback(() => {
      setLoading(true);
      load().finally(() => setLoading(false));
    }, [load]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const filters = useMemo(() => {
    const keys = sections
      .filter((s) => s.jobs.length > 0 || s.error)
      .map((s) => s.moduleTitle);
    return ["All", ...keys];
  }, [sections]);

  const visible = useMemo(() => {
    const withContent = sections.filter((s) => s.jobs.length > 0 || s.error);
    if (filter === "All") return withContent;
    return withContent.filter((s) => s.moduleTitle === filter);
  }, [sections, filter]);

  const total = totalPlatformMyJobCount(sections);

  function openDecision(job: PlatformMyJobRow, outcome: "approved" | "rejected") {
    setActionError(null);
    setPending({ job, outcome });
  }

  async function onOpenRelated(job: PlatformMyJobRow) {
    setBusyJobId(job.id);
    setActionError(null);
    try {
      if (job.href === "/approvals" || job.actionKind === "hr_act") {
        router.push("/approvals" as never);
        return;
      }
      if (job.actionKind === "crm_complex") {
        await openErpPath(job.href || "/crm/job-workspace");
        return;
      }
      if (job.actionKind === "proc_invoice" || job.openMode === "invoice_generation_dialog") {
        await openErpPath("/procurement/my-jobs");
        return;
      }
      if (job.formPath || job.actionKind === "link") {
        if (job.href === "/approvals") {
          router.push("/approvals" as never);
          return;
        }
        await openErpPath(job.formPath || job.href);
        return;
      }
      await openErpPath(job.href);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Could not open record",
      );
    } finally {
      setBusyJobId(null);
    }
  }

  /** Inline actions — same buttons as web PlatformMyJobsPage.renderJobActions. */
  function renderJobActions(job: PlatformMyJobRow) {
    const busy = busyJobId === job.id;
    const kind = job.actionKind;

    if (kind === "crm_approve" || kind === "crm_provide_freight") {
      return (
        <View style={styles.actions}>
          <Button
            title={job.approveLabel || "Approve"}
            disabled={busy}
            onPress={() => openDecision(job, "approved")}
            style={styles.actionBtn}
          />
          <Button
            title="Reject"
            variant="danger"
            disabled={busy}
            onPress={() => openDecision(job, "rejected")}
            style={styles.actionBtn}
          />
          {kind === "crm_approve" ? (
            <Button
              title="Open"
              variant="secondary"
              disabled={busy}
              onPress={() => void onOpenRelated(job)}
              style={styles.actionBtn}
            />
          ) : null}
        </View>
      );
    }

    if (kind === "crm_attach") {
      return (
        <View style={styles.actions}>
          <Button
            title={job.approveLabel || "Attach file"}
            disabled={busy}
            onPress={() => openDecision(job, "approved")}
            style={styles.actionBtn}
          />
          <Button
            title="Can't attach"
            variant="danger"
            disabled={busy}
            onPress={() => openDecision(job, "rejected")}
            style={styles.actionBtn}
          />
          <Button
            title="Open"
            variant="secondary"
            disabled={busy}
            onPress={() => void onOpenRelated(job)}
            style={styles.actionBtn}
          />
        </View>
      );
    }

    if (kind === "crm_complex") {
      return (
        <View style={styles.actions}>
          <Button
            title="Complete in CRM"
            disabled={busy}
            onPress={() => void onOpenRelated(job)}
            style={styles.actionBtn}
          />
        </View>
      );
    }

    if (
      kind === "proc_accept_po" ||
      kind === "proc_issue_po" ||
      kind === "proc_hold" ||
      kind === "proc_freight"
    ) {
      return (
        <View style={styles.actions}>
          <Button
            title={
              job.approveLabel ||
              (kind === "proc_issue_po" ? "Issue PO" : "Accept PO")
            }
            disabled={busy}
            onPress={() => openDecision(job, "approved")}
            style={styles.actionBtn}
          />
          <Button
            title="Reject"
            variant="danger"
            disabled={busy}
            onPress={() => openDecision(job, "rejected")}
            style={styles.actionBtn}
          />
          <Button
            title="Open"
            variant="secondary"
            disabled={busy}
            onPress={() => void onOpenRelated(job)}
            style={styles.actionBtn}
          />
        </View>
      );
    }

    if (kind === "proc_invoice" || job.openMode === "invoice_generation_dialog") {
      return (
        <View style={styles.actions}>
          <Button
            title={job.approveLabel || "Generate invoice"}
            disabled={busy}
            onPress={() => void onOpenRelated(job)}
            style={styles.actionBtn}
          />
        </View>
      );
    }

    return (
      <View style={styles.actions}>
        <Button
          title={job.approveLabel || "Open"}
          variant="secondary"
          disabled={busy}
          onPress={() => void onOpenRelated(job)}
          style={styles.actionBtn}
        />
      </View>
    );
  }

  return (
    <Screen
      scroll
      banner={<OfflineBanner />}
      header={<SubHeader title="My Jobs" />}
      contentStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void onRefresh()}
        />
      }
    >
      <View style={styles.hero}>
        <View style={styles.heroIcon}>
          <IconBriefcase size={22} color={colors.primary} />
        </View>
        <View style={styles.heroCopy}>
          <Text style={styles.heroTitle}>
            {loading
              ? "Loading…"
              : total === 0
                ? "No jobs assigned"
                : `${total} open job${total === 1 ? "" : "s"}`}
          </Text>
          <Text style={styles.heroHint}>
            Approvals and assigned work across every module you can access — same
            inbox as ERP.
          </Text>
        </View>
      </View>

      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {actionError ? <ErrorBox>{actionError}</ErrorBox> : null}

      {!loading && visible.length > 0 ? (
        <FilterChips options={filters} value={filter} onChange={setFilter} />
      ) : null}

      {loading ? (
        <EmptyState title="Loading…" message="Fetching your assigned jobs" />
      ) : visible.length === 0 ? (
        <EmptyState
          title="No jobs assigned"
          message="When CRM approvals, project delivery steps, HR requests, or procurement invoice jobs are assigned to you, they appear here grouped by module."
        />
      ) : (
        visible.map((section) => {
          const ordered = orderJobsByGroup(section.jobs);
          return (
            <View key={section.moduleKey} style={styles.section}>
              <View style={styles.sectionHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sectionTitle}>{section.moduleTitle}</Text>
                  <Text style={styles.sectionSub}>
                    {section.error
                      ? "Could not load"
                      : `${section.jobs.length} open job${section.jobs.length === 1 ? "" : "s"}`}
                  </Text>
                </View>
                <Pressable
                  onPress={() => void openErpPath(section.moduleHref)}
                  hitSlop={8}
                >
                  <Text style={styles.moduleLink}>Open module</Text>
                </Pressable>
              </View>

              {section.error ? (
                <Card style={styles.errorCard}>
                  <Text style={styles.errorText}>{section.error}</Text>
                </Card>
              ) : null}

              {ordered.map((job, jobIndex) => {
                const startsGroup =
                  Boolean(job.groupKey) &&
                  ordered[jobIndex - 1]?.groupKey !== job.groupKey;
                const groupSize = job.groupKey
                  ? ordered.filter((row) => row.groupKey === job.groupKey).length
                  : 0;
                return (
                  <Fragment key={job.id}>
                    {startsGroup ? (
                      <View style={styles.groupHeader}>
                        <Text style={styles.groupLabel}>
                          {job.groupLabel || "Grouped jobs"}
                        </Text>
                        <Text style={styles.groupHint}>
                          {job.groupHint ? `${job.groupHint} · ` : ""}
                          {groupSize} destination{groupSize === 1 ? "" : "s"}
                        </Text>
                      </View>
                    ) : null}
                    <Card
                      style={[
                        styles.jobCard,
                        job.groupKey ? styles.jobGrouped : null,
                      ]}
                    >
                      <View style={styles.jobTop}>
                        <Text style={styles.jobRef} numberOfLines={1}>
                          {job.reference || "—"}
                        </Text>
                        <Text
                          style={[
                            styles.jobStatus,
                            { color: statusTone(job.status) },
                          ]}
                        >
                          {job.status}
                        </Text>
                      </View>
                      <Text style={styles.jobTitle}>{job.title}</Text>
                      {job.detail ? (
                        <Text style={styles.jobDetail} numberOfLines={3}>
                          {job.detail}
                        </Text>
                      ) : null}
                      {renderJobActions(job)}
                    </Card>
                  </Fragment>
                );
              })}
            </View>
          );
        })
      )}

      <JobDecisionSheet
        pending={pending}
        onClose={() => setPending(null)}
        onCompleted={() => {
          setPending(null);
          void load();
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
    paddingBottom: spacing.xl,
  },
  hero: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  heroIcon: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    backgroundColor: colors.primaryMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  heroCopy: { flex: 1, gap: 2 },
  heroTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: colors.onSurface,
  },
  heroHint: {
    fontSize: 13,
    color: colors.onSurfaceVariant,
    lineHeight: 18,
  },
  section: { gap: spacing.sm },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.onSurface,
  },
  sectionSub: {
    fontSize: 12,
    color: colors.onSurfaceVariant,
    marginTop: 2,
  },
  moduleLink: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.primary,
  },
  errorCard: {
    padding: spacing.md,
    backgroundColor: colors.errorContainer,
  },
  errorText: { fontSize: 13, color: colors.error },
  groupHeader: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.surfaceLow,
    borderRadius: radii.sm,
    gap: 2,
  },
  groupLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurface,
  },
  groupHint: {
    fontSize: 11,
    color: colors.onSurfaceVariant,
  },
  jobCard: {
    gap: spacing.sm,
    padding: spacing.md,
  },
  jobGrouped: {
    borderLeftWidth: 2,
    borderLeftColor: "rgba(11,87,208,0.35)",
  },
  jobTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  jobRef: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.onSurfaceVariant,
    flexShrink: 1,
  },
  jobStatus: {
    fontSize: 11,
    fontWeight: "600",
    textTransform: "capitalize",
  },
  jobTitle: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.onSurface,
  },
  jobDetail: {
    fontSize: 13,
    color: colors.onSurfaceVariant,
    lineHeight: 18,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  actionBtn: {
    flexGrow: 1,
    flexBasis: "30%",
    minWidth: 100,
  },
});
