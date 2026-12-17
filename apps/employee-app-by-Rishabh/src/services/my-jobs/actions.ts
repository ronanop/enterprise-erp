import * as WebBrowser from "expo-web-browser";
import { env } from "@/utils/env";
import { decideMyJob, respondMyJob } from "./crm-api";
import { runHrInboxAction } from "./hr-api";
import {
  acceptScmOvfCharges,
  acceptScmOvfHold,
  acceptScmPoApproval,
  finalizeScmOrder,
  rejectScmFinalizeApproval,
  rejectScmOvfCharges,
  rejectScmOvfHold,
} from "./procurement-api";
import type { DecideMyJobExtras, PlatformMyJobRow } from "./types";

export function erpWebUrl(path: string): string {
  const base = env.erpWebUrl;
  if (!path) return base;
  return path.startsWith("http")
    ? path
    : `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function openErpPath(path: string): Promise<void> {
  await WebBrowser.openBrowserAsync(erpWebUrl(path), {
    enableBarCollapsing: true,
    showInRecents: true,
  });
}

export type JobDecisionInput = {
  job: PlatformMyJobRow;
  outcome: "approved" | "rejected";
  remark?: string;
  extras?: DecideMyJobExtras;
};

/** Execute a platform My Jobs decision using existing ERP APIs. */
export async function executeJobDecision(input: JobDecisionInput): Promise<void> {
  const { job, outcome, remark, extras } = input;
  const kind = job.actionKind;

  if (kind === "crm_complex") {
    await openErpPath(job.href || "/crm/job-workspace");
    return;
  }

  if (
    (kind === "crm_approve" ||
      kind === "crm_attach" ||
      kind === "crm_provide_freight") &&
    job.crmTaskId
  ) {
    await decideMyJob(
      job.crmTaskId,
      outcome,
      remark?.trim() || undefined,
      extras,
    );
    return;
  }

  if (
    (kind === "proc_accept_po" || kind === "proc_issue_po") &&
    job.orderId
  ) {
    if (outcome === "rejected") {
      await rejectScmFinalizeApproval(job.orderId);
      return;
    }
    if (kind === "proc_accept_po") {
      await acceptScmPoApproval(job.orderId);
      return;
    }
    await finalizeScmOrder(job.orderId, {});
    return;
  }

  if (kind === "proc_hold" && job.ovfId) {
    if (outcome === "rejected") await rejectScmOvfHold(job.ovfId);
    else await acceptScmOvfHold(job.ovfId);
    return;
  }

  if (kind === "proc_freight" && job.ovfId) {
    if (outcome === "rejected") await rejectScmOvfCharges(job.ovfId);
    else await acceptScmOvfCharges(job.ovfId);
    return;
  }

  if (kind === "hr_act" && job.hrApiPath && job.hrSourceId) {
    const action =
      outcome === "approved"
        ? pickHrAction(job.hrAvailableActions, "approve")
        : pickHrAction(job.hrAvailableActions, "reject");
    if (!action) {
      throw new Error("No HR action available for this request");
    }
    await runHrInboxAction(
      { api_path: job.hrApiPath, source_id: job.hrSourceId },
      action,
    );
    return;
  }

  if (kind === "proc_invoice" || kind === "link") {
    await openErpPath(job.href || "/my-jobs");
    return;
  }

  throw new Error("This job cannot be decided here");
}

function pickHrAction(
  available: string[] | undefined,
  intent: "approve" | "reject",
): string | null {
  const list = available ?? [];
  if (intent === "approve") {
    return (
      list.find((a) => /approve|accept|confirm/i.test(a)) ??
      list.find((a) => !/reject|deny|cancel/i.test(a)) ??
      null
    );
  }
  return list.find((a) => /reject|deny|cancel/i.test(a)) ?? null;
}

export async function executeCrmRespond(
  taskId: string,
  canSubmit: boolean,
  reason?: string,
): Promise<void> {
  await respondMyJob(taskId, canSubmit, reason);
}
