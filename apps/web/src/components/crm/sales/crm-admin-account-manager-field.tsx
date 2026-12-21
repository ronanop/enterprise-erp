"use client";

import { useEffect, useMemo, useState } from "react";

import { FinanceField, FinanceSelect } from "@/components/finance/journals/finance-form-field";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/use-auth-user";
import { canManageCrmRecycleBin } from "@/lib/crm/crm-module-access";
import { ApiClientError } from "@/services/api-client";
import { updateCompany, type Option } from "@/services/sales-crm-service";

type Props = {
  label?: string;
  companyId: string | null | undefined;
  ownerId: string | null | undefined;
  ownerName?: string | null;
  employees: Option[];
  /** Called after a successful save with the updated owner id/name. */
  onSaved?: (next: { ownerId: string | null; ownerName: string | null }) => void;
};

function ReadOnlyValue({ value }: { value: string }) {
  return (
    <div className="flex min-h-8 w-full items-center rounded-lg border border-input bg-muted/20 px-2.5 text-sm text-foreground">
      {value}
    </div>
  );
}

/**
 * Account Manager Owner — read-only for CRM members; CRM admins get a member
 * dropdown + Save that patches the company account_owner_id.
 */
export function CrmAdminAccountManagerField({
  label = "Account Manager Owner",
  companyId,
  ownerId,
  ownerName,
  employees,
  onSaved,
}: Props) {
  const { user, adminModuleKeys } = useAuthUser();
  const isAdmin = canManageCrmRecycleBin(adminModuleKeys, user?.userType);
  const [selectedId, setSelectedId] = useState(ownerId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedId(ownerId ?? "");
    setError(null);
  }, [ownerId, companyId]);

  const displayName = useMemo(() => {
    const fromList = ownerId
      ? employees.find((e) => e.id === ownerId)?.label?.trim()
      : "";
    if (fromList) return fromList;
    if (ownerName?.trim()) return ownerName.trim();
    return ownerId ? "-" : "Unassigned";
  }, [employees, ownerId, ownerName]);

  const dirty = (selectedId || "") !== (ownerId || "");
  const canEdit = isAdmin && Boolean(companyId);

  async function onSave() {
    if (!companyId || !canEdit || !dirty || busy) return;
    setBusy(true);
    setError(null);
    try {
      const nextId = selectedId.trim() || null;
      const updated = await updateCompany(companyId, {
        account_owner_id: nextId,
      });
      const nextName =
        updated.account_owner_name?.trim() ||
        (nextId ? employees.find((e) => e.id === nextId)?.label?.trim() || null : null);
      onSaved?.({
        ownerId: updated.account_owner_id ?? nextId,
        ownerName: nextName,
      });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update account manager");
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit) {
    return (
      <FinanceField label={label}>
        <ReadOnlyValue value={displayName} />
      </FinanceField>
    );
  }

  return (
    <FinanceField label={label} error={error ?? undefined}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <FinanceSelect
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            disabled={busy}
            className="cursor-pointer transition-colors duration-200"
          >
            <option value="">Unassigned</option>
            {employees.map((employee) => (
              <option key={employee.id} value={employee.id}>
                {employee.label}
              </option>
            ))}
          </FinanceSelect>
        </div>
        <Button
          type="button"
          size="sm"
          className="cursor-pointer transition-colors duration-200 sm:shrink-0"
          disabled={!dirty || busy}
          onClick={() => void onSave()}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </FinanceField>
  );
}
