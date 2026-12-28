/** Platform My Jobs types — aligned with web platform-my-jobs-service. */

export type PlatformMyJobOpenMode = "link" | "invoice_generation_dialog";

export type PlatformMyJobActionKind =
  | "crm_approve"
  | "crm_complex"
  | "crm_attach"
  | "crm_provide_freight"
  | "proc_accept_po"
  | "proc_issue_po"
  | "proc_hold"
  | "proc_freight"
  | "proc_invoice"
  | "hr_act"
  | "link";

export type PlatformMyJobRow = {
  id: string;
  title: string;
  reference: string;
  detail: string;
  status: string;
  href: string;
  openMode?: PlatformMyJobOpenMode;
  invoiceTaskId?: string;
  orderId?: string;
  ovfId?: string;
  receiptBatchId?: string;
  showPoDownload?: boolean;
  showQuoteDownload?: boolean;
  quoteId?: string;
  actionKind?: PlatformMyJobActionKind;
  crmTaskId?: string;
  crmAction?: string | null;
  approveLabel?: string;
  remarks?: string | null;
  subEntityId?: string | null;
  groupKey?: string;
  groupLabel?: string;
  groupHint?: string;
  /** HR inbox fields for in-app approve/reject. */
  hrCategory?: string;
  hrSourceId?: string;
  hrApiPath?: string;
  hrAvailableActions?: string[];
  formPath?: string;
};

export type PlatformMyJobModuleSection = {
  moduleKey: string;
  moduleTitle: string;
  moduleHref: string;
  jobs: PlatformMyJobRow[];
  error?: string;
};

export type ApprovalTask = {
  id: string;
  task_code: string;
  title: string;
  entity_type: string;
  entity_id: string;
  team_role: string;
  assigned_role: string | null;
  assigned_user_id: string | null;
  status: string;
  requested_by: string | null;
  remarks: string | null;
  decision_remark: string | null;
  decided_at: string | null;
  decided_by: string | null;
  priority: string;
  due_at: string | null;
  notification_sent: boolean;
  action: string | null;
  sub_entity_id?: string | null;
  company_id: string;
  branch_id: string;
  response_due_at?: string | null;
  responded_at?: string | null;
  response?: "can_submit" | "cannot_submit" | null;
  response_reason?: string | null;
  escalated_at?: string | null;
  escalation_level?: number;
  created_at?: string | null;
};

export type AttachmentUploadItem = {
  file_name: string;
  content_base64: string;
  content_type: string;
};

export type DecideMyJobExtras = {
  freight?: number;
  freight_medium?: string;
  freight_weight_kg?: number;
  freight_insurance?: boolean;
  supporting_items?: Array<{
    line_id?: string;
    product_name: string;
    qty: number;
    unit_price: number;
    distributor_name?: string | null;
    description?: string | null;
  }>;
  service_plan?: {
    rate_contract_id: string;
    projected_visits: number;
    consumables_amount?: number;
    description?: string | null;
  };
  file_name?: string;
  content_base64?: string;
  content_type?: string;
  files?: AttachmentUploadItem[];
};

export type ProjectMyJob = {
  site_installation_id: string;
  project_id: string;
  project_name: string;
  document_number: string;
  site_name: string | null;
  assigned_stage: string;
  workflow_stage: string;
  stage_label: string;
  delivery_type: string;
  form_path: string;
  work_status: string;
  can_open_form?: boolean;
  created_at?: string | null;
};

export type HrEssInboxItem = {
  id: string;
  source_id: string;
  category: string;
  status: string;
  title: string;
  employee_id: string;
  employee_name: string;
  document_number: string | null;
  occurred_at: string;
  detail: string;
  pending: boolean;
  available_actions: string[];
  api_path: string;
};

export type ScmFinalizeApproval = {
  id: string;
  kind: "finalize";
  order_id: string;
  document_number: string;
  company_po_number: string | null;
  customer_name: string | null;
  vendor_id: string;
  vendor_name: string | null;
  ovf_id: string | null;
  ovf_no: string | null;
  status: "pending" | "accepted" | "rejected";
  requested_at: string | null;
  decided_at: string | null;
  order_status: string;
  workflow_status: string | null;
  scm_approval_stage?: "accept_po" | "management" | null;
  stage_label?: string | null;
  requested_by_id?: string | null;
  requested_by_name?: string | null;
};

export type ScmHoldApproval = {
  id: string;
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  owner_name: string | null;
  status: "pending" | "accepted" | "rejected";
  remark: string | null;
  requested_at: string | null;
  requested_by_name: string | null;
};

export type ScmChargeApproval = {
  id: string;
  ovf_id: string;
  ovf_no: string;
  customer_name: string | null;
  owner_name: string | null;
  status: "pending" | "accepted" | "rejected" | "notified";
  freight: number;
  finance_cost_pct: number;
  requested_at: string | null;
  requested_by_name: string | null;
};

export type ProcApprovalCapabilities = {
  is_module_admin: boolean;
  steps: string[];
  can_decide_approvals: boolean;
};

export type ProcInvoiceGenerationTask = {
  id: string;
  task_code: string;
  title: string;
  status: string;
  order_header_id: string;
  receipt_batch_id: string;
  grn_number: string;
  purchase_order_number: string;
  vendor_name: string;
  customer_name?: string | null;
  items_summary?: string | null;
  document_splits?: Array<{ invoice_number?: string | null }>;
};
