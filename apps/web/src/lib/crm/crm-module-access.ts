import { canManageModuleUsers } from "@/lib/module-access";

/** CRM module admin (org ERP admin or assigned CRM module admin). */
export function isCrmModuleAdmin(
  adminModuleKeys: string[],
  userType?: string | null,
): boolean {
  return canManageModuleUsers("crm", adminModuleKeys, userType ?? undefined);
}

/**
 * Soft-delete (to Recycle Bin) is available to CRM users who can open the record.
 * Restore / permanent purge stay admin-only via Recycle Bin.
 */
export function canDeleteCrmRecords(
  _adminModuleKeys?: string[],
  _userType?: string | null,
): boolean {
  return true;
}

/** Recycle Bin list / restore / permanent delete — CRM module admin only. */
export function canManageCrmRecycleBin(
  adminModuleKeys: string[],
  userType?: string | null,
): boolean {
  return isCrmModuleAdmin(adminModuleKeys, userType);
}
