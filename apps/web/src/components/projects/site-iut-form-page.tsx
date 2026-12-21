"use client";

import { useCallback, useMemo } from "react";
import { ArrowLeftRight } from "lucide-react";

import {
  cloudPoLinesIutFullyAnswered,
  draftsFromCloudPoLines,
  draftsToCloudPoLines,
  parseCloudPoDeliveryDrafts,
  serializeCloudPoDeliveryDrafts,
} from "@/components/projects/cloud-po-delivery-lines";
import {
  emptyTypeQtyLine,
  linesFromMaterial,
  materialLinesIutFullyAnswered,
  parseTypeQtyLines,
  serializeTypeQtyLines,
  typeQtyLinesToMaterial,
} from "@/components/projects/material-type-qty-lines";
import {
  CABLE_TYPES,
  INDUSTRIAL_SOCKET_TYPES,
  LUG_TYPES,
} from "@/components/projects/projects-domain";
import {
  orNull,
  ProjectsRecordForm,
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

const EMPTY_LINES = serializeTypeQtyLines([emptyTypeQtyLine()]);

const EMPTY: FormValues = {
  ...INTAKE_SUMMARY_EMPTY,
  delivery_type: "",
  stage_assignee_label: "",
  cloud_po_lines: "[]",
  cable_lines: EMPTY_LINES,
  socket_lines: EMPTY_LINES,
  lug_lines: EMPTY_LINES,
  iut_progress_status: "",
  iut_attachment_name: "",
  iut_remarks: "",
};

export function SiteIutFormPage({ projectId }: { projectId: string }) {
  const stageFormMeta = useSiteStageFormReadOnlyMeta();

  const load = useCallback(async () => {
    const [project, site, lookups] = await Promise.all([
      getProject(projectId),
      getSiteInstallationByProject(projectId),
      loadIntakeSummaryLookups(),
    ]);
    const owner = resolveStageOwnerDisplay(site, "iut", lookups.employees);
    const defaultSite = site.site_name?.trim() || "";

    const withSite = <T extends { site_name: string }>(lines: T[]): T[] =>
      lines.map((line) =>
        line.site_name.trim()
          ? line
          : { ...line, site_name: defaultSite },
      );

    return {
      values: {
        ...intakeSummaryValues({
          project,
          site,
          branches: lookups.branches,
          customers: lookups.customers,
          employees: lookups.employees,
        }),
        delivery_type: site.delivery_type ?? "",
        stage_assignee_label: owner.stage_assignee_label,
        cloud_po_lines: serializeCloudPoDeliveryDrafts(draftsFromCloudPoLines(site)),
        cable_lines: serializeTypeQtyLines(
          withSite(linesFromMaterial(site.cable_lines, CABLE_TYPES)),
        ),
        socket_lines: serializeTypeQtyLines(
          withSite(
            linesFromMaterial(site.industrial_socket_lines, INDUSTRIAL_SOCKET_TYPES),
          ),
        ),
        lug_lines: serializeTypeQtyLines(
          withSite(linesFromMaterial(site.lug_lines, LUG_TYPES)),
        ),
        iut_progress_status: site.iut_progress_status ?? "",
        iut_attachment_name: site.iut_attachment_name ?? "",
        iut_remarks: site.iut_remarks ?? "",
      } satisfies FormValues,
    };
  }, [projectId]);

  const linesPayload = useCallback((v: FormValues) => {
    const drafts = parseCloudPoDeliveryDrafts(v.cloud_po_lines);
    return {
      drafts,
      cloud_po_lines: draftsToCloudPoLines(drafts),
      cable_lines: typeQtyLinesToMaterial(parseTypeQtyLines(v.cable_lines)),
      industrial_socket_lines: typeQtyLinesToMaterial(
        parseTypeQtyLines(v.socket_lines),
      ),
      lug_lines: typeQtyLinesToMaterial(parseTypeQtyLines(v.lug_lines)),
    };
  }, []);

  const formatTransfersNotice = useCallback(
    (transfers: Array<{ line_label?: string; quantity?: number; dest_project_name?: string }> | null | undefined) => {
      if (!transfers?.length) return null;
      const details = transfers
        .map(
          (t) =>
            `${t.line_label || "PO"} × ${t.quantity ?? 0} → ${t.dest_project_name || "destination"}`,
        )
        .join("; ");
      return `Moved to destination SCM: ${details}`;
    },
    [],
  );

  const onSave = useCallback(
    async (v: FormValues) => {
      const payload = linesPayload(v);
      const materialsAnswered =
        materialLinesIutFullyAnswered(v.cable_lines) &&
        materialLinesIutFullyAnswered(v.socket_lines) &&
        materialLinesIutFullyAnswered(v.lug_lines);
      const answered =
        cloudPoLinesIutFullyAnswered(payload.drafts) && materialsAnswered;

      if (isProgressCompleteForAdvance(v.iut_progress_status) && !answered) {
        throw new Error(
          "Answer IUT Yes/No for every PO and material line before marking Completed. Yes lines need a transfer quantity (at most SCM qty) and new site name. Use Mark all No to skip.",
        );
      }

      const saved = await updateSiteInstallationByProject(projectId, {
        cloud_po_lines: payload.cloud_po_lines,
        cable_lines: payload.cable_lines,
        industrial_socket_lines: payload.industrial_socket_lines,
        lug_lines: payload.lug_lines,
        iut_progress_status: orNull(v.iut_progress_status),
        iut_attachment_name: orNull(v.iut_attachment_name),
        iut_remarks: orNull(v.iut_remarks),
      });
      const moved = formatTransfersNotice(saved.iut_transfers_applied);

      if (isProgressCompleteForAdvance(v.iut_progress_status) && answered) {
        await advanceSiteInstallation(projectId, "complete_iut");
        return `/projects/my-jobs`;
      }

      return {
        href: `/projects/projects/${projectId}/iut`,
        notice: moved || "Saved",
      };
    },
    [formatTransfersNotice, linesPayload, projectId],
  );

  const sections = useMemo<FormSection[]>(
    () => [
      intakeSummarySection(),
      stageOwnerBannerSection(),
      {
        title: "Inter-Unit Transfer",
        subtitle:
          "For each PO line, Yes + qty + destination project moves that qty into the destination project's SCM (available for their Delivery & Installation — not marked onsite/installed). Cable / Socket / Lugs stay in Survey and are only stamped here. Changes save only when you click Save. Remaining SCM qty stays on this site for Onsite Delivery.",
        icon: ArrowLeftRight,
        fields: [
          {
            name: "cloud_po_lines",
            label: "PO & material lines — IUT",
            type: "cloud_po_lines",
            deliveryMode: "iut",
            iutMaterialFields: {
              cable: "cable_lines",
              socket: "socket_lines",
              lug: "lug_lines",
              defaultSiteField: "intake_site_name",
            },
            full: true,
          },
        ],
      },
      ...stageClosingSections(
        "iut_progress_status",
        "iut_attachment_name",
        "iut_remarks",
        "IUT",
      ),
    ],
    [],
  );

  return (
    <ProjectsRecordForm
      title="IUT"
      description="Step 4 - Inter-Unit Transfer per PO / material line. Next: Onsite Delivery."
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
          <SiteStageExportButton projectId={projectId} stage="iut" />
        ) : null
      }
    />
  );
}
