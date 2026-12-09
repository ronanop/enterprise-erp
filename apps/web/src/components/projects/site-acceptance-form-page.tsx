"use client";

import { useCallback, useMemo, useRef } from "react";
import { CloudUpload } from "lucide-react";

import {
  ProjectsRecordForm,
  dateIfAnswered,
  orNull,
  yesNoFromBoolDate,
  type FormSection,
  type FormValues,
} from "@/components/projects/projects-record-form";
import {
  INTAKE_SUMMARY_EMPTY,
  intakeSummarySection,
  intakeSummaryValues,
  loadIntakeSummaryLookups,
} from "@/components/projects/site-intake-summary";
import {
  advanceSiteInstallation,
  getProject,
  getSiteInstallationByProject,
  updateSiteInstallationByProject,
} from "@/services/projects-portal-service";
import {
  resolveStageOwnerDisplay,
  stageOwnerBannerSection,
} from "@/components/projects/site-stage-assignments";
import {
  isProgressCompleteForAdvance,
  stageClosingSections,
} from "@/components/projects/site-stage-attachment";
import { useSiteStageFormReadOnlyMeta } from "@/components/projects/site-stage-form-read-only-context";
import { SiteStageExportButton } from "@/components/projects/site-stage-export-button";

const EMPTY: FormValues = {
  ...INTAKE_SUMMARY_EMPTY,
  delivery_type: "server_os_rack",
  stage_assignee_label: "",
  os_installation_done: "",
  mbss_done: "",
  vascan_done: "",
  handover_to_cloud_done: "",
  handover_to_cloud_date: "",
  hwat_request_done: "",
  hwat_request_date: "",
  hwat_signoff_received: "",
  hwat_signoff_date: "",
  acceptance_progress_status: "",
  acceptance_attachment_name: "",
  acceptance_remarks: "",
};

function asBool(v: string | undefined): boolean {
  return v === "true";
}

function dateOrEmpty(v: string | null | undefined): string {
  return v ? String(v).slice(0, 10) : "";
}

export function SiteAcceptanceFormPage({ projectId }: { projectId: string }) {
  const stageFormMeta = useSiteStageFormReadOnlyMeta();
  const loadedValuesRef = useRef<FormValues | null>(null);

  const load = useCallback(async () => {
    const [project, site, lookups] = await Promise.all([
      getProject(projectId),
      getSiteInstallationByProject(projectId),
      loadIntakeSummaryLookups(),
    ]);
    const type = site.delivery_type || "server_os_rack";
    const owner = resolveStageOwnerDisplay(site, "acceptance", lookups.employees);

    const values = {
      ...intakeSummaryValues({
        project,
        site,
        branches: lookups.branches,
        customers: lookups.customers,
        employees: lookups.employees,
      }),
      stage_assignee_label: owner.stage_assignee_label,
      delivery_type: type,
      os_installation_done: site.os_installation_done ? "Done" : "Pending",
      mbss_done: site.mbss_done ? "Done" : "Pending",
      vascan_done: site.vascan_done ? "Done" : "Pending",
      handover_to_cloud_done: yesNoFromBoolDate(
        site.handover_to_cloud_done,
        site.handover_to_cloud_date,
      ),
      handover_to_cloud_date: dateOrEmpty(site.handover_to_cloud_date),
      hwat_request_done: yesNoFromBoolDate(
        site.hwat_request_done,
        site.hwat_request_date,
      ),
      hwat_request_date: dateOrEmpty(site.hwat_request_date),
      hwat_signoff_received: yesNoFromBoolDate(
        site.hwat_signoff_received,
        site.hwat_signoff_date,
      ),
      hwat_signoff_date: dateOrEmpty(site.hwat_signoff_date),
      acceptance_progress_status: site.acceptance_progress_status ?? "",
      acceptance_attachment_name: site.acceptance_attachment_name ?? "",
      acceptance_remarks: site.acceptance_remarks ?? "",
    } satisfies FormValues;
    loadedValuesRef.current = values;
    return { values };
  }, [projectId]);

  const onSave = useCallback(
    async (v: FormValues) => {
      await updateSiteInstallationByProject(projectId, {
        handover_to_cloud_done: asBool(v.handover_to_cloud_done),
        handover_to_cloud_date: dateIfAnswered(
          v.handover_to_cloud_done,
          v.handover_to_cloud_date,
        ),
        hwat_request_done: asBool(v.hwat_request_done),
        hwat_request_date: dateIfAnswered(
          v.hwat_request_done,
          v.hwat_request_date,
        ),
        hwat_signoff_received: asBool(v.hwat_signoff_received),
        hwat_signoff_date: dateIfAnswered(
          v.hwat_signoff_received,
          v.hwat_signoff_date,
        ),
        acceptance_progress_status: orNull(v.acceptance_progress_status),
        acceptance_attachment_name: orNull(v.acceptance_attachment_name),
        acceptance_remarks: orNull(v.acceptance_remarks),
      });

      loadedValuesRef.current = v;

      if (isProgressCompleteForAdvance(v.acceptance_progress_status)) {
        await advanceSiteInstallation(projectId, "complete_acceptance");
      }

      return `/projects/my-jobs`;
    },
    [projectId],
  );

  const sections = useMemo<FormSection[]>(() => {
    // Always show the full Acceptance checklist (not filtered by delivery type).
    const fields: FormSection["fields"] = [
      {
        name: "os_installation_done",
        label: "OS Installation (from Configuration)",
        type: "readonly",
      },
      {
        name: "mbss_done",
        label: "MBSS (from Configuration)",
        type: "readonly",
      },
      {
        name: "vascan_done",
        label: "VASCAN (from Configuration)",
        type: "readonly",
      },
      {
        name: "handover_to_cloud_done",
        label: "Handover to Application Team",
        type: "yesno",
        clearFieldsOnChange: ["handover_to_cloud_date"],
      },
      {
        name: "handover_to_cloud_date",
        label: "Handover to Application Team Date",
        type: "date",
        required: true,
        visibleWhen: (v) => v.handover_to_cloud_done === "true",
      },
      {
        name: "hwat_request_done",
        label: "HW-AT Request",
        type: "yesno",
        clearFieldsOnChange: ["hwat_request_date"],
      },
      {
        name: "hwat_request_date",
        label: "HW-AT Request Date",
        type: "date",
        required: true,
        visibleWhen: (v) => v.hwat_request_done === "true",
      },
      {
        name: "hwat_signoff_received",
        label: "HW-AT Sign-off from Circle",
        type: "yesno",
        clearFieldsOnChange: ["hwat_signoff_date"],
      },
      {
        name: "hwat_signoff_date",
        label: "HW-AT Sign-off Date",
        type: "date",
        required: true,
        visibleWhen: (v) => v.hwat_signoff_received === "true",
      },
    ];

    return [
      intakeSummarySection(),
      stageOwnerBannerSection(),
      {
        title: "Acceptance / Closure",
        subtitle:
          "Step 8 - HW-AT + Circle sign-off · Handover to Application Team",
        icon: CloudUpload,
        fields,
      },
      ...stageClosingSections(
        "acceptance_progress_status",
        "acceptance_attachment_name",
        "acceptance_remarks",
        "Acceptance",
      ),
    ];
  }, []);

  return (
    <ProjectsRecordForm
      title="Acceptance / Closure"
      description="Step 8 - Complete HW-AT, Circle sign-off, and Handover to Application Team."
      backHref={
        stageFormMeta.readOnly
          ? (stageFormMeta.backHref ?? `/projects/projects/${projectId}`)
          : `/projects/my-jobs`
      }
      backLabel={
        stageFormMeta.readOnly
          ? (stageFormMeta.backLabel ?? "Back")
          : "Back to My Jobs"
      }
      readOnly={stageFormMeta.readOnly}
      readOnlyBanner={stageFormMeta.readOnlyBanner}
      submitLabel="Save"
      sections={sections}
      emptyValues={EMPTY}
      load={load}
      onSave={onSave}
      attachmentProjectId={projectId}
      headerActions={
        stageFormMeta.readOnly ? (
          <SiteStageExportButton projectId={projectId} stage="acceptance" />
        ) : null
      }
    />
  );
}
