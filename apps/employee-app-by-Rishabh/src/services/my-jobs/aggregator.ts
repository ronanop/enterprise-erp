import { ApiClientError } from "@/services/api-client";
import { listMyJobs, myJobEntityHref } from "./crm-api";
import { loadHrEssInbox } from "./hr-api";
import {
  getProcApprovalCapabilities,
  listMyInvoiceGenerationTasks,
  listScmChargeApprovals,
  listScmFinalizeApprovals,
  listScmHoldApprovals,
} from "./procurement-api";
import { listProjectMyJobs } from "./projects-api";
import type {
  ApprovalTask,
  PlatformMyJobModuleSection,
  PlatformMyJobRow,
  ProcApprovalCapabilities,
  ProcInvoiceGenerationTask,
  ProjectMyJob,
  ScmChargeApproval,
  ScmFinalizeApproval,
  ScmHoldApproval,
} from "./types";

const MODULE_ORDER = ["crm", "projects", "hr", "procurement"] as const;

const MODULE_META: Record<
  (typeof MODULE_ORDER)[number],
  { title: string; href: string }
> = {
  crm: { title: "CRM", href: "/crm/my-jobs" },
  projects: { title: "Projects", href: "/projects/my-jobs" },
  hr: { title: "HR", href: "/hr/ess-inbox" },
  procurement: { title: "Procurement", href: "/procurement/my-jobs" },
};

const CRM_COMPLEX_ACTIONS = new Set([
  "provide_supporting_items",
  "price_supporting_items",
  "provide_service_visits",
]);

export const CRM_ATTACH_ACTIONS = new Set([
  "provide_boq_attachment",
  "provide_sow_attachment",
]);

const FREIGHT_PROVIDE_ACTION = "provide_freight";

function crmApproveLabel(action: string | null | undefined): string {
  if (action === FREIGHT_PROVIDE_ACTION) return "Submit freight";
  if (action === "provide_supporting_items") return "Submit items";
  if (action === "price_supporting_items") return "Submit prices";
  if (action === "provide_service_visits") return "Submit plan";
  if (action === "provide_boq_attachment") return "Attach BOQ";
  if (action === "provide_sow_attachment") return "Attach SOW";
  return "Approve";
}

function briefField(brief: string, label: string): string {
  const line = brief
    .split("\n")
    .find((row) => row.toLowerCase().startsWith(`${label.toLowerCase()}:`));
  return line ? line.slice(label.length + 1).trim() : "";
}

function assignedToMe(
  tasks: ApprovalTask[],
  currentUserId: string | null | undefined,
): ApprovalTask[] {
  const me = (currentUserId || "").trim().toLowerCase();
  if (!me) return tasks;
  const mine = tasks.filter(
    (task) => (task.assigned_user_id || "").trim().toLowerCase() === me,
  );
  if (mine.length === 0 && tasks.some((task) => Boolean(task.assigned_user_id))) {
    return tasks.filter((task) => Boolean(task.assigned_user_id));
  }
  return mine;
}

function ovfFreightRequestRows(tasks: ApprovalTask[]): PlatformMyJobRow[] {
  return tasks
    .filter((task) => (task.action || "") === FREIGHT_PROVIDE_ACTION)
    .map((task) => {
      const brief = (task.remarks || "").trim();
      const perPo = Boolean(task.sub_entity_id);
      const customer = briefField(brief, "Customer");
      const poLine = briefField(brief, "Customer PO");
      const shipTo = briefField(brief, "Ship to");
      const items = briefField(brief, "Items");
      const itemCount =
        items && items.toLowerCase() !== "no customer lines"
          ? items.split(",").map((part) => part.trim()).filter(Boolean).length
          : 0;
      const ovfNo = /·\s*([^·]+?)\s*·\s*PO\b/.exec(task.title || "")?.[1] ?? "";
      const detail = [
        customer && `Customer ${customer}`,
        poLine && `PO ${poLine}`,
        shipTo && `Deliver to ${shipTo}`,
        itemCount > 0
          ? `${itemCount} line item${itemCount === 1 ? "" : "s"}`
          : items
            ? "No line items"
            : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        id: `proc-ovf-freight-${task.id}`,
        title: task.title || "Provide freight charges",
        reference: task.task_code,
        detail:
          detail ||
          brief.slice(0, 160) ||
          [task.entity_type, task.team_role].filter(Boolean).join(" · ") ||
          "Freight request from CRM OVF",
        remarks: task.remarks,
        status: task.status,
        href: "/procurement/my-jobs",
        ovfId: task.entity_type === "ovf" ? task.entity_id : undefined,
        subEntityId: task.sub_entity_id ?? null,
        actionKind: "crm_provide_freight" as const,
        crmTaskId: task.id,
        crmAction: FREIGHT_PROVIDE_ACTION,
        approveLabel: "Submit freight",
        ...(perPo
          ? {
              groupKey: `ovf-freight-${task.entity_id}`,
              groupLabel:
                [ovfNo, customer].filter(Boolean).join(" · ") || "OVF freight",
              groupHint:
                "Freight per customer PO / ship-to — open for line items & delivery address",
            }
          : {}),
      };
    });
}

function crmRows(tasks: ApprovalTask[]): PlatformMyJobRow[] {
  return tasks
    .filter((task) => (task.action || "") !== FREIGHT_PROVIDE_ACTION)
    .map((task) => {
      const action = task.action || null;
      const complex = Boolean(action && CRM_COMPLEX_ACTIONS.has(action));
      const attach = Boolean(action && CRM_ATTACH_ACTIONS.has(action));
      const base = myJobEntityHref(task.entity_type, task.entity_id);
      const href =
        base === "/crm/my-jobs" || base === "/crm/job-workspace"
          ? base
          : `${base}${base.includes("?") ? "&" : "?"}from=my-jobs`;
      return {
        id: `crm-${task.id}`,
        title: task.title || task.task_code,
        reference: task.task_code,
        detail:
          [task.entity_type, task.team_role].filter(Boolean).join(" · ") ||
          "Approval",
        status: task.status,
        href: complex ? "/crm/job-workspace" : href,
        remarks: task.remarks,
        actionKind: attach
          ? ("crm_attach" as const)
          : complex
            ? ("crm_complex" as const)
            : ("crm_approve" as const),
        crmTaskId: task.id,
        crmAction: action,
        approveLabel: crmApproveLabel(action),
        showQuoteDownload: task.entity_type === "quote",
        quoteId: task.entity_type === "quote" ? task.entity_id : undefined,
      };
    });
}

function projectRows(jobs: ProjectMyJob[]): PlatformMyJobRow[] {
  return jobs.map((job) => ({
    id: `prj-${job.site_installation_id}-${job.assigned_stage}`,
    title: job.stage_label || job.assigned_stage,
    reference: job.document_number || job.project_name,
    detail: [job.project_name, job.site_name].filter(Boolean).join(" · "),
    status: job.work_status || "open",
    href: job.form_path?.startsWith("/")
      ? job.form_path
      : `/projects/projects/${job.project_id}`,
    formPath: job.form_path,
    actionKind: "link" as const,
    approveLabel: "Open form",
  }));
}

function finalizeApprovalRows(
  rows: ScmFinalizeApproval[],
  caps: ProcApprovalCapabilities,
): PlatformMyJobRow[] {
  const steps = new Set(caps.steps || []);
  const isAdmin = Boolean(caps.is_module_admin);
  return rows
    .filter((row) => {
      if ((row.status || "").toLowerCase() !== "pending") return false;
      if (isAdmin) return true;
      const stage = row.scm_approval_stage || "accept_po";
      const stepKey = stage === "management" ? "management_po" : "accept_po";
      return steps.has(stepKey);
    })
    .map((row) => {
      const stage = row.scm_approval_stage || "accept_po";
      const isManagement = stage === "management";
      const stageLabel =
        row.stage_label ||
        (isManagement ? "Management PO approval" : "Accept PO");
      const poLabel =
        row.company_po_number || row.document_number || row.order_id;
      return {
        id: `proc-po-${row.order_id}-${stage}`,
        title: stageLabel,
        reference: poLabel,
        detail:
          [row.customer_name, row.vendor_name, row.requested_by_name]
            .filter(Boolean)
            .join(" · ") || "PO approval",
        status: row.status,
        href: `/procurement/orders/${row.order_id}`,
        orderId: row.order_id,
        showPoDownload: true,
        actionKind: isManagement
          ? ("proc_issue_po" as const)
          : ("proc_accept_po" as const),
        approveLabel: isManagement ? "Issue PO" : "Accept PO",
      };
    });
}

function holdApprovalRows(
  rows: ScmHoldApproval[],
  steps: Set<string>,
): PlatformMyJobRow[] {
  if (!steps.has("hold_decision")) return [];
  return rows
    .filter((row) => (row.status || "").toLowerCase() === "pending")
    .map((row) => ({
      id: `proc-hold-${row.ovf_id}`,
      title: "Hold approve / reject",
      reference: row.ovf_no,
      detail:
        [row.customer_name, row.requested_by_name, row.remark]
          .filter(Boolean)
          .join(" · ") || "OVF hold request",
      status: row.status,
      href: `/procurement/scm/ovf/${row.ovf_id}`,
      ovfId: row.ovf_id,
      actionKind: "proc_hold" as const,
      approveLabel: "Approve hold",
    }));
}

function freightApprovalRows(
  rows: ScmChargeApproval[],
  steps: Set<string>,
): PlatformMyJobRow[] {
  if (!steps.has("freight_finance")) return [];
  return rows
    .filter((row) => (row.status || "").toLowerCase() === "pending")
    .map((row) => ({
      id: `proc-freight-${row.ovf_id}`,
      title: "Freight & finance",
      reference: row.ovf_no,
      detail:
        [
          row.customer_name,
          `Freight ₹${Number(row.freight) || 0}`,
          `Finance ${Number(row.finance_cost_pct) || 0}%`,
        ]
          .filter(Boolean)
          .join(" · ") || "Freight and finance request",
      status: row.status,
      href: `/procurement/scm/ovf/${row.ovf_id}`,
      ovfId: row.ovf_id,
      actionKind: "proc_freight" as const,
      approveLabel: "Approve charges",
    }));
}

function invoiceGenerationRows(
  tasks: ProcInvoiceGenerationTask[],
): PlatformMyJobRow[] {
  return tasks
    .filter((task) => (task.status || "").toLowerCase() === "pending")
    .map((task) => ({
      id: `proc-inv-${task.id}`,
      title: task.title || "Invoice generation",
      reference: task.task_code || task.purchase_order_number || task.grn_number,
      detail:
        [
          task.customer_name,
          task.vendor_name,
          task.items_summary,
          (task.document_splits || [])[0]?.invoice_number
            ? `Vendor invoice ${(task.document_splits || [])[0]?.invoice_number}`
            : "",
        ]
          .filter(Boolean)
          .join(" · ") || "Accounts invoice",
      status: task.status,
      href: "/procurement/my-jobs",
      openMode: "invoice_generation_dialog" as const,
      invoiceTaskId: task.id,
      orderId: task.order_header_id,
      receiptBatchId: task.receipt_batch_id,
      showPoDownload: true,
      actionKind: "proc_invoice" as const,
      approveLabel: "Generate invoice",
    }));
}

async function procurementRows(
  currentUserId?: string | null,
): Promise<PlatformMyJobRow[]> {
  const [finalizeRows, holdRows, chargeRows, invoiceTasks, crmMine, caps] =
    await Promise.all([
      listScmFinalizeApprovals().catch(() => [] as ScmFinalizeApproval[]),
      listScmHoldApprovals().catch(() => [] as ScmHoldApproval[]),
      listScmChargeApprovals().catch(() => [] as ScmChargeApproval[]),
      listMyInvoiceGenerationTasks("pending").catch(
        () => [] as ProcInvoiceGenerationTask[],
      ),
      listMyJobs({ mine: true, status: "pending" }).catch(
        () => [] as ApprovalTask[],
      ),
      getProcApprovalCapabilities().catch(() => ({
        is_module_admin: false,
        steps: [] as string[],
        can_decide_approvals: false,
      })),
    ]);
  const steps = new Set(caps.steps || []);
  return [
    ...ovfFreightRequestRows(assignedToMe(crmMine, currentUserId)),
    ...finalizeApprovalRows(finalizeRows, caps),
    ...holdApprovalRows(holdRows, steps),
    ...freightApprovalRows(chargeRows, steps),
    ...invoiceGenerationRows(invoiceTasks),
  ];
}

export async function loadPlatformMyJobs(input?: {
  isErpAdmin?: boolean;
  adminModuleKeys?: string[];
  currentUserId?: string | null;
}): Promise<PlatformMyJobModuleSection[]> {
  const sections: PlatformMyJobModuleSection[] = [];
  const currentUserId = input?.currentUserId ?? null;
  const crmAdminInbox = Boolean(
    input?.isErpAdmin || (input?.adminModuleKeys ?? []).includes("crm"),
  );

  const loaders: Array<{
    key: (typeof MODULE_ORDER)[number];
    run: () => Promise<PlatformMyJobRow[]>;
  }> = [
    {
      key: "crm",
      run: async () => {
        const mineTasks = await listMyJobs({ mine: true, status: "pending" });
        const mineVisible = assignedToMe(mineTasks, currentUserId);
        if (!crmAdminInbox) return crmRows(mineVisible);
        try {
          const allTasks = await listMyJobs({ mine: false, status: "pending" });
          if (allTasks.length > 0) return crmRows(allTasks);
        } catch (err) {
          if (
            !(
              err instanceof ApiClientError &&
              (err.status === 401 || err.status === 403)
            )
          ) {
            throw err;
          }
        }
        return crmRows(mineVisible);
      },
    },
    {
      key: "projects",
      run: async () => projectRows(await listProjectMyJobs()),
    },
    {
      key: "hr",
      run: async () => {
        const items = await loadHrEssInbox({ includeCompoff: true });
        return items
          .filter((item) => item.pending)
          .map((item) => ({
            id: `hr-${item.id}`,
            title: item.title,
            reference: item.document_number || item.category,
            detail: [item.employee_name, item.detail]
              .filter(Boolean)
              .join(" · "),
            status: item.status,
            // Match web: HR rows are Open → ESS team approvals (not CRM decide).
            href: "/approvals",
            actionKind: "link" as const,
            approveLabel: "Open",
            hrCategory: item.category,
            hrSourceId: item.source_id,
            hrApiPath: item.api_path,
            hrAvailableActions: item.available_actions,
          }));
      },
    },
    {
      key: "procurement",
      run: async () => procurementRows(currentUserId),
    },
  ];

  await Promise.all(
    loaders.map(async ({ key, run }) => {
      const meta = MODULE_META[key];
      try {
        const jobs = await run();
        if (jobs.length === 0) return;
        sections.push({
          moduleKey: key,
          moduleTitle: meta.title,
          moduleHref: meta.href,
          jobs,
        });
      } catch (err) {
        if (
          err instanceof ApiClientError &&
          (err.status === 401 || err.status === 403)
        ) {
          return;
        }
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : "Could not load jobs for this module";
        sections.push({
          moduleKey: key,
          moduleTitle: meta.title,
          moduleHref: meta.href,
          jobs: [],
          error: message,
        });
      }
    }),
  );

  const order = new Map(MODULE_ORDER.map((k, i) => [k, i]));
  sections.sort(
    (a, b) =>
      (order.get(a.moduleKey as (typeof MODULE_ORDER)[number]) ?? 99) -
      (order.get(b.moduleKey as (typeof MODULE_ORDER)[number]) ?? 99),
  );
  return sections;
}

export function totalPlatformMyJobCount(
  sections: PlatformMyJobModuleSection[],
): number {
  return sections.reduce((sum, s) => sum + s.jobs.length, 0);
}

export function findJobById(
  sections: PlatformMyJobModuleSection[],
  id: string,
): PlatformMyJobRow | null {
  for (const section of sections) {
    const hit = section.jobs.find((job) => job.id === id);
    if (hit) return hit;
  }
  return null;
}
