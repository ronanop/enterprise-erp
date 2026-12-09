"use client";

import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MapPin } from "lucide-react";

import { SITE_DELIVERY_TYPES } from "@/components/projects/projects-domain";
import {
  orNull,
  ProjectsRecordForm,
  type FormSection,
  type FormValues,
  type Lookups,
} from "@/components/projects/projects-record-form";
import {
  advanceSiteInstallation,
  createProject,
  getProject,
  getProjectPoHandoff,
  getProjectPoHandoffById,
  getProjectPoPrefill,
  getProjectPoPrefillByHandoff,
  getSiteInstallationByProject,
  listBranchOptions,
  listCustomerOptions,
  listProjectManagementTeamOptions,
  updateProject,
  updateSiteInstallationByProject,
  type ProjectFormInput,
} from "@/services/projects-portal-service";
import { getPurchaseOrder, getScmOvfPreview } from "@/services/procurement-service";
import { challanDeliveredQuantity } from "@/utils/delivery-challan-bill";
import { listDeliveryChallansByOrderId } from "@/utils/delivery-challan-storage";
import { resolveScmInstallationPrefillForOrder } from "@/utils/installation-storage";

function digitsOnly(value: string | number | null | undefined): string {
  if (value == null) return "";
  return String(value).replace(/[^\d]/g, "");
}

function intOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Older SCM shares stored type/qty only in remarks text. */
function valueFromRemarks(remarks: string | null | undefined, label: string): string {
  if (!remarks?.trim() || !label.trim()) return "";
  const prefix = `${label}:`;
  const idx = remarks.toLowerCase().indexOf(prefix.toLowerCase());
  if (idx < 0) return "";
  return remarks.slice(idx + prefix.length).trim().split(/\r?\n/)[0]?.trim() || "";
}

const EMPTY_CREATE: FormValues = {
  branch_id: "",
  circle: "",
  company_po_number: "",
  customer_po_number: "",
  customer_id: "",
  customer_label: "",
  // Projects selects delivery type — do not default from CRM/SCM.
  delivery_type: "",
  program_code: "",
  project_name: "",
  rack_qty: "",
  server_qty: "",
  server_type: "",
  site_name: "",
  project_manager_employee_id: "",
  rfai_request_done: "",
  rfai_number: "",
};

/** Handoff stubs like "N/A" / "-" should not populate qty fields. */
function qtyPrefill(value: string | number | null | undefined): string {
  const digits = digitsOnly(value);
  if (digits) return digits;
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw || raw === "n/a" || raw === "-" || raw === "na" || raw === "tbd") {
    return "";
  }
  return "";
}

const EMPTY_EDIT: FormValues = {
  ...EMPTY_CREATE,
  project_code: "",
  status: "draft",
};

export function ProjectFormPage({ projectId }: { projectId?: string }) {
  const isEdit = Boolean(projectId);
  const searchParams = useSearchParams();
  const poId = searchParams.get("po_id");
  const handoffId = searchParams.get("handoff_id");
  const fromCloudQueue = searchParams.get("cloud") === "1";
  const [linkedPoId, setLinkedPoId] = useState<string | null>(poId);

  const load = useCallback(async (): Promise<{ values?: FormValues; lookups?: Lookups }> => {
    const [branches, team, customers, record, prefill] = await Promise.all([
      listBranchOptions().catch(() => []),
      listProjectManagementTeamOptions().catch(() => []),
      listCustomerOptions().catch(() => []),
      projectId ? getProject(projectId) : Promise.resolve(null),
      !projectId && handoffId
        ? getProjectPoPrefillByHandoff(handoffId).catch(() => null)
        : !projectId && poId
          ? getProjectPoPrefill(poId).catch(() => null)
          : Promise.resolve(null),
    ]);
    const resolvedCustomerLabel =
      prefill?.customer_name?.trim() ||
      (prefill?.customer_id
        ? customers.find((c) => c.id === prefill.customer_id)?.label
        : undefined) ||
      "";

    const lookups: Lookups = {
      branches,
      employees: team,
      pmTeam: team,
      customers,
    };

    if (record) {
      const site = await getSiteInstallationByProject(projectId!).catch(() => null);
      const customerLabel =
        customers.find((c) => c.id === record.customer_id)?.label ?? "";

      setLinkedPoId(record.proc_order_id);
      let companyPoNumber = "";
      let customerPoNumber = "";
      if (record.proc_order_id) {
        try {
          const order = await getPurchaseOrder(record.proc_order_id);
          companyPoNumber = order.company_po_number || order.document_number || "";
          customerPoNumber = (order.customer_po_number || "").trim();
          if (!customerPoNumber) {
            const handoff = await getProjectPoHandoff(record.proc_order_id).catch(() => null);
            customerPoNumber = (handoff?.customer_po_number || "").trim();
          }
        } catch {
          companyPoNumber = "";
          customerPoNumber = "";
        }
      }

      const values: FormValues = {
        project_code: record.project_code,
        program_code: record.program_code ?? "",
        project_name: record.project_name,
        status: record.status,
        branch_id: record.branch_id,
        circle: site?.circle ?? "",
        company_po_number: companyPoNumber,
        customer_po_number: customerPoNumber,
        customer_id: record.customer_id ?? "",
        customer_label: customerLabel,
        delivery_type: site?.delivery_type || "server_os_rack",
        // Prefill from SCM Installation → Projects share (rack/server qty + server type).
        rack_qty:
          digitsOnly(site?.rack_qty) ||
          digitsOnly(valueFromRemarks(site?.remarks, "Rack quantity")),
        server_qty:
          digitsOnly(site?.server_qty) ||
          digitsOnly(valueFromRemarks(site?.remarks, "Server quantity")),
        server_type:
          site?.application?.trim() ||
          valueFromRemarks(site?.remarks, "Server type") ||
          "",
        site_name: site?.site_name ?? "",
        project_manager_employee_id: record.project_manager_employee_id
          ? String(record.project_manager_employee_id)
          : "",
        rfai_request_done: site?.rfai_request_done ? "true" : "false",
        rfai_number: site?.rfai_number ?? "",
      };
      return { values, lookups };
    }

    setLinkedPoId(poId);

    // Create-from-PO / seed handoff: pull title/qty/type from share metadata + optional SCM.
    let scmInstall: ReturnType<typeof resolveScmInstallationPrefillForOrder> = null;
    let ovfProjectTitle = "";
    let ovfOemName = "";
    let receivedQtyDigits = "";
    let orderCustomerPo = "";

    try {
      scmInstall = poId ? resolveScmInstallationPrefillForOrder(poId) : null;
    } catch {
      scmInstall = null;
    }

    if (poId) {
      try {
        const [order, ovfPreview] = await Promise.all([
          getPurchaseOrder(poId).catch(() => null),
          prefill?.ovf_id
            ? getScmOvfPreview(String(prefill.ovf_id)).catch(() => null)
            : Promise.resolve(null),
        ]);
        ovfProjectTitle = (ovfPreview?.project_title || "").trim();
        ovfOemName = (ovfPreview?.oem_name || "").trim();
        orderCustomerPo = (order?.customer_po_number || "").trim();
        if (!orderCustomerPo && ovfPreview?.po_number) {
          orderCustomerPo = String(ovfPreview.po_number).trim();
        }

        const fromOrder = (order?.lines || []).reduce((sum, ln) => {
          const qty = Number(ln.quantity_received) || 0;
          return sum + (Number.isFinite(qty) ? Math.max(0, qty) : 0);
        }, 0);
        if (fromOrder > 0) {
          receivedQtyDigits = digitsOnly(fromOrder);
        } else {
          const challans = listDeliveryChallansByOrderId(poId);
          const fromChallan = challans.reduce((sum, challan) => {
            try {
              return sum + challanDeliveredQuantity(challan);
            } catch {
              return sum;
            }
          }, 0);
          if (fromChallan > 0) receivedQtyDigits = digitsOnly(fromChallan);
        }
      } catch {
        // Prefill enrichment is best-effort - base PO prefill still loads.
      }
    }

    const handoff = handoffId
      ? await getProjectPoHandoffById(handoffId).catch(() => null)
      : poId
        ? await getProjectPoHandoff(poId).catch(() => null)
        : null;

    // Prefer Excel Project Name (Program - Site); fall back to cloud / OVF title.
    const programCode =
      prefill?.program_code?.trim() ||
      handoff?.program_code?.trim() ||
      "";
    const projectTitle =
      prefill?.project_title?.trim() ||
      handoff?.project_name?.trim() ||
      (programCode && (handoff?.site_name || prefill?.site_name)
        ? `${programCode} - ${(handoff?.site_name || prefill?.site_name || "").trim()}`
        : "") ||
      handoff?.cloud_name?.trim() ||
      scmInstall?.projectName?.trim() ||
      ovfProjectTitle ||
      "";
    const rackQty =
      qtyPrefill(prefill?.rack_quantity) || qtyPrefill(scmInstall?.rackQuantity);
    const serverQty =
      qtyPrefill(prefill?.server_quantity) ||
      qtyPrefill(scmInstall?.serverQuantity) ||
      receivedQtyDigits;
    const rawServerType =
      prefill?.server_type?.trim() ||
      scmInstall?.serverType?.trim() ||
      ovfOemName ||
      "";
    const serverType =
      rawServerType && !["-", "n/a", "na", "service", "tbd"].includes(rawServerType.toLowerCase())
        ? rawServerType
        : "";

    const customerPoNumber =
      (prefill?.customer_po_number || "").trim() ||
      (handoff?.customer_po_number || "").trim() ||
      orderCustomerPo ||
      "";

    const handoffCircle = (handoff?.circle_name || "").trim();
    const circleFromHandoff =
      handoffCircle && handoffCircle.toLowerCase() !== "service" ? handoffCircle : "";
    // Circle = implementation city from CRM (lead.city / account city).
    const circle =
      prefill?.circle_name?.trim() ||
      circleFromHandoff ||
      scmInstall?.circleName?.trim() ||
      "";

    const handoffSite = (handoff?.site_name || "").trim();
    const siteFromHandoff =
      handoffSite &&
        handoffSite.toLowerCase() !== "tbd" &&
        handoffSite.toLowerCase() !== "customer site"
        ? handoffSite
        : "";

    return {
      values: {
        branch_id: prefill?.branch_id || branches[0]?.id || "",
        circle,
        company_po_number: prefill?.company_po_number?.trim() || "",
        customer_po_number: customerPoNumber,
        customer_id: prefill?.customer_id || "",
        customer_label: resolvedCustomerLabel || (handoff?.customer_name || "").trim() || "",
        delivery_type: "",
        program_code: programCode,
        project_name: projectTitle || handoff?.project_name?.trim() || "",
        rack_qty: qtyPrefill(handoff?.rack_quantity) || rackQty,
        server_qty: qtyPrefill(handoff?.server_quantity) || serverQty,
        server_type:
          (() => {
            const ht = (handoff?.server_type || "").trim();
            if (ht && !["-", "n/a", "na", "service", "tbd"].includes(ht.toLowerCase())) {
              return ht;
            }
            return serverType;
          })(),
        site_name:
          prefill?.site_name?.trim() ||
          siteFromHandoff ||
          scmInstall?.site?.trim() ||
          "",
        project_manager_employee_id: team[0]?.id ?? "",
        rfai_request_done: "false",
      },
      lookups,
    };
  }, [projectId, poId, handoffId]);

  const onSave = useCallback(
    async (v: FormValues) => {
      if (!isEdit) {
        const siteName = v.site_name.trim();
        const projectTitle = v.project_name.trim();
        const rfaiYes = v.rfai_request_done === "true";
        if ((poId || handoffId) && !projectTitle) {
          throw new Error("Project title is missing from CRM — update the lead/opportunity first.");
        }
        if ((poId || handoffId) && !siteName) {
          throw new Error("Site address is missing from CRM — update the customer account address first.");
        }
        if (!v.delivery_type.trim()) {
          throw new Error("Select a Delivery Type before creating the project.");
        }
        const saved = await createProject({
          branch_id: v.branch_id,
          program_code: orNull(v.program_code),
          project_name: projectTitle || undefined,
          customer_id: orNull(v.customer_id),
          project_manager_employee_id: v.project_manager_employee_id || undefined,
          proc_order_id: poId || undefined,
          po_queue_handoff_id: !poId && handoffId ? handoffId : undefined,
          site_installation: {
            delivery_type: v.delivery_type,
            site_name: orNull(siteName),
            circle: orNull(v.circle),
            cloud_name:
              fromCloudQueue && /^CK\d/i.test(v.project_name || "")
                ? orNull(v.project_name)
                : undefined,
            application: orNull(v.server_type),
            server_qty: intOrNull(v.server_qty),
            rack_qty: intOrNull(v.rack_qty),
            rfai_request_done: rfaiYes,
            rfai_number: rfaiYes ? orNull(v.rfai_number) : null,
          },
        });
        // Intake was captured on create - move to Survey so admin assigns Survey from Project Tracking.
        if (siteName) {
          try {
            await advanceSiteInstallation(saved.id, "complete_intake");
          } catch {
            // Stay on intake if gates fail; admin can still assign Survey from tracking.
          }
        }
        return `/projects/projects/${saved.id}`;
      }

      const rfaiYes = v.rfai_request_done === "true";
      const siteName = v.site_name.trim();
      const projectPayload: ProjectFormInput = {
        program_code: orNull(v.program_code),
        project_name: v.project_name.trim() || siteName || "Site Installation Request",
        customer_id: orNull(v.customer_id),
        project_manager_employee_id: v.project_manager_employee_id,
        status: v.status || "draft",
      };

      await Promise.all([
        updateProject(projectId!, projectPayload),
        updateSiteInstallationByProject(projectId!, {
          delivery_type: v.delivery_type || "server_os_rack",
          site_name: orNull(siteName),
          rfai_request_done: rfaiYes,
          rfai_number: rfaiYes ? orNull(v.rfai_number) : null,
          circle: orNull(v.circle),
          application: orNull(v.server_type),
          server_qty: intOrNull(v.server_qty),
          rack_qty: intOrNull(v.rack_qty),
        }),
      ]);

      return `/projects/projects/${projectId}`;
    },
    [isEdit, projectId, poId, handoffId],
  );

  const sections = useMemo<FormSection[]>(() => {
    const showPoReadonlyIntake = Boolean(poId) || Boolean(handoffId) || Boolean(linkedPoId);

    const intakeFields: FormSection["fields"] = [
      ...(isEdit
        ? [
          {
            name: "project_code",
            label: "Document No",
            type: "readonly" as const,
          },
        ]
        : []),
      {
        name: "program_code",
        label: "Project Code",
        type: "text" as const,
        required: false,
        placeholder: "H-Cloud / uDNS / DRA",
      },
      {
        name: "project_name",
        label: "Project Name",
        type: showPoReadonlyIntake ? ("readonly" as const) : ("text" as const),
        required: !showPoReadonlyIntake,
        placeholder: "e.g. H-Cloud - Manesar",
      },
      {
        name: "circle",
        label: "Circle",
        type: showPoReadonlyIntake ? ("readonly" as const) : ("text" as const),
        placeholder: "Implementation city…",
      },
      {
        name: "delivery_type",
        label: "Delivery Type",
        type: "select",
        required: true,
        options: SITE_DELIVERY_TYPES,
        placeholder: "Select…",
      },
      {
        name: "rack_qty",
        label: "Rack Quantity",
        type: "text" as const,
        placeholder: "0",
      },
      {
        name: "server_qty",
        label: "Server Quantity",
        type: "text" as const,
        placeholder: "0",
      },
      {
        name: "server_type",
        label: "Type",
        type: "text" as const,
        placeholder: "Server / hardware type",
      },
      ...(showPoReadonlyIntake
        ? [
          {
            name: "customer_po_number",
            label: "Customer PO Number",
            type: "readonly" as const,
          },
          {
            name: "customer_label",
            label: "Customer",
            type: "readonly" as const,
          },
          {
            name: "site_name",
            label: "Site Name",
            type: "readonly" as const,
            full: true as const,
          },
        ]
        : [
          {
            name: "customer_id",
            label: "Customer",
            type: "select" as const,
            required: true,
            optionsKey: "customers" as const,
            placeholder: "Select customer…",
            creatable: "customer" as const,
            createNewLabel: "New Customer…",
          },
          {
            name: "site_name",
            label: "Site Name",
            type: "textarea" as const,
            required: true,
            full: true as const,
            placeholder: "Site name / site list entry…",
          },
        ]),
      {
        name: "project_manager_employee_id",
        label: "Project Manager",
        type: "select",
        required: true,
        optionsKey: "pmTeam",
        placeholder: "Select project manager…",
      },
      {
        name: "rfai_request_done",
        label: "RFAI Request",
        type: "yesno",
        required: true,
        clearFieldsOnChange: ["rfai_number"],
      },
      {
        name: "rfai_number",
        label: "RFAI Number",
        type: "text",
        required: true,
        placeholder: "RFAI reference number…",
        visibleWhen: (vals) => vals.rfai_request_done === "true",
      },
    ];

    const poIntakeSubtitle =
      "Step 1 - Title, circle (city), customer, site, and customer PO come from CRM. Projects picks Delivery Type; SCM/Projects can fill rack/server qty.";

    return [
      {
        title: "Intake / Site request",
        subtitle: showPoReadonlyIntake
          ? poIntakeSubtitle
          : isEdit
            ? "Step 1 - Customer → Site → Project Manager → RFAI."
            : "Step 1 - Customer → Site → Project Manager → RFAI. Project title / rack / server fields prefill from SCM Installation when available.",
        icon: MapPin,
        fields: intakeFields,
      },
    ];
  }, [isEdit, poId, handoffId, fromCloudQueue, linkedPoId]);

  return (
    <ProjectsRecordForm
      title={isEdit ? "Edit Project" : "New Project"}
      description={
        isEdit
          ? linkedPoId || poId
            ? "Step 1 - Intake / Site request prefilled from the SCM purchase order."
            : "Step 1 - Intake / Site request. Schedule is managed from the project timeline."
          : poId
            ? "Step 1 - Intake / Site request prefilled from the SCM purchase order. After create you continue to Assign Survey owner."
            : "Step 1 - Intake / Site request. After create you continue to Assign Survey owner."
      }
      backHref={poId || handoffId ? "/projects/po-queue" : "/projects/projects"}
      backLabel={poId || handoffId ? "Back to PO queue" : "Back to projects"}
      submitLabel={isEdit ? "Save changes" : "Create project"}
      sections={sections}
      emptyValues={isEdit ? EMPTY_EDIT : EMPTY_CREATE}
      load={load}
      onSave={onSave}
    />
  );
}
