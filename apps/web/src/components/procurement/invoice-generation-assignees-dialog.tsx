"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { ApproverMultiSelect } from "@/components/crm/sales/approver-multi-select";
import { ConfirmDialog } from "@/components/finance/journals/confirm-dialog";
import { formatApiError } from "@/services/api-client";
import {
  listProcApprovalStepOwners,
  type ProcApprovalStepOwnerUser,
} from "@/services/procurement-service";

const INVOICE_STEP = "invoice_generation";

type OwnerOption = { id: string; label: string; name: string; email: string };

function toOption(owner: ProcApprovalStepOwnerUser): OwnerOption {
  const name = (owner.display_name || "").trim() || owner.email || "User";
  const email = (owner.email || "").trim();
  return {
    id: String(owner.user_id),
    name,
    email,
    label: email && email !== name ? `${name} (${email})` : name,
  };
}

type Props = {
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  /** Selected Invoice generation user ids (subset of configured approvers). */
  onConfirm: (assigneeUserIds: string[]) => void;
};

/**
 * After Billing, pick which configured Invoice generation owners get the
 * Finance / My Jobs request — not every configured owner by default.
 */
export function InvoiceGenerationAssigneesDialog({
  open,
  busy,
  onCancel,
  onConfirm,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<OwnerOption[]>([]);
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const groups = await listProcApprovalStepOwners();
      const invoice = groups.find((g) => g.step_key === INVOICE_STEP);
      const owners = invoice?.owners ?? [];
      const next = owners.map(toOption).sort((a, b) => a.label.localeCompare(b.label));
      setOptions(next);
      // Pre-select nobody — biller must choose who receives the request.
      setSelected([]);
      if (next.length === 0) {
        setError(
          "No Invoice generation users configured. Add them under Procurement → Users → Approvers.",
        );
      }
    } catch (err) {
      setOptions([]);
      setSelected([]);
      setError(formatApiError(err, "Could not load Invoice generation users"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  const confirmDisabled = useMemo(
    () => busy || loading || selected.length === 0 || options.length === 0,
    [busy, loading, selected.length, options.length],
  );

  return (
    <ConfirmDialog
      open={open}
      title="Send invoice generation request"
      description="Choose who should fill invoice details in Finance → My Jobs. They do not need Procurement access. Only the users you select receive the request."
      confirmLabel={
        selected.length > 1
          ? `Send to ${selected.length} users`
          : selected.length === 1
            ? "Send to selected user"
            : "Select user(s)"
      }
      cancelLabel="Cancel"
      busy={busy || loading}
      confirmDisabled={confirmDisabled}
      contentClassName="max-w-lg"
      onCancel={() => {
        if (busy) return;
        onCancel();
      }}
      onConfirm={() => {
        if (confirmDisabled) return;
        onConfirm(selected);
      }}
    >
      <div className="mb-3 space-y-2">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}
        {loading ? (
          <p className="text-xs text-muted-foreground">Loading Invoice generation users…</p>
        ) : options.length > 0 ? (
          <ApproverMultiSelect
            options={options}
            value={selected}
            onChange={setSelected}
            placeholder="Select Invoice generation user(s)"
          />
        ) : null}
        <p className="text-[11px] text-muted-foreground">
          List comes from Approvers → Invoice generation. Recipients see this only in
          their My Jobs — not in the Procurement department.
        </p>
      </div>
    </ConfirmDialog>
  );
}
