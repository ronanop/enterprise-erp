"use client";

import { useRouter } from "next/navigation";

import { CrmRecordActionsMenu } from "@/components/crm/sales/crm-record-actions-menu";
import { useAuthUser } from "@/hooks/use-auth-user";
import {
  cloneCompanyRecord,
  downloadCompanyExport,
  printCompanyPreview,
} from "@/lib/crm/crm-record-actions";
import { canManageCrmRecycleBin } from "@/lib/crm/crm-module-access";
import { deleteCompany, type Company } from "@/services/sales-crm-service";

export function CompanyAccountActionsMenu({ company }: { company: Company }) {
  const router = useRouter();
  const { user, adminModuleKeys } = useAuthUser();
  // Company account delete stays CRM-admin only (heavier than deal soft-delete).
  const allowDelete = canManageCrmRecycleBin(adminModuleKeys, user?.userType);

  return (
    <CrmRecordActionsMenu
      entityType="company"
      entityId={company.id}
      entityLabel="Company"
      entityName={company.customer_name}
      shareTitle={company.customer_name}
      allowDelete={allowDelete}
      onClone={() => cloneCompanyRecord(company, router)}
      onPrintPreview={() => printCompanyPreview(company)}
      onExport={() => downloadCompanyExport(company)}
      onDelete={() => deleteCompany(company.id)}
      onDeleted={() => router.push("/crm/companies")}
    />
  );
}
