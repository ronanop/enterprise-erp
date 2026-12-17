import { apiClient } from "@/services/api-client";
import type {
  ProcApprovalCapabilities,
  ProcInvoiceGenerationTask,
  ScmChargeApproval,
  ScmFinalizeApproval,
  ScmHoldApproval,
} from "./types";

const SCM_API = "/procurement/scm";

function unwrapData<T>(res: { data?: T | null }): T {
  if (res.data == null) throw new Error("Empty API response");
  return res.data;
}

export async function listScmFinalizeApprovals(): Promise<ScmFinalizeApproval[]> {
  const res = await apiClient<ScmFinalizeApproval[]>(`${SCM_API}/finalize-approvals`);
  return Array.isArray(res.data) ? res.data : [];
}

export async function listScmHoldApprovals(): Promise<ScmHoldApproval[]> {
  const res = await apiClient<ScmHoldApproval[]>(`${SCM_API}/hold-approvals`);
  return Array.isArray(res.data) ? res.data : [];
}

export async function listScmChargeApprovals(): Promise<ScmChargeApproval[]> {
  const res = await apiClient<ScmChargeApproval[]>(`${SCM_API}/charge-approvals`);
  return Array.isArray(res.data) ? res.data : [];
}

export async function getProcApprovalCapabilities(): Promise<ProcApprovalCapabilities> {
  const res = await apiClient<ProcApprovalCapabilities>(
    `${SCM_API}/approval-capabilities`,
  );
  return (
    res.data ?? {
      is_module_admin: false,
      steps: [],
      can_decide_approvals: false,
    }
  );
}

export async function listMyInvoiceGenerationTasks(
  status: string | null = "pending",
): Promise<ProcInvoiceGenerationTask[]> {
  const qs =
    status === null || status === ""
      ? ""
      : `?status=${encodeURIComponent(status)}`;
  const res = await apiClient<ProcInvoiceGenerationTask[]>(
    `${SCM_API}/invoice-generation-tasks/mine${qs}`,
  );
  return Array.isArray(res.data) ? res.data : [];
}

export async function acceptScmPoApproval(orderId: string): Promise<void> {
  await apiClient(`${SCM_API}/orders/${orderId}/accept-po-approval`, {
    method: "POST",
    body: {},
  });
}

export async function rejectScmFinalizeApproval(orderId: string): Promise<void> {
  await apiClient(`${SCM_API}/orders/${orderId}/reject-finalize-approval`, {
    method: "POST",
    body: {},
  });
}

export async function finalizeScmOrder(
  orderId: string,
  body?: { po_pdf_base64?: string | null; po_pdf_filename?: string | null },
): Promise<void> {
  await apiClient(`${SCM_API}/orders/${orderId}/finalize`, {
    method: "POST",
    body: {
      po_pdf_base64: body?.po_pdf_base64 ?? null,
      po_pdf_filename: body?.po_pdf_filename ?? null,
    },
  });
}

export async function acceptScmOvfHold(ovfId: string): Promise<void> {
  unwrapData(
    await apiClient(`${SCM_API}/ovf/${ovfId}/accept-hold`, { method: "POST" }),
  );
}

export async function rejectScmOvfHold(ovfId: string): Promise<void> {
  unwrapData(
    await apiClient(`${SCM_API}/ovf/${ovfId}/reject-hold`, { method: "POST" }),
  );
}

export async function acceptScmOvfCharges(ovfId: string): Promise<void> {
  unwrapData(
    await apiClient(`${SCM_API}/ovf/${ovfId}/accept-charges`, {
      method: "POST",
    }),
  );
}

export async function rejectScmOvfCharges(ovfId: string): Promise<void> {
  unwrapData(
    await apiClient(`${SCM_API}/ovf/${ovfId}/reject-charges`, {
      method: "POST",
    }),
  );
}
