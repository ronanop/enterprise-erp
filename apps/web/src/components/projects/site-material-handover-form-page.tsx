"use client";

import { useCallback, useMemo, useRef } from "react";
import { Package } from "lucide-react";

import {
  emptyTypeQtyLine,
  linesFromMaterial,
  serializeTypeQtyLines,
} from "@/components/projects/material-type-qty-lines";
import {
  CABLE_TYPES,
  INDUSTRIAL_SOCKET_TYPES,
  LUG_TYPES,
  deliveryIncludesRack,
} from "@/components/projects/projects-domain";
import {
  dateIfAnswered,
  orNull,
  ProjectsRecordForm,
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

const EMPTY_LINES = serializeTypeQtyLines([emptyTypeQtyLine()]);

const EMPTY: FormValues = {
  ...INTAKE_SUMMARY_EMPTY,
  delivery_type: "",
  stage_assignee_label: "",
  cable_lines: EMPTY_LINES,
  socket_lines: EMPTY_LINES,
  lug_lines: EMPTY_LINES,
  im_material: "",
  im_material_date: "",
  material_handover_done: "",
  material_handover_date: "",
  material_handover_to_name: "",
  material_handover_progress_status: "",
  material_handover_attachment_name: "",
  material_handover_remarks: "",
};

function asBool(v: string | undefined): boolean {
  return v === "true";
}

function dateOrEmpty(v: string | null | undefined): string {
  return v ? String(v).slice(0, 10) : "";
}

function isRack(values: FormValues): boolean {
  return deliveryIncludesRack(values.delivery_type);
}

export function SiteMaterialHandoverFormPage({ projectId }: { projectId: string }) {
  const stageFormMeta = useSiteStageFormReadOnlyMeta();
  const loadedValuesRef = useRef<FormValues | null>(null);

  const load = useCallback(async () => {
    const [project, site, lookups] = await Promise.all([
      getProject(projectId),
      getSiteInstallationByProject(projectId),
      loadIntakeSummaryLookups(),
    ]);
    const owner = resolveStageOwnerDisplay(site, "material_handover", lookups.employees);

    const values = {
      ...intakeSummaryValues({
        project,
        site,
        branches: lookups.branches,
        customers: lookups.customers,
        employees: lookups.employees,
      }),
      delivery_type: site.delivery_type ?? "",
      stage_assignee_label: owner.stage_assignee_label,
      cable_lines: serializeTypeQtyLines(
        linesFromMaterial(site.cable_lines, CABLE_TYPES),
      ),
      socket_lines: serializeTypeQtyLines(
        linesFromMaterial(site.industrial_socket_lines, INDUSTRIAL_SOCKET_TYPES),
      ),
      lug_lines: serializeTypeQtyLines(
        linesFromMaterial(site.lug_lines, LUG_TYPES),
      ),
      im_material: yesNoFromBoolDate(site.im_material, site.im_material_date),
      im_material_date: dateOrEmpty(site.im_material_date),
      material_handover_done: yesNoFromBoolDate(
        site.material_handover_done,
        site.material_handover_date,
      ),
      material_handover_date: dateOrEmpty(site.material_handover_date),
      material_handover_to_name: site.material_handover_to_name ?? "",
      material_handover_progress_status: site.material_handover_progress_status ?? "",
      material_handover_attachment_name: site.material_handover_attachment_name ?? "",
      material_handover_remarks: site.material_handover_remarks ?? "",
    } satisfies FormValues;
    loadedValuesRef.current = values;
    return { values };
  }, [projectId]);

  const onSave = useCallback(
    async (v: FormValues) => {
      await updateSiteInstallationByProject(projectId, {
        im_material: asBool(v.im_material),
        im_material_date: dateIfAnswered(v.im_material, v.im_material_date),
        material_handover_done: asBool(v.material_handover_done),
        material_handover_date: dateIfAnswered(
          v.material_handover_done,
          v.material_handover_date,
        ),
        material_handover_to_name: asBool(v.material_handover_done)
          ? orNull(v.material_handover_to_name)
          : null,
        material_handover_progress_status: orNull(v.material_handover_progress_status),
        material_handover_attachment_name: orNull(v.material_handover_attachment_name),
        material_handover_remarks: orNull(v.material_handover_remarks),
      });

      loadedValuesRef.current = v;

      if (isProgressCompleteForAdvance(v.material_handover_progress_status)) {
        await advanceSiteInstallation(projectId, "complete_material_handover");
      }

      return `/projects/my-jobs`;
    },
    [projectId],
  );

  const sections = useMemo<FormSection[]>(
    () => [
      intakeSummarySection(),
      stageOwnerBannerSection(),
      {
        title: "IM material & handover",
        subtitle: "Confirm IM material and warehouse-to-site handover.",
        icon: Package,
        fields: [
          {
            name: "cable_lines",
            label: "Cable",
            type: "type_qty_lines",
            full: true,
            showDate: false,
            datesOnly: true,
            readOnly: true,
            options: CABLE_TYPES,
            visibleWhen: isRack,
          },
          {
            name: "socket_lines",
            label: "Industrial Socket",
            type: "type_qty_lines",
            full: true,
            showDate: false,
            datesOnly: true,
            readOnly: true,
            options: INDUSTRIAL_SOCKET_TYPES,
            visibleWhen: isRack,
          },
          {
            name: "lug_lines",
            label: "Lugs",
            type: "type_qty_lines",
            full: true,
            showDate: false,
            datesOnly: true,
            readOnly: true,
            options: LUG_TYPES,
            visibleWhen: isRack,
          },
          {
            name: "im_material",
            label: "IM Material",
            type: "yesno",
            clearFieldsOnChange: ["im_material_date"],
          },
          {
            name: "im_material_date",
            label: "IM Material Date",
            type: "date",
            required: true,
            visibleWhen: (v) => v.im_material === "true",
          },
          {
            name: "material_handover_done",
            label: "Material Handover (WH → Site)",
            type: "yesno",
            clearFieldsOnChange: ["material_handover_date", "material_handover_to_name"],
          },
          {
            name: "material_handover_date",
            label: "Material Handover Date",
            type: "date",
            required: true,
            visibleWhen: (v) => v.material_handover_done === "true",
          },
          {
            name: "material_handover_to_name",
            label: "Handed Over To (Name)",
            type: "text",
            required: true,
            placeholder: "Person who received the materials",
            visibleWhen: (v) => v.material_handover_done === "true",
          },
        ],
      },
      ...stageClosingSections(
        "material_handover_progress_status",
        "material_handover_attachment_name",
        "material_handover_remarks",
        "Material Handover",
      ),
    ],
    [],
  );

  return (
    <ProjectsRecordForm
      title="Material Handover"
      description="Step 6 - IM material and WH → site handover."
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
          <SiteStageExportButton projectId={projectId} stage="material_handover" />
        ) : null
      }
    />
  );
}
