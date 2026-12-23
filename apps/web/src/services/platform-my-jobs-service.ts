/** Cross-module My Jobs aggregation for the platform Overview page. */

import { ApiClientError } from "@/services/api-client";
import { inboxItemHref, loadHrEssInbox } from "@/services/hr-ess-inbox-service";
import {
  listProjectMyJobs,
  type ProjectMyJob,
} from "@/services/projects-portal-service";
import {
  getProcApprovalCapabilities,
  listMyInvoiceGenerationTasks,
  listScmChargeApprovals,
  listScmFinalizeApprovals,
  listScmHoldApprovals,
  type ProcInvoiceGenerationTask,
  type ScmChargeApproval,
  type ScmFinalizeApproval,
  type ScmHoldApproval,
} from "@/services/procurement-service";
import {
  listMyJobs,
  myJobEntityHref,
  type ApprovalTask,
} from "@/services/sales-crm-service";

export type PlatformMyJobOpenMode = "link" | "invoice_generation_dialog";

/** In-page action capability for the platform My Jobs table. */
export type PlatformMyJobActionKind =
  | "crm_approve"
  | "crm_complex"
  /** BOQ / SOW attachment request — files are uploaded right here (no CRM module needed). */
  | "crm_attach"
  /** OVF freight request for SCM — completed from Procurement My Jobs (no CRM module needed). */
  | "crm_provide_freight"
  | "proc_accept_po"
  | "proc_issue_po"
  | "proc_hold"
  | "proc_freight"
  | "proc_invoice"
  | "link";

export type PlatformMyJobRow = {
  id: string;
  title: string;
  reference: string;
  detail: string;
  status: string;
  href: string;
  /** When set, Open uses an in-page dialog instead of navigating. */
  openMode?: PlatformMyJobOpenMode;
  invoiceTaskId?: string;
  orderId?: string;
  ovfId?: string;
  receiptBatchId?: string;
  /** Show Download PO for finalize / invoice jobs. */
  showPoDownload?: boolean;
  /** Download quote print PDF (CRM quote approvals). */
  showQuoteDownload?: boolean;
  /** Download OVF print PDF (CRM OVF approvals). */
  showOvfDownload?: boolean;
  vendorInvoiceNumber?: string;
  vendorInvoiceSplitId?: string;
  vendorInvoiceFileNames?: string[];
  quoteId?: string;
  /** Who raised the job (CRM). */
  requestedByName?: string | null;
  /** What the job is for (CRM purpose / entity). */
  purpose?: string | null;
  actionKind?: PlatformMyJobActionKind;
  /** CRM approval task id (without crm- prefix). */
  crmTaskId?: string;
  crmAction?: string | null;
  crmEntityType?: string | null;
  crmEntityId?: string | null;
  approveLabel?: string;
  /** Brief / notes from the requester (e.g. OVF freight request). */
  remarks?: string | null;
  /** OVF customer PO id when freight is priced per ship-to. */
  subEntityId?: string | null;
  /** Jobs sharing a key render under one group header (e.g. one OVF, many ship-tos). */
  groupKey?: string;
  groupLabel?: string;
  groupHint?: string;
};

export type PlatformMyJobModuleSection = {
  moduleKey: string;
  moduleTitle: string;
  moduleHref: string;
  jobs: PlatformMyJobRow[];
  error?: string;
};

const MODULE_ORDER = ["crm", "projects", "hr", "finance", "procurement"] as const;

const MODULE_META: Record<
  (typeof MODULE_ORDER)[number],
  { title: string; href: string }
> = {
  crm: { title: "CRM", href: "/crm/my-jobs" },
  projects: { title: "Projects", href: "/projects/my-jobs" },
  hr: { title: "HR", href: "/hr/ess-inbox" },
  finance: { title: "Finance", href: "/finance/my-jobs" },
  procurement: { title: "Procurement", href: "/procurement/my-jobs" },
};

const CRM_COMPLEX_ACTIONS = new Set([
  "provide_supporting_items",
  "price_supporting_items",
  "provide_service_visits",
]);

/** Attachment-request tasks: assignee uploads the file from platform My Jobs. */
export const CRM_ATTACH_ACTIONS = new Set(["provide_boq_attachment", "provide_sow_attachment"]);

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
  const line = brief.split("\n").find((row) => row.toLowerCase().startsWith(`${label.toLowerCase()}:`));
  return line ? line.slice(label.length + 1).trim() : "";
}

/** Platform inbox only shows jobs assigned to the signed-in user (not "sent by me"). */
function assignedToMe(tasks: ApprovalTask[], currentUserId: string | null | undefined): ApprovalTask[] {
  const me = (currentUserId || "").trim().toLowerCase();
  if (!me) return tasks;
  const mine = tasks.filter(
    (task) => (task.assigned_user_id || "").trim().toLowerCase() === me,
  );
  // mine=true API already scopes to assignee (+ sent-by-me). If the client user
  // id does not match assigned_user_id (stale session / id shape), do not wipe
  // the inbox — keep assignee-scoped rows from the API.
  if (mine.length === 0 && tasks.some((task) => Boolean(task.assigned_user_id))) {
    return tasks.filter((task) => Boolean(task.assigned_user_id));
  }
  return mine;
}

/** OVF freight requests belong in Procurement My Jobs (SCM), not CRM. */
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
        itemCount > 0 ? `${itemCount} line item${itemCount === 1 ? "" : "s"}` : items ? "No line items" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const purpose = (task.purpose || task.entity_label || "").trim();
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
        crmEntityType: task.entity_type,
        crmEntityId: task.entity_id,
        requestedByName: task.requested_by_name ?? null,
        purpose: purpose || null,
        showOvfDownload: task.entity_type === "ovf",
        approveLabel: "Submit freight",
        ...(perPo
          ? {
              groupKey: `ovf-freight-${task.entity_id}`,
              groupLabel: [ovfNo, customer].filter(Boolean).join(" · ") || "OVF freight",
              groupHint: "Freight per customer PO / ship-to — open for line items & delivery address",
            }
          : {}),
      };
    });
}

function crmJobDetail(task: ApprovalTask): string {
  const purpose = (task.purpose || task.entity_label || "").trim();
  if (purpose) return purpose;
  return (
    [task.action_label, task.entity_type, task.team_role].filter(Boolean).join(" · ") || "Approval"
  );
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
        detail: crmJobDetail(task),
        status: task.status,
        // Complex CRM actions (BOQ/SOW attach, …) need the CRM job workspace UI.
        href: complex ? "/crm/job-workspace" : href,
        actionKind: attach
          ? ("crm_attach" as const)
          : complex
            ? ("crm_complex" as const)
            : ("crm_approve" as const),
        crmTaskId: task.id,
        crmAction: action,
        crmEntityType: task.entity_type,
        crmEntityId: task.entity_id,
        requestedByName: task.requested_by_name ?? null,
        purpose: task.purpose ?? task.entity_label ?? null,
        approveLabel: crmApproveLabel(action),
        showQuoteDownload: task.entity_type === "quote",
        showOvfDownload: task.entity_type === "ovf",
        quoteId: task.entity_type === "quote" ? task.entity_id : undefined,
        ovfId: task.entity_type === "ovf" ? task.entity_id : undefined,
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
  }));
}

function finalizeApprovalRows(
  rows: ScmFinalizeApproval[],
  caps: { is_module_admin: boolean; steps: string[] },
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
        [row.customer_name, row.requested_by_name, row.remark].filter(Boolean).join(" · ") ||
        "OVF hold request",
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
    .map((task) => {
      const split = (task.document_splits || [])[0];
      const vendorInvoiceNumber = (split?.invoice_number || "").trim();
      const vendorInvoiceFileNames = (split?.invoice_file_names || []).filter(Boolean);
      return {
        id: `proc-inv-${task.id}`,
        title: task.title || "Invoice generation",
        reference: task.task_code || task.purchase_order_number || task.grn_number,
        detail:
          [
            task.customer_name,
            task.vendor_name,
            task.items_summary,
            vendorInvoiceNumber ? `Vendor invoice ${vendorInvoiceNumber}` : "",
          ]
            .filter(Boolean)
            .join(" · ") || "Accounts invoice",
        status: task.status,
        href: "/finance/my-jobs",
        openMode: "invoice_generation_dialog" as const,
        invoiceTaskId: task.id,
        orderId: task.order_header_id,
        ovfId: task.ovf_id || undefined,
        receiptBatchId: task.receipt_batch_id,
        showPoDownload: true,
        showOvfDownload: Boolean(task.ovf_id),
        vendorInvoiceNumber: vendorInvoiceNumber || undefined,
        vendorInvoiceSplitId: split?.id,
        vendorInvoiceFileNames,
        actionKind: "proc_invoice" as const,
        approveLabel: "Generate invoice",
      };
    });
}

async function financeInvoiceRows(): Promise<PlatformMyJobRow[]> {
  const invoiceTasks = await listMyInvoiceGenerationTasks("pending").catch(
    () => [] as ProcInvoiceGenerationTask[],
  );
  return invoiceGenerationRows(invoiceTasks);
}

async function procurementRows(currentUserId?: string | null): Promise<PlatformMyJobRow[]> {
  const [finalizeRows, holdRows, chargeRows, crmMine, caps] =
    await Promise.all([
      listScmFinalizeApprovals().catch(() => [] as ScmFinalizeApproval[]),
      listScmHoldApprovals().catch(() => [] as ScmHoldApproval[]),
      listScmChargeApprovals().catch(() => [] as ScmChargeApproval[]),
      // SCM freight requests are CRM tasks but owned by Procurement assignees.
      listMyJobs({ mine: true, status: "pending" }).catch(() => [] as ApprovalTask[]),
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
  ];
}

/**
 * Load pending jobs across modules.
 * Always attempts every source; APIs enforce access (401/403 → omit section).
 * That way Procurement users still see CRM / Projects jobs they are assigned to
 * without switching module shells.
 */
export async function loadPlatformMyJobs(input?: {
  moduleKeys?: string[];
  adminModuleKeys?: string[];
  isErpAdmin?: boolean;
  /** When set, CRM/OVF freight rows are limited to tasks assigned to this user. */
  currentUserId?: string | null;
}): Promise<PlatformMyJobModuleSection[]> {
  const sections: PlatformMyJobModuleSection[] = [];
  const currentUserId = input?.currentUserId ?? null;
  /** ERP / CRM admins get the full tenant CRM inbox (legal, finance, …), not only their own assignments. */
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
          // Always load the assignee inbox first. Cross-module assignees (and
          // CRM members without crm.my_jobs:read) can list mine=true; mine=false
          // used to 403 and the platform page swallowed it → "No jobs assigned"
          // even when email proved a task existed.
          const mineTasks = await listMyJobs({ mine: true, status: "pending" });
          const mineVisible = assignedToMe(mineTasks, currentUserId);

          if (!crmAdminInbox) {
            return crmRows(mineVisible);
          }

          try {
            const allTasks = await listMyJobs({ mine: false, status: "pending" });
            // Prefer tenant inbox when admin access works; fall back to mine.
            if (allTasks.length > 0) return crmRows(allTasks);
          } catch (err) {
            if (!(err instanceof ApiClientError && (err.status === 401 || err.status === 403))) {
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
              detail: [item.employee_name, item.detail].filter(Boolean).join(" · "),
              status: item.status,
              href: inboxItemHref(item),
            }));
        },
      },
      {
        key: "finance",
        run: async () => financeInvoiceRows(),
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
        // No module access / missing permission — omit silently.
        if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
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
    (a, b) => (order.get(a.moduleKey as (typeof MODULE_ORDER)[number]) ?? 99) -
      (order.get(b.moduleKey as (typeof MODULE_ORDER)[number]) ?? 99),
  );
  return sections;
}

export function totalPlatformMyJobCount(
  sections: PlatformMyJobModuleSection[],
): number {
  return sections.reduce((sum, s) => sum + s.jobs.length, 0);
}
